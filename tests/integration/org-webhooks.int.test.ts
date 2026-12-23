import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { booking, eventType, user, webhook, webhookDelivery } from "@/db/schema";
import { oooFormSchema } from "@/features/out-of-office/schemas";
import { createOoo } from "@/features/out-of-office/server/service";
import { routingFormSchema } from "@/features/routing-forms/schemas";
import { createForm, submitResponse } from "@/features/routing-forms/server/service";
import type { TeamActor } from "@/features/teams/server/access";
import { adminPingWebhook, emitWebhooks } from "@/features/webhooks/server/emit";
import {
  adminCreateWebhook,
  adminDeleteWebhook,
  adminGetWebhook,
  adminListDeliveries,
  adminListWebhooks,
  adminRedeliver,
  adminRollWebhookSecret,
  adminUpdateWebhook,
  createWebhook,
  parseWebhookFilter,
  parseWebhookTarget,
  scopeToken,
  webhookScopeChoices,
  type AdminWebhookInput,
  type WebhookTarget,
} from "@/features/webhooks/server/service";
import { createCipher } from "@/lib/crypto/encryption";
import { testDatabase } from "./helpers";
import { adminActor, code, manager, NOW, world } from "./team-fixtures";

/** Webhooks in the organization model: admin-only, four scopes (API-001). */

const { db, close } = testDatabase();
afterAll(close);
const cipher = createCipher({ current: Buffer.alloc(32, 7).toString("base64") });

let signedIn = { id: "ada", role: "admin" as "admin" | "user" };
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
// These suites are not about the audit log (see audit-*.int.test.ts): the actions' audit source is the bare actor.
vi.mock("@/features/audit/server/request", () => ({ requestAuditSource: async (u: { id: string }) => ({ actor: { id: u.id } }) }));
vi.mock("@/lib/auth/session", () => ({ requireUser: async () => signedIn }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ APP_URL: "https://cal.test", WEBHOOK_ALLOW_PRIVATE: true }) }));
vi.mock("@/lib/crypto/encryption", async (orig) => {
  const real = await orig<typeof import("@/lib/crypto/encryption")>();
  return { ...real, cipherFromEnv: () => real.createCipher({ current: Buffer.alloc(32, 7).toString("base64") }) };
});
vi.mock("@/lib/jobs/enqueue", () => ({ enqueue: async () => "job" }));

const ADMIN: TeamActor = { id: "ada", role: "admin" };
const START = new Date("2026-10-05T10:00:00Z");
let acme = "";

const hookFor = (scope: WebhookTarget, triggers: AdminWebhookInput["triggers"] = ["BOOKING_CREATED"]) =>
  adminCreateWebhook(db, cipher, ADMIN, { url: `https://hooks.example.com/${scopeToken(scope)}`, triggers, scope });

const book = (id: string, eventTypeId: string, organizerId: string) =>
  db.insert(booking).values({
    id,
    uid: `uid-${id}`,
    manageTokenHash: `h-${id}`,
    icalUid: `ical-${id}`,
    eventTypeId,
    organizerId,
    status: "accepted",
    title: id,
    startAt: START,
    endAt: new Date(START.getTime() + 30 * 60_000),
    timeZone: "UTC",
  });

/** The webhook ids a booking's BOOKING_CREATED reaches. */
async function reached(bookingId: string): Promise<string[]> {
  await db.delete(webhookDelivery);
  await emitWebhooks({ db, enqueue: async () => {} }, { trigger: "BOOKING_CREATED", bookingId });
  return (await db.select().from(webhookDelivery)).map((r) => r.webhookId).sort();
}

const sorted = (...ids: string[]) => [...ids].sort();

beforeEach(async () => {
  acme = await world(db);
  await adminActor(db, "ada");
  await manager(db, acme, "dee");
  signedIn = { id: "ada", role: "admin" };
  await db.insert(eventType).values([
    { id: "et-acme", ownerUserId: "ada", teamId: acme, schedulingType: "collective", title: "Acme call", slug: "call", durationMinutes: 30 },
    { id: "et-tpl", ownerUserId: "ada", teamId: acme, schedulingType: "managed", title: "Template", slug: "tpl", durationMinutes: 30 },
    { id: "et-copy", ownerUserId: "cy", parentId: "et-tpl", title: "Template", slug: "tpl", durationMinutes: 30 },
    { id: "et-own", ownerUserId: "cy", title: "Mine", slug: "mine", durationMinutes: 30 },
    { id: "et-eve", ownerUserId: "eve", title: "Eve's", slug: "eve", durationMinutes: 30 },
  ]);
});

describe("which bookings each scope covers", () => {
  it("fires organization-wide webhooks for every booking, person-scope ones for that person's own", async () => {
    const org = await hookFor({ kind: "organization" });
    const cy = await hookFor({ kind: "person", userId: "cy" });
    const team = await hookFor({ kind: "team", teamId: acme });
    const acmeCall = await hookFor({ kind: "eventType", eventTypeId: "et-acme" });
    const template = await hookFor({ kind: "eventType", eventTypeId: "et-tpl" });
    const legacy = await createWebhook(db, cipher, "cy", { url: "https://hooks.example.com/own", eventTypeId: null, triggers: ["BOOKING_CREATED"] });
    await book("b-own", "et-own", "cy");
    await book("b-eve", "et-eve", "eve");
    await book("b-acme", "et-acme", "cy");
    await book("b-copy", "et-copy", "cy");

    expect(await reached("b-own")).toEqual(sorted(org.id, cy.id, legacy.id));
    expect(await reached("b-eve")).toEqual([org.id]);
    expect(await reached("b-acme")).toEqual(sorted(org.id, team.id, acmeCall.id));
    expect(await reached("b-copy")).toEqual(sorted(org.id, cy.id, legacy.id, team.id, template.id));
  });

  it("fires organization-wide webhooks for every form response, beside the form's own scope", async () => {
    const org = await hookFor({ kind: "organization" }, ["FORM_SUBMITTED"]);
    const cy = await hookFor({ kind: "person", userId: "cy" }, ["FORM_SUBMITTED"]);
    await hookFor({ kind: "person", userId: "eve" }, ["FORM_SUBMITTED"]);
    const team = await hookFor({ kind: "team", teamId: acme }, ["FORM_SUBMITTED"]);
    const input = routingFormSchema.parse({ name: "Contact", fields: [{ key: "q", label: "Q", type: "text", required: false }], rules: [], fallback: { kind: "message", message: "Thanks" } });
    const responded = async (formId: string) => {
      await db.delete(webhookDelivery);
      await submitResponse(db, formId, { q: "x" }, { enqueueDelivery: async () => {} });
      return (await db.select().from(webhookDelivery)).map((r) => r.webhookId).sort();
    };
    expect(await responded(await createForm(db, { id: "cy", role: "user" }, null, input))).toEqual(sorted(org.id, cy.id));
    expect(await responded(await createForm(db, ADMIN, acme, input))).toEqual(sorted(org.id, team.id));
  });

  it("fires organization-wide webhooks for everyone's out of office", async () => {
    const org = await hookFor({ kind: "organization" }, ["OOO_CREATED"]);
    const cy = await hookFor({ kind: "person", userId: "cy" }, ["OOO_CREATED"]);
    await hookFor({ kind: "person", userId: "ada" }, ["OOO_CREATED"]);
    await createOoo(db, "cy", "cy", oooFormSchema.parse({ startDate: "2026-10-05", endDate: "2026-10-06" }), { now: NOW }, { enqueueDelivery: async () => {} });
    expect((await db.select().from(webhookDelivery)).map((r) => r.webhookId).sort()).toEqual(sorted(org.id, cy.id));
    await db.delete(webhookDelivery);
    await createOoo(db, "eve", "eve", oooFormSchema.parse({ startDate: "2026-10-05", endDate: "2026-10-06" }), { now: NOW }, { enqueueDelivery: async () => {} });
    expect((await db.select().from(webhookDelivery)).map((r) => r.webhookId)).toEqual([org.id]);
  });
});

describe("who may manage webhooks", () => {
  it("refuses a manager's, a member's and an app's writes and reads; an admin's pass", async () => {
    const { id } = await hookFor({ kind: "team", teamId: acme });
    const pingId = await adminPingWebhook({ db, enqueue: async () => {} }, ADMIN, id);
    await db.update(webhookDelivery).set({ status: "failed" }).where(eq(webhookDelivery.id, pingId));
    // Thunks, so the admin's run can go one after another (the last one deletes the webhook).
    const calls = (actor: TeamActor): (() => Promise<unknown>)[] => [
      () => adminCreateWebhook(db, cipher, actor, { url: "https://x.example.com", triggers: ["BOOKING_CREATED"], scope: { kind: "team", teamId: acme } }),
      () => adminUpdateWebhook(db, cipher, actor, id, { active: false }),
      () => adminUpdateWebhook(db, cipher, actor, id, { headers: { "X-Key": "1" } }),
      () => adminUpdateWebhook(db, cipher, actor, id, { scope: { kind: "organization" } }),
      () => adminRollWebhookSecret(db, cipher, actor, id),
      () => adminPingWebhook({ db, enqueue: async () => {} }, actor, id),
      () => adminRedeliver({ db, enqueue: async () => {} }, actor, pingId),
      () => adminListWebhooks(db, actor),
      () => adminGetWebhook(db, cipher, actor, id),
      () => adminListDeliveries(db, actor, id),
      () => webhookScopeChoices(db, actor),
      () => adminDeleteWebhook(db, actor, id),
    ];
    const refused: TeamActor[] = [
      { id: "dee", role: "user" }, // manages the team
      { id: "cy", role: "user" },
      { id: "ada", role: "admin", viaApp: true },
    ];
    for (const actor of refused) {
      const results = await Promise.all(calls(actor).map((call) => code(call())));
      expect(new Set(results)).toEqual(new Set(["FORBIDDEN"]));
    }
    const [row] = await db.select().from(webhook).where(eq(webhook.id, id));
    expect(row).toMatchObject({ active: true, teamId: acme, customHeadersSealed: null });
    for (const call of calls(ADMIN)) expect(await code(call())).toBe("OK");
    expect(await db.select().from(webhook).where(eq(webhook.id, id))).toEqual([]);
  });

  it("refuses the server actions to anyone but a signed-in admin", async () => {
    const actions = await import("@/features/webhooks/server/actions");
    const form = (fields: Record<string, string | string[]>) => {
      const data = new FormData();
      for (const [k, v] of Object.entries(fields)) for (const one of [v].flat()) data.append(k, one);
      return data;
    };
    const fields = { url: "https://hooks.example.com/in", triggers: ["BOOKING_CREATED"], scope: `team:${acme}` };
    signedIn = { id: "dee", role: "user" };
    expect(await actions.saveWebhookAction(null, { status: "idle" }, form(fields))).toMatchObject({ status: "error", message: "Only instance administrators can change these settings." });
    expect(await db.$count(webhook)).toBe(0);

    signedIn = { id: "ada", role: "admin" };
    expect(await actions.saveWebhookAction(null, { status: "idle" }, form({ ...fields, scope: "" }))).toMatchObject({ status: "error", fieldErrors: { scope: "Pick one of the options" } });
    const gone = "The team, person or event type you picked no longer exists.";
    expect(await actions.saveWebhookAction(null, { status: "idle" }, form({ ...fields, scope: "team:nope" }))).toMatchObject({ status: "error", message: gone, fieldErrors: { scope: gone } });
    const created = await actions.saveWebhookAction(null, { status: "idle" }, form({ ...fields, active: "false", headerName: "X-Key", headerValue: "v" }));
    expect(created).toMatchObject({ status: "success" });
    expect(created.secret).toMatch(/^whsec_/);
    const hook = await adminGetWebhook(db, cipher, ADMIN, created.id!);
    expect(hook).toMatchObject({ active: false, headerNames: ["X-Key"], scope: { kind: "team", teamId: acme, teamName: "Acme" } });

    expect(await actions.saveWebhookAction(created.id!, { status: "idle" }, form({ ...fields, scope: "event-type:et-acme" }))).toMatchObject({ status: "success" });
    expect((await adminGetWebhook(db, cipher, ADMIN, created.id!))?.scope).toMatchObject({ kind: "eventType", eventTypeId: "et-acme", title: "Acme call", teamId: acme });
    expect(await actions.saveWebhookAction(created.id!, { status: "idle" }, form({ ...fields, scope: "person:nope" }))).toMatchObject({ status: "error", message: gone, fieldErrors: { scope: gone } });
    expect((await adminGetWebhook(db, cipher, ADMIN, created.id!))?.scope).toMatchObject({ kind: "eventType", eventTypeId: "et-acme" });

    signedIn = { id: "cy", role: "user" };
    expect(await actions.deleteWebhookAction(created.id!)).toEqual({ status: "error", message: "Only instance administrators can change these settings." });
    expect(await db.$count(webhook)).toBe(1);
  });

  it("answers a failed delete or retry with its error, not as if it worked", async () => {
    const actions = await import("@/features/webhooks/server/actions");
    signedIn = { id: "ada", role: "admin" };
    const hook = await adminCreateWebhook(db, cipher, ADMIN, { url: "https://hooks.example.com/in", triggers: ["BOOKING_CREATED"], scope: { kind: "organization" } });
    expect(await actions.deleteWebhookAction("no-such-hook")).toEqual({ status: "error", message: "That webhook no longer exists." });
    expect(await db.$count(webhook)).toBe(1);

    await db.insert(webhookDelivery).values({ id: "dl-ok", webhookId: hook.id, trigger: "BOOKING_CREATED", payload: {}, status: "success", attempts: 1 });
    expect(await actions.redeliverAction("dl-ok")).toEqual({ status: "error", message: "Only failed deliveries can be retried." });
    expect(await actions.redeliverAction("no-such-delivery")).toMatchObject({ status: "error" });

    signedIn = { id: "cy", role: "user" };
    expect(await actions.setWebhookActiveAction(hook.id, false)).toEqual({ status: "error", message: "Only instance administrators can change these settings." });
    expect((await adminGetWebhook(db, cipher, ADMIN, hook.id))?.active).toBe(true);

    signedIn = { id: "ada", role: "admin" };
    expect(await actions.deleteWebhookAction(hook.id)).toEqual({ status: "success" });
    expect(await db.$count(webhook)).toBe(0);
  });
});

describe("the scope field", () => {
  it("stores each scope's subject and refuses one that does not exist", async () => {
    const org = await hookFor({ kind: "organization" });
    const person = await hookFor({ kind: "person", userId: "cy" });
    const ownType = await hookFor({ kind: "eventType", eventTypeId: "et-own" });
    const rows = new Map((await db.select().from(webhook)).map((r) => [r.id, r]));
    expect(rows.get(org.id)).toMatchObject({ instanceWide: true, teamId: null, eventTypeId: null, ownerUserId: "ada" });
    expect(rows.get(person.id)).toMatchObject({ instanceWide: false, teamId: null, eventTypeId: null, ownerUserId: "cy" });
    expect(rows.get(ownType.id)).toMatchObject({ instanceWide: false, eventTypeId: "et-own", ownerUserId: "cy" });

    for (const scope of [{ kind: "team", teamId: "nope" }, { kind: "person", userId: "nope" }, { kind: "eventType", eventTypeId: "nope" }] as WebhookTarget[]) {
      expect(await code(hookFor(scope))).toBe("SCOPE_NOT_FOUND");
    }
    expect(await code(adminUpdateWebhook(db, cipher, ADMIN, person.id, { scope: { kind: "team", teamId: "nope" } }))).toBe("SCOPE_NOT_FOUND");
    expect(await code(adminUpdateWebhook(db, cipher, ADMIN, "nope", { active: false }))).toBe("NOT_FOUND");
  });

  it("moves a webhook between scopes, leaving one scope set", async () => {
    const { id } = await hookFor({ kind: "person", userId: "cy" });
    await adminUpdateWebhook(db, cipher, ADMIN, id, { scope: { kind: "team", teamId: acme } });
    expect((await db.select().from(webhook).where(eq(webhook.id, id)))[0]).toMatchObject({ instanceWide: false, teamId: acme, eventTypeId: null, ownerUserId: "cy" });
    await adminUpdateWebhook(db, cipher, ADMIN, id, { scope: { kind: "organization" }, url: "https://other.example.com/h" });
    expect((await db.select().from(webhook).where(eq(webhook.id, id)))[0]).toMatchObject({ instanceWide: true, teamId: null, eventTypeId: null, url: "https://other.example.com/h" });
    expect((await adminListWebhooks(db, ADMIN, { kind: "organization" })).map((w) => w.id)).toEqual([id]);
  });

  it("keeps an organization or team webhook's owner when another admin saves it", async () => {
    const bob = await adminActor(db, "bob");
    const org = await hookFor({ kind: "organization" });
    const team = await hookFor({ kind: "team", teamId: acme });
    await adminUpdateWebhook(db, cipher, bob, org.id, { scope: { kind: "organization" }, url: "https://other.example.com/o" });
    await adminUpdateWebhook(db, cipher, bob, team.id, { scope: { kind: "team", teamId: acme }, active: false });
    const owner = async (id: string) => (await db.select().from(webhook).where(eq(webhook.id, id)))[0].ownerUserId;
    expect([await owner(org.id), await owner(team.id)]).toEqual(["ada", "ada"]);
    await adminUpdateWebhook(db, cipher, bob, team.id, { scope: { kind: "organization" } });
    expect(await owner(team.id)).toBe("ada");
    await adminUpdateWebhook(db, cipher, bob, team.id, { scope: { kind: "person", userId: "cy" } });
    expect(await owner(team.id)).toBe("cy");
  });

  it("caps webhooks per scope target, on create and when a webhook moves", async () => {
    const full = [];
    for (let i = 0; i < 25; i++) full.push(await hookFor({ kind: "team", teamId: acme }));
    expect(await code(hookFor({ kind: "team", teamId: acme }))).toBe("LIMIT_REACHED");
    const org = await hookFor({ kind: "organization" });
    expect(await code(adminUpdateWebhook(db, cipher, ADMIN, org.id, { scope: { kind: "team", teamId: acme } }))).toBe("LIMIT_REACHED");
    expect((await db.select().from(webhook).where(eq(webhook.id, org.id)))[0]).toMatchObject({ instanceWide: true, teamId: null });
    expect(await code(adminUpdateWebhook(db, cipher, ADMIN, full[0].id, { scope: { kind: "team", teamId: acme }, url: "https://other.example.com/t" }))).toBe("OK");
  });

  it("reads and writes scope tokens", () => {
    const targets: WebhookTarget[] = [{ kind: "organization" }, { kind: "team", teamId: "t1" }, { kind: "person", userId: "u1" }, { kind: "eventType", eventTypeId: "e1" }];
    expect(targets.map(scopeToken)).toEqual(["organization", "team:t1", "person:u1", "event-type:e1"]);
    for (const target of targets) expect(parseWebhookTarget(scopeToken(target))).toEqual(target);
    expect(parseWebhookFilter("team")).toEqual({ kind: "team" });
    expect(parseWebhookFilter("event-type:e1")).toEqual({ kind: "eventType", id: "e1" });
    for (const junk of [undefined, null, "", "everyone", "team:", "organization:x", `team:${"x".repeat(65)}`]) expect(parseWebhookFilter(junk)).toBeNull();
    expect(parseWebhookTarget("team")).toBeNull();
  });

  it("offers every team, every active person and every event type but managed copies", async () => {
    await db.update(user).set({ disabledAt: new Date() }).where(eq(user.id, "eve"));
    const choices = await webhookScopeChoices(db, ADMIN);
    expect(choices.teams).toEqual([{ id: acme, name: "Acme" }]);
    expect(choices.people.map((p) => p.id)).toEqual(["ada", "bob", "cy", "dee"]);
    expect(choices.eventTypes.map((e) => e.id).sort()).toEqual(["et-acme", "et-eve", "et-own", "et-tpl"]);
    expect(choices.eventTypes.find((e) => e.id === "et-acme")).toEqual({ id: "et-acme", title: "Acme call", teamId: acme, teamName: "Acme", ownerName: "Ada" });
  });
});
