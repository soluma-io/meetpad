import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { booking, routingFormResponse, smsOptOut, user } from "@/db/schema";
import { createBooking } from "@/features/bookings/server/service";
import { createEventType, findPublicEventType, findPublicHost } from "@/features/event-types/server/service";
import { routingFormSchema } from "@/features/routing-forms/schemas";
import { createForm, submitResponse } from "@/features/routing-forms/server/service";
import { FORM_TRIGGERS, WORKFLOW_TRIGGERS, isFormTrigger, isTimed, workflowInputSchema, type WorkflowTrigger } from "@/features/workflows/schemas";
import { createWorkflow, saveWorkflowSteps } from "@/features/workflows/server/service";
import { createWorkflowRunHandler, expectedStatus } from "@/jobs/workflow-run";
import { createCipher } from "@/lib/crypto/encryption";
import type { SmsSender } from "@/lib/integrations/sms";
import type { EmailRequest } from "@/lib/jobs/queues";
import type { TeamActor } from "@/features/teams/server/access";
import { resetDatabase, testDatabase } from "./helpers";
import { adminWorld, booker, form, MON, NOW } from "./team-fixtures";

/**
 * Workflow texts to a fixed target or a form submitter are written in the zone, language and clock
 * of the person behind the booking or the form (the host, the form's owner), the same for email
 * and SMS, and `{timezone}` names that zone.
 */

const { db, close } = testDatabase();
afterAll(close);

const who = (id: string): TeamActor => ({ id, role: id === "ada" ? "admin" : "user" });
const cipher = createCipher({ current: Buffer.alloc(32, 9).toString("base64") });
const START = MON("10:00");
const BODY = "{event_name}: {date} {time}-{end_time} {timezone}";
const sms: SmsSender = { provider: "http", send: async () => ({ ok: true, providerId: "m" }) };

/** 10:00 UTC on Monday 5 October 2026 is 23:00 the same day in Auckland and 12:00 in Berlin. */
const AUCKLAND = { timeZone: "Pacific/Auckland", locale: "en", timeFormat: 12 };
const BERLIN = { timeZone: "Europe/Berlin", locale: "de", timeFormat: 24 };

function harness() {
  const emails: EmailRequest[] = [];
  const queued: { key: string; payload: Record<string, unknown> }[] = [];
  let n = 0;
  const handler = createWorkflowRunHandler({
    db,
    appUrl: "https://cal.example.com",
    cipher,
    sms,
    now: () => NOW,
    enqueueEmail: async (email) => void emails.push(email),
    enqueueJob: (async (key: string, payload: Record<string, unknown>) => void queued.push({ key, payload })) as never,
  });
  const run = (payload: Record<string, unknown>) => handler([{ id: `job-${n++}`, data: payload }]);
  /** What each target reads: email bodies by address, SMS bodies by number. */
  const texts = (): Record<string, string> => ({
    ...Object.fromEntries(emails.map((e) => [e.to, (e.props as { body: string }).body])),
    ...Object.fromEntries(queued.filter((j) => j.key === "smsSend").map((j) => [j.payload.to as string, cipher.decrypt(j.payload.sealedBody as string)])),
  });
  return { run, texts };
}

const setPrefs = (id: string, p: typeof AUCKLAND) => db.update(user).set(p).where(eq(user.id, id));

beforeEach(async () => {
  await resetDatabase(db);
  await db.delete(smsOptOut);
  await adminWorld(db);
});

describe("booking workflow texts to a fixed address or number", () => {
  async function bookingTexts(trigger: WorkflowTrigger, body = BODY) {
    const id = await createEventType(db, "ada", form());
    const host = (await findPublicHost(db, "ada"))!;
    const eventType = (await findPublicEventType(db, host.id, "intro"))!;
    const created = await createBooking(db, { host, eventType, start: START, durationMin: 30, booker: booker(), guests: [], now: NOW });
    await db.update(booking).set({ status: expectedStatus(trigger) }).where(eq(booking.id, created.booking.id));
    const steps = [
      { kind: "email", recipient: "address", address: "desk@example.com", subject: "Booking", body },
      { kind: "sms", recipient: "number", number: "+14155550190", body },
    ];
    const input = workflowInputSchema.parse({ name: trigger, trigger, offsetMinutes: isTimed(trigger) ? 60 : 0, enabled: true, steps });
    const wf = await createWorkflow(db, who("ada"), id, input, cipher);
    const h = harness();
    // One run per step: the chain's next step is a queued job of its own.
    await h.run({ workflowId: wf, position: 0, bookingId: created.booking.id, expectedStart: START });
    await h.run({ workflowId: wf, position: 1, bookingId: created.booking.id, expectedStart: START });
    return h.texts();
  }

  it.each(WORKFLOW_TRIGGERS.filter((t) => !isFormTrigger(t)))("%s: the SMS is in the host's zone, language and clock, like the email", async (trigger) => {
    await setPrefs("ada", AUCKLAND);
    expect(await bookingTexts(trigger)).toEqual({
      "desk@example.com": "Intro between Ada and Booker 1: Monday, October 5, 2026 11:00 PM-11:30 PM Pacific/Auckland",
      "+14155550190": "Intro between Ada and Booker 1: Monday, October 5, 2026 11:00 PM-11:30 PM Pacific/Auckland",
    });
  });

  it("a host who reads German on a 24-hour clock gets both in German, 24-hour", async () => {
    await setPrefs("ada", BERLIN);
    expect(await bookingTexts("booking_created")).toEqual({
      "desk@example.com": "Intro between Ada and Booker 1: Montag, 5. Oktober 2026 12:00-12:30 Europe/Berlin",
      "+14155550190": "Intro between Ada and Booker 1: Montag, 5. Oktober 2026 12:00-12:30 Europe/Berlin",
    });
  });

  it("a text a customer already wrote keeps its words and variables; only the time's zone, language and clock change", async () => {
    await setPrefs("ada", AUCKLAND);
    const reminder = "Reminder: {event_name} with {host_name} on {date} at {time} ({timezone}). Details: {booking_url}";
    const texts = await bookingTexts("booking_created", reminder);
    expect(texts["+14155550190"]).toMatch(/^Reminder: Intro between Ada and Booker 1 with Ada on Monday, October 5, 2026 at 11:00 PM \(Pacific\/Auckland\)\. Details: https:\/\/cal\.example\.com\/booking\//);
    expect(texts["+14155550190"].replace(/Details: .*$/, "")).toBe(texts["desk@example.com"].replace(/Details: .*$/, ""));
  });
});

describe("routing form workflow texts", () => {
  const routingForm = () =>
    routingFormSchema.parse({
      name: "Intake",
      fields: [
        { key: "email", label: "Email", type: "email", required: true },
        { key: "phone", label: "Phone", type: "phone", required: false },
      ],
      rules: [],
      fallback: { kind: "message", message: "Thanks" },
    });

  async function formTexts(trigger: (typeof FORM_TRIGGERS)[number], submitter?: { timeZone?: unknown; locale?: unknown }) {
    const formId = await createForm(db, who("ada"), null, routingForm());
    const steps = [
      { kind: "email", recipient: "address", address: "desk@example.com", subject: "Lead", body: BODY },
      { kind: "email", recipient: "attendees", subject: "Thanks", body: BODY },
      { kind: "sms", recipient: "number", number: "+14155550190", body: BODY },
      { kind: "sms", recipient: "attendees", body: BODY },
    ];
    const saved = await saveWorkflowSteps(db, cipher, who("ada"), { kind: "routing_form", id: formId }, null, workflowInputSchema.parse({ name: trigger, trigger, offsetMinutes: 0, enabled: true, steps }));
    const deps = { enqueueWorkflow: (async () => {}) as never, enqueueJob: (async () => {}) as never, enqueueDelivery: async () => {}, now: () => NOW };
    const { responseId } = await submitResponse(db, formId, { email: "lead@example.com", phone: "+1 415 555 0191" }, deps, submitter);
    await db.update(routingFormResponse).set({ createdAt: new Date(START) }).where(eq(routingFormResponse.id, responseId));
    const h = harness();
    for (const position of [0, 1, 2, 3]) await h.run({ workflowId: saved.id, position, responseId });
    return h.texts();
  }

  it.each(FORM_TRIGGERS)("%s: with no zone or language of the submitter's, every text is in the form owner's", async (trigger) => {
    await setPrefs("ada", AUCKLAND);
    const line = "Intake: Monday, October 5, 2026 11:00 PM-11:00 PM Pacific/Auckland";
    expect(await formTexts(trigger)).toEqual({ "desk@example.com": line, "lead@example.com": line, "+14155550190": line, "+14155550191": line });
  });

  it("an owner who reads German gets German, 24-hour, in every text", async () => {
    await setPrefs("ada", BERLIN);
    const line = "Intake: Montag, 5. Oktober 2026 12:00-12:00 Europe/Berlin";
    expect(await formTexts("form_submitted")).toEqual({ "desk@example.com": line, "lead@example.com": line, "+14155550190": line, "+14155550191": line });
  });

  /** 10:00 UTC is 06:00 in New York (EDT). */
  it.each(FORM_TRIGGERS)("%s: the submitter reads their own zone and language; a fixed address or number keeps the owner's", async (trigger) => {
    await setPrefs("ada", AUCKLAND);
    const owner = "Intake: Monday, October 5, 2026 11:00 PM-11:00 PM Pacific/Auckland";
    const submitter = "Intake: Montag, 5. Oktober 2026 6:00-6:00 America/New_York";
    expect(await formTexts(trigger, { timeZone: "America/New_York", locale: "de-DE" })).toEqual({
      "desk@example.com": owner,
      "+14155550190": owner,
      "lead@example.com": submitter,
      "+14155550191": submitter,
    });
  });

  it("a submitter with a zone but no language gets their zone in the owner's language and clock", async () => {
    await setPrefs("ada", BERLIN);
    const texts = await formTexts("form_submitted", { timeZone: "America/New_York" });
    expect(texts["lead@example.com"]).toBe("Intake: Montag, 5. Oktober 2026 6:00-6:00 America/New_York");
    expect(texts["+14155550191"]).toBe(texts["lead@example.com"]);
    expect(texts["desk@example.com"]).toBe("Intake: Montag, 5. Oktober 2026 12:00-12:00 Europe/Berlin");
  });

  it("a submitter with a language but no zone gets the owner's zone in their language and its clock", async () => {
    await setPrefs("ada", BERLIN);
    const texts = await formTexts("form_submitted", { locale: "en-US" });
    expect(texts["lead@example.com"]).toBe("Intake: Monday, October 5, 2026 12:00 PM-12:00 PM Europe/Berlin");
    expect(texts["desk@example.com"]).toBe("Intake: Montag, 5. Oktober 2026 12:00-12:00 Europe/Berlin");
  });

  it("an invalid zone or language the page sent falls back to the owner's", async () => {
    await setPrefs("ada", AUCKLAND);
    const line = "Intake: Monday, October 5, 2026 11:00 PM-11:00 PM Pacific/Auckland";
    expect(await formTexts("form_submitted", { timeZone: "Mars/Olympus", locale: "not a tag!" })).toEqual({ "desk@example.com": line, "lead@example.com": line, "+14155550190": line, "+14155550191": line });
  });
});
