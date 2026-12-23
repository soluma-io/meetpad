import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { attendee, booking, eventType, routingFormResponse, webhook, webhookDelivery } from "@/db/schema";
import { oooFormSchema } from "@/features/out-of-office/schemas";
import { createOoo } from "@/features/out-of-office/server/service";
import { routingFormSchema } from "@/features/routing-forms/schemas";
import { createForm, submitResponse } from "@/features/routing-forms/server/service";
import { webhookEnvelopeSchema } from "@/features/webhooks/payload";
import { createWebhookDeliverHandler } from "@/features/webhooks/server/deliver";
import { headerNamesIn } from "@/features/webhooks/server/options";
import { adminCreateWebhook, adminUpdateWebhook, createWebhook, listWebhooks, setWebhookOptions } from "@/features/webhooks/server/service";
import { verifySignature } from "@/features/webhooks/signature";
import { createCipher } from "@/lib/crypto/encryption";
import { stableJobId } from "@/lib/jobs/job-id";
import { createBookingStartedHandler } from "../../jobs/booking-started";
import { createFormNoBookingHandler } from "../../jobs/form-no-booking";
import { scheduleEffects, type EnqueueJob } from "../../jobs/booking-effects";
import { testDatabase } from "./helpers";
import { adminActor, code, manager, world } from "./team-fixtures";
import type { TeamActor } from "@/features/teams/server/access";

/** The person acting, as a signed-in session would carry them. */
const who = (id: string): TeamActor => ({ id, role: "user" });

const { db, close } = testDatabase();
afterAll(close);
const cipher = createCipher({ current: Buffer.alloc(32, 7).toString("base64") });

const START = new Date("2026-10-05T10:00:00Z");
const NOW = Date.parse("2026-10-01T08:00:00Z");
let acme = "";

const sub = (owner: string, triggers: string[], eventTypeId: string | null = null) =>
  createWebhook(db, cipher, owner, { url: "https://hooks.example.com/x", eventTypeId, triggers: triggers as never });
const deliveries = () => db.select().from(webhookDelivery);
/** A team webhook, made by the server admin "bob". */
const teamSub = async (triggers: string[]) =>
  adminCreateWebhook(db, cipher, await adminActor(db, "bob"), { url: "https://hooks.example.com/t", triggers: triggers as never, scope: { kind: "team", teamId: acme } });

beforeEach(async () => {
  acme = await world(db);
  await db.insert(eventType).values({ id: "et-own", ownerUserId: "cy", title: "Mine", slug: "mine", durationMinutes: 30 });
});

async function seedBooking(id = "b1", patch: Partial<typeof booking.$inferInsert> = {}) {
  await db.insert(booking).values({
    id,
    uid: `uid-${id}`,
    manageTokenHash: `h-${id}`,
    icalUid: `ical-${id}`,
    eventTypeId: "et-own",
    organizerId: "cy",
    status: "accepted",
    title: "Intro",
    startAt: START,
    endAt: new Date(START.getTime() + 30 * 60_000),
    timeZone: "UTC",
    ...patch,
  });
  await db.insert(attendee).values({ id: `a-${id}`, bookingId: id, name: 'Ann "A" Lee', email: "ann@example.com", timeZone: "UTC" });
}

describe("custom headers and payload template (API-014)", () => {
  it("delivers the rendered body with the custom header and signs what it sends", async () => {
    await seedBooking();
    const { id, secret } = await sub("cy", ["BOOKING_CREATED"]);
    await setWebhookOptions(db, cipher, "cy", id, {
      headers: { "X-Api-Key": "k" },
      payloadTemplate: '{"who":"{{payload.booking.attendees.0.name}}","t":"{{trigger}}"}',
    });
    const [row] = await db.select().from(webhook).where(eq(webhook.id, id));
    expect(row.customHeadersSealed).not.toBeNull();
    expect(row.customHeadersSealed).not.toContain("X-Api-Key");
    expect(row.customHeadersSealed).not.toContain('"k"');

    const { emitWebhooks } = await import("@/features/webhooks/server/emit");
    await emitWebhooks({ db, enqueue: async () => {} }, { trigger: "BOOKING_CREATED", bookingId: "b1" });
    const [d] = await deliveries();

    const sent: { url: string; init: RequestInit }[] = [];
    const fetch = async (url: string, init?: RequestInit) => {
      sent.push({ url, init: init! });
      return new Response(null, { status: 200 });
    };
    await createWebhookDeliverHandler({ db, cipher, allowPrivate: true, fetch, now: () => NOW })([{ id: "j", data: { deliveryId: d.id } }]);

    expect(sent).toHaveLength(1);
    const headers = new Headers(sent[0].init.headers);
    expect(headers.get("x-api-key")).toBe("k");
    expect(headers.get("content-type")).toBe("application/json");
    const body = String(sent[0].init.body);
    expect(JSON.parse(body)).toEqual({ who: 'Ann "A" Lee', t: "BOOKING_CREATED" });
    expect(verifySignature({ secret, body, header: headers.get("x-meetpad-signature"), nowSeconds: Math.floor(NOW / 1000) })).toBe(true);
    expect(verifySignature({ secret, body, header: headers.get("x-opencalendar-signature"), nowSeconds: Math.floor(NOW / 1000) })).toBe(true);
  });

  it("sends a PING as the plain envelope even with a template, and fixed headers win", async () => {
    const { id } = await sub("cy", ["BOOKING_CREATED"]);
    await setWebhookOptions(db, cipher, "cy", id, { headers: { "X-Custom": "1" }, payloadTemplate: '{"custom":true}' });
    const { emitPing } = await import("@/features/webhooks/server/emit");
    const pingId = await emitPing({ db, enqueue: async () => {} }, id, "cy");
    const sent: RequestInit[] = [];
    const fetch = async (_u: string, init?: RequestInit) => {
      sent.push(init!);
      return new Response(null, { status: 200 });
    };
    await createWebhookDeliverHandler({ db, cipher, allowPrivate: true, fetch })([{ id: "j", data: { deliveryId: pingId } }]);
    expect(webhookEnvelopeSchema.parse(JSON.parse(String(sent[0].body))).trigger).toBe("PING");
    expect(new Headers(sent[0].headers).get("x-custom")).toBe("1");
  });

  it("rejects bad options and never returns header values", async () => {
    const { id } = await sub("cy", ["BOOKING_CREATED"]);
    await expect(setWebhookOptions(db, cipher, "cy", id, { headers: { Host: "x" }, payloadTemplate: null })).rejects.toThrow();
    await expect(setWebhookOptions(db, cipher, "cy", id, { headers: null, payloadTemplate: '{"a": {{trigger}}' })).rejects.toThrow();
    await setWebhookOptions(db, cipher, "cy", id, { headers: { "X-Api-Key": "secret-value" }, payloadTemplate: null });
    const [listed] = await listWebhooks(db, "cy");
    expect(listed).toMatchObject({ hasHeaders: true, payloadTemplate: null });
    expect(JSON.stringify(listed)).not.toContain("secret-value");
    expect(await headerNamesIn(db, cipher, { kind: "user", userId: "cy" }, id)).toEqual(["X-Api-Key"]);
    await setWebhookOptions(db, cipher, "cy", id, { headers: null, payloadTemplate: null });
    expect((await listWebhooks(db, "cy"))[0].hasHeaders).toBe(false);
  });

  it("keeps options behind the same scope rules", async () => {
    const mine = await sub("ada", ["BOOKING_CREATED"]);
    const input = { headers: { "X-A": "1" }, payloadTemplate: null };
    expect(await code(setWebhookOptions(db, cipher, "cy", mine.id, input))).toBe("NOT_FOUND");
    const team = await teamSub(["BOOKING_CREATED"]);
    expect(await code(adminUpdateWebhook(db, cipher, who("cy"), team.id, input))).toBe("FORBIDDEN");
    expect(await code(adminUpdateWebhook(db, cipher, { id: "bob", role: "admin", viaApp: true }, team.id, input))).toBe("FORBIDDEN");
    expect(await code(adminUpdateWebhook(db, cipher, { id: "bob", role: "admin" }, team.id, input))).toBe("OK");
    expect(await code(setWebhookOptions(db, cipher, "bob", team.id, input))).toBe("NOT_FOUND");
  });
});

describe("MEETING_STARTED", () => {
  it("is scheduled at the start of a confirmed future booking and emits once while it stands", async () => {
    await seedBooking();
    await sub("cy", ["MEETING_STARTED"]);
    const jobs: { key: string; payload: unknown; options: { id: string; startAfter?: Date } }[] = [];
    const enqueueJob: EnqueueJob = async (key, payload, options) => void jobs.push({ key, payload, options });
    const [row] = await db.select().from(booking).where(eq(booking.id, "b1"));
    await scheduleEffects({ db, enqueueJob, now: () => NOW }, "created", [row]);
    const started = jobs.find((j) => j.key === "bookingStarted");
    expect(started?.payload).toEqual({ bookingId: "b1", expectedStart: START.getTime() });
    expect(started?.options).toMatchObject({ id: stableJobId(`started:b1:${START.getTime()}`), startAfter: START });

    const handler = createBookingStartedHandler({ db, enqueueDelivery: async () => {} });
    await handler([{ id: "j1", data: started?.payload }]);
    await handler([{ id: "j1", data: started?.payload }]);
    expect(await deliveries()).toHaveLength(1);
    expect((await deliveries())[0].trigger).toBe("MEETING_STARTED");
  });

  it("is not scheduled for a booking that already started", async () => {
    await seedBooking();
    const jobs: string[] = [];
    const [row] = await db.select().from(booking).where(eq(booking.id, "b1"));
    await scheduleEffects({ db, enqueueJob: async (key) => void jobs.push(key), now: () => START.getTime() + 1 }, "created", [row]);
    expect(jobs).not.toContain("bookingStarted");
  });

  it("emits nothing after the booking was cancelled or moved", async () => {
    await seedBooking();
    await sub("cy", ["MEETING_STARTED"]);
    const handler = createBookingStartedHandler({ db, enqueueDelivery: async () => {} });
    const data = { bookingId: "b1", expectedStart: START.getTime() };
    await db.update(booking).set({ status: "cancelled" }).where(eq(booking.id, "b1"));
    await handler([{ id: "j", data }]);
    await db.update(booking).set({ status: "accepted", startAt: new Date(START.getTime() + 3_600_000), endAt: new Date(START.getTime() + 5_400_000) }).where(eq(booking.id, "b1"));
    await handler([{ id: "j", data }]);
    expect(await deliveries()).toHaveLength(0);
  });
});

describe("OOO_CREATED", () => {
  it("reaches the subject's personal hook and their teams' hooks, not other people's", async () => {
    const mine = await sub("cy", ["OOO_CREATED"]);
    await sub("bob", ["OOO_CREATED"]);
    const team = await teamSub(["OOO_CREATED"]);
    const queued: string[] = [];
    const id = await createOoo(db, "cy", "cy", oooFormSchema.parse({ startDate: "2026-10-05", endDate: "2026-10-06", reason: "vacation" }), { now: NOW }, {
      enqueueDelivery: async (d) => void queued.push(d),
    });
    const rows = await deliveries();
    expect(rows.map((r) => r.webhookId).sort()).toEqual([mine.id, team.id].sort());
    expect(queued.sort()).toEqual(rows.map((r) => r.id).sort());
    const envelope = webhookEnvelopeSchema.parse(rows[0].payload);
    expect(envelope.trigger).toBe("OOO_CREATED");
    expect(envelope.payload).toMatchObject({ ooo: { id, user: { id: "cy", name: "Cy", username: "cy" }, reason: "vacation", notes: null, forwardTo: null, createdBy: null } });
  });

  it("names the creator when a manager creates it for a member", async () => {
    await manager(db, acme, "bob");
    await sub("cy", ["OOO_CREATED"]);
    await createOoo(db, "bob", "cy", oooFormSchema.parse({ startDate: "2026-10-05", endDate: "2026-10-05" }), { now: NOW }, { enqueueDelivery: async () => {} });
    expect((await deliveries())[0].payload).toMatchObject({ payload: { ooo: { createdBy: { name: "Bob" } } } });
  });
});

describe("routing form triggers", () => {
  const input = (rules: unknown[] = []) =>
    routingFormSchema.parse({
      name: "Contact",
      fields: [{ key: "company", label: "Company", type: "text", required: false }],
      rules,
      fallback: { kind: "message", message: "Thanks" },
    });

  it("queues the fallback trigger only when no rule matched", async () => {
    await sub("cy", ["FORM_SUBMITTED", "ROUTING_FORM_FALLBACK_HIT"]);
    const rule = { id: "r1", match: "all", conditions: [{ field: "company", operator: "equals", value: ["Acme"] }], action: { kind: "message", message: "Hi" } };
    const formId = await createForm(db, who("cy"), null, input([rule]));
    const deps = { enqueueDelivery: async () => {}, enqueueJob: async () => {} };

    await submitResponse(db, formId, { company: "Acme" }, deps);
    expect((await deliveries()).map((d) => d.trigger)).toEqual(["FORM_SUBMITTED"]);
    await db.delete(webhookDelivery);
    await submitResponse(db, formId, { company: "Other" }, deps);
    expect((await deliveries()).map((d) => d.trigger).sort()).toEqual(["FORM_SUBMITTED", "ROUTING_FORM_FALLBACK_HIT"]);
  });

  async function routedResponse() {
    const formId = await createForm(
      db,
      who("cy"),
      null,
      routingFormSchema.parse({ name: "Go", fields: [], rules: [], fallback: { kind: "event_type", eventTypeId: "et-own" } }),
    );
    const jobs: { key: string; payload: { responseId: string }; options: { id: string; startAfter?: Date } }[] = [];
    const { responseId } = await submitResponse(
      db,
      formId,
      {},
      {
        enqueueDelivery: async () => {},
        enqueueJob: (async (key: string, payload: { responseId: string }, options: { id: string; startAfter?: Date }) => void jobs.push({ key, payload, options })) as never,
        now: () => NOW,
      },
    );
    return { responseId, jobs };
  }

  it("schedules the no-booking check after the delay, only for event type actions", async () => {
    const { responseId, jobs } = await routedResponse();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ key: "formNoBooking", payload: { responseId }, options: { id: stableJobId(`form-no-booking:${responseId}`), startAfter: new Date(NOW + 15 * 60_000) } });

    const messageForm = await createForm(db, who("cy"), null, input());
    const other: string[] = [];
    await submitResponse(db, messageForm, {}, { enqueueDelivery: async () => {}, enqueueJob: (async (k: string) => void other.push(k)) as never });
    expect(other).toEqual([]);
  });

  it("emits FORM_SUBMITTED_NO_EVENT once when no booking carries the response id, and nothing when one does", async () => {
    await sub("cy", ["FORM_SUBMITTED_NO_EVENT"]);
    const { responseId } = await routedResponse();
    const handler = createFormNoBookingHandler({ db, enqueueDelivery: async () => {}, enqueueJob: async () => {}, now: () => NOW });
    await handler([{ id: "j", data: { responseId } }]);
    await handler([{ id: "j", data: { responseId } }]);
    expect((await deliveries()).map((d) => d.trigger)).toEqual(["FORM_SUBMITTED_NO_EVENT"]);

    await db.delete(webhookDelivery);
    await seedBooking("b-form", { routingFormResponseId: responseId });
    await handler([{ id: "j", data: { responseId } }]);
    expect(await deliveries()).toHaveLength(0);
    expect(await db.$count(routingFormResponse)).toBe(1);
  });
});
