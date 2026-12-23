import { and, eq, like, sql } from "drizzle-orm";
import { fromDrizzle, type PgBoss } from "pg-boss";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import {
  attendee,
  booking,
  connectedCalendar,
  credential,
  funnelEvent,
  hostedAccount,
  instanceInvitation,
  organization,
  privateLink,
  signup,
  team,
  teamInvitation,
  teamInviteLink,
  user,
} from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { createEventType } from "@/features/event-types/server/service";
import { clearHostedCache } from "@/features/hosted/server/account";
import { FUNNEL_STEPS } from "@/features/hosted/server/funnel";
import { sendDueStages } from "@/features/hosted/server/lifecycle";
import { DAY_MS, type HostedTerms } from "@/features/hosted/state";
import { provisionOrganization, type TxEnqueue, updateOrganization } from "@/features/platform/server/organizations";
import { createHostedLifecycleHandler, type HostedLifecycleDeps } from "@/jobs/hosted-lifecycle";
import { createMaintenanceHandler } from "@/jobs/maintenance";
import { registerWorkers } from "@/jobs/register";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { renderEmail } from "@/lib/email/templates";
import { newId } from "@/lib/ids";
import { getProducer } from "@/lib/jobs/boss";
import { enqueueWith } from "@/lib/jobs/enqueue";
import { type EmailJobPayload, openEmail, QUEUES, SCHEDULES } from "@/lib/jobs/queues";
import { domainDirectory } from "@/lib/tenant/domains";
import { clearAuditLog, resetDatabase, testDatabase } from "./helpers";
import { form } from "./team-fixtures";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * The hourly job of self-serve organizations (ADR-0024): each email once and only while it is true,
 * the steps of the funnel with their own time, and the deletion at the end. The emails are real
 * jobs in pg-boss's table, queued in the job's own transaction.
 */

const HOUR = 60 * 60_000;
const SIGNED_UP = Date.UTC(2030, 2, 10, 12);
const TRIAL_END = SIGNED_UP + 7 * DAY_MS;
const DELETE_AT = TRIAL_END + 30 * DAY_MS;
const SELF_SERVE = { url: "https://meetpad.test/start", host: "meetpad.test", offer: null, baseDomain: "meetpad.test", trialDays: 7, retentionDays: 30 };
const ENV = {
  APP_URL: "https://meet.example.com",
  AUTH_SECRET: "test-secret-test-secret-test-secret-00",
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  OIDC_ONLY: false,
  oidc: null,
  DOMAIN_DNS_SERVERS: [],
  platform: { domains: {}, defaultOffer: null, defaultBaseDomain: "meetpad.test", senders: {} },
  selfServe: SELF_SERVE,
  billing: { currency: "USD", monthlyPrice: 1000, yearlyPrice: 800, minSeats: 3, stripe: { secretKey: "sk_test_x", webhookSecret: "whsec_x" } },
};
const env = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("@/lib/env", () => ({ getEnv: () => env.current }));

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };
let boss: PgBoss;
const cipher = cipherFromEnv(ENV as never);
const TERMS: HostedTerms = { retentionDays: 30, billing: true };

/** Queues as the worker does: in the transaction it is handed. */
const enqueue: TxEnqueue = async (tx, key, payload, options) => {
  await enqueueWith(boss, key, payload, { ...options, db: fromDrizzle(tx, sql) });
};
const deps = (now: number, over: Partial<HostedLifecycleDeps> = {}): HostedLifecycleDeps => ({
  db: owner.db,
  enabled: true,
  terms: TERMS,
  cipher: (id) => cipher.forOrganization(id),
  enqueue,
  appUrl: async (id) => `https://${id}.meetpad.test`,
  hasLiveSubscription: async () => false,
  now: () => now,
  ...over,
});
const run = (now: number, over: Partial<HostedLifecycleDeps> = {}) => createHostedLifecycleHandler(deps(now, over))();

async function signUp(slug = "acme", name = "Acme") {
  await provisionOrganization(
    owner.db,
    {
      slug,
      name,
      firstAdminEmail: `maya@${slug}.example`,
      owner: { name: "Maya Chen", timeZone: "Pacific/Auckland" },
      trial: { endsAt: new Date(TRIAL_END), plan: "organization", interval: "monthly" },
    },
    // The welcome is another test's.
    { env: ENV as never, cipher: (id) => cipher.forOrganization(id), enqueue: async () => {}, now: () => SIGNED_UP },
  );
}
const account = async (id = "acme") => (await owner.db.select().from(hostedAccount).where(eq(hostedAccount.organizationId, id)))[0];
const change = (set: Partial<typeof hostedAccount.$inferInsert>, id = "acme") => owner.db.update(hostedAccount).set(set).where(eq(hostedAccount.organizationId, id));
const exists = async (id = "acme") => (await owner.db.$count(organization, eq(organization.id, id))) === 1;
const setStatus = (status: "active" | "suspended" | "cancelled", now: number) =>
  updateOrganization(owner.db, "acme", { status }, { env: ENV as never, enqueue: async () => {}, now: () => now });

/** Every lifecycle email queued for an organization, oldest first, as its worker would open it. */
async function mails(id = "acme") {
  const { rows } = await owner.db.execute<{ data: EmailJobPayload }>(
    sql`SELECT data FROM pgboss.job WHERE name = ${QUEUES.emailSend.name} AND data->>'organizationId' = ${id} ORDER BY created_on, id`,
  );
  return rows.map(({ data }) => {
    const request = openEmail(cipher.forOrganization(id), data);
    if (request.template !== "hosted-lifecycle") throw new Error(`An email nobody expected: ${request.template}`);
    return { to: request.to, ...request.props };
  });
}
const stages = async (id = "acme") => (await mails(id)).map((mail) => mail.stage).toSorted();
const clearJobs = () => owner.db.execute(sql`DELETE FROM pgboss.job`);

async function addPerson(id: string, set: Partial<typeof user.$inferInsert> = {}, org = "acme") {
  await owner.db.insert(user).values({ id, organizationId: org, name: id, email: `${id}@${org}.example`, emailVerified: true, ...set });
}
async function addCalendar(at: number, org = "acme") {
  const [maya] = await owner.db.select({ id: user.id }).from(user).where(eq(user.organizationId, org));
  const id = newId();
  await owner.db.insert(credential).values({ id, organizationId: org, userId: maya.id, provider: "google", label: id, encryptedPayload: "x" });
  await owner.db.insert(connectedCalendar).values({ id: newId(), organizationId: org, credentialId: id, userId: maya.id, externalId: "primary", name: "Work", createdAt: new Date(at) });
}

beforeAll(async () => {
  owner = testDatabase();
  await createAppRole(owner.db);
  app = createTenantDatabase(appRoleUrl(owner.url), 2);
  boss = await getProducer(owner.url);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await clearJobs();
  await removeOtherOrganizations(owner.db);
  const domains = (globalThis as { __meetpadDomains?: { pool: { end: () => Promise<void> } } }).__meetpadDomains;
  await domains?.pool.end();
  await app.close();
  await owner.close();
});
beforeEach(async () => {
  vi.stubEnv("MULTI_TENANT", "true");
  vi.stubEnv("DATABASE_URL", owner.url); // read by the directory of hosts
  env.current = { ...ENV, DATABASE_URL: owner.url, DATABASE_OWNER_URL: owner.url };
  clearHostedCache();
  await clearJobs();
  await resetDatabase(owner.db);
  await clearAuditLog(owner.db);
  await removeOtherOrganizations(owner.db);
});
afterEach(() => vi.useRealTimers());

describe("the emails of an organization that never pays", () => {
  it("come one by one, each once, and end with its deletion", async () => {
    await signUp();
    const told: [number, string[]][] = [
      [SIGNED_UP + 23 * HOUR, []],
      [SIGNED_UP + 24 * HOUR, ["calendar"]],
      [SIGNED_UP + 25 * HOUR, []],
      [TRIAL_END - 2 * DAY_MS, ["ending"]],
      [TRIAL_END - 1, []],
      [TRIAL_END, ["ended"]],
      [TRIAL_END + 20 * DAY_MS, []],
      [DELETE_AT - 2 * DAY_MS, ["deletion"]],
      [DELETE_AT - 1, []],
    ];
    for (const [now, expected] of told) {
      await clearJobs();
      await run(now);
      expect({ day: (now - SIGNED_UP) / DAY_MS, stages: await stages() }).toEqual({ day: (now - SIGNED_UP) / DAY_MS, stages: expected });
      expect(await exists()).toBe(true);
    }
    await run(DELETE_AT);
    expect(await exists()).toBe(false);
  });

  it("go to its own pages, with the day in the reader's own time zone", async () => {
    await signUp();
    await run(SIGNED_UP + 24 * HOUR);
    await run(TRIAL_END - 2 * DAY_MS);
    await run(TRIAL_END);
    await run(DELETE_AT - 2 * DAY_MS);
    const to = "maya@acme.example";
    const timeZone = "Pacific/Auckland";
    const billing = "https://acme.meetpad.test/settings/billing";
    expect(await mails()).toEqual([
      { to, timeZone, stage: "calendar", organizationName: "Acme", url: "https://acme.meetpad.test/availability/calendars" },
      { to, timeZone, stage: "ending", organizationName: "Acme", url: billing, date: TRIAL_END },
      { to, timeZone, stage: "ended", organizationName: "Acme", url: billing, date: DELETE_AT },
      { to, timeZone, stage: "deletion", organizationName: "Acme", url: billing, date: DELETE_AT },
    ]);
    const { to: _to, ...props } = (await mails())[3];
    // Noon in UTC is the next day in Auckland.
    expect((await renderEmail({ template: "hosted-lifecycle", props })).subject).toBe("Acme will be deleted on Wednesday, April 17, 2030");
  });

  it("go to every administrator who can sign in, and to nobody else", async () => {
    await signUp();
    await addPerson("omar", { role: "admin", timeZone: "Europe/Berlin" });
    await addPerson("member");
    await addPerson("left", { role: "admin", disabledAt: new Date(SIGNED_UP) });
    await addPerson("unproven", { role: "admin", emailVerified: false });
    await run(TRIAL_END);
    expect((await mails()).map(({ to, timeZone }) => ({ to, timeZone })).toSorted((a, b) => a.to.localeCompare(b.to))).toEqual([
      { to: "maya@acme.example", timeZone: "Pacific/Auckland" },
      { to: "omar@acme.example", timeZone: "Europe/Berlin" },
    ]);
  });

  it("nudge nobody who has a calendar", async () => {
    await signUp();
    await addCalendar(SIGNED_UP + HOUR);
    await run(SIGNED_UP + 30 * HOUR);
    expect(await mails()).toEqual([]);
  });

  it("say no deletion day where data is kept, and nothing is deleted there", async () => {
    await signUp();
    const kept = { terms: { retentionDays: 0, billing: true } };
    await run(TRIAL_END, kept);
    await run(TRIAL_END + 900 * DAY_MS, kept);
    expect(await mails()).toMatchObject([{ stage: "ended" }]);
    expect((await mails())[0].date).toBeUndefined();
    expect(await exists()).toBe(true);
  });
});

describe("when no worker ran for a while", () => {
  it("only what is still true goes out, and the data is kept its whole time from then", async () => {
    await signUp();
    const back = DELETE_AT + 7 * DAY_MS;
    await run(back);
    expect(await mails()).toMatchObject([{ stage: "ended", date: back + 30 * DAY_MS }]);
    await run(back + 28 * DAY_MS);
    expect(await stages()).toEqual(["deletion", "ended"]);
    await run(back + 30 * DAY_MS - 1);
    expect(await exists()).toBe(true);
    await run(back + 30 * DAY_MS);
    expect(await exists()).toBe(false);
  });

  it("billing that is switched on late, or off and on again, starts the time anew", async () => {
    await signUp();
    const free = { terms: { retentionDays: 30, billing: false } };
    for (const day of [1, 30, 59]) await run(TRIAL_END + day * DAY_MS, free);
    expect(await mails()).toEqual([]);
    const on = TRIAL_END + 60 * DAY_MS;
    for (const day of [0, 1, 2, 3, 27]) await run(on + day * DAY_MS);
    expect(await mails()).toMatchObject([{ stage: "ended", date: on + 30 * DAY_MS }]);
    expect(await exists()).toBe(true);
    // Off for a while: the pause and what was said about it are gone.
    await run(on + 28 * DAY_MS, free);
    expect(await account()).toMatchObject({ sentStages: ["welcome"], pausedNoticeAt: null });
    const again = on + 90 * DAY_MS;
    for (const day of [0, 2, 27]) await run(again + day * DAY_MS);
    expect((await mails()).map((mail) => mail.date)).toEqual([on + 30 * DAY_MS, again + 30 * DAY_MS]);
    expect(await exists()).toBe(true);
  });

  it("nothing is deleted while there is nobody to tell", async () => {
    await signUp();
    await owner.db.update(user).set({ disabledAt: new Date(SIGNED_UP) }).where(eq(user.organizationId, "acme"));
    for (const day of [0, 1, 2, 3, 30]) await run(DELETE_AT + day * DAY_MS);
    expect(await mails()).toEqual([]);
    expect(await exists()).toBe(true);
    expect(await account()).toMatchObject({ sentStages: ["welcome"], deletionNoticeAt: null });
  });
});

describe("an organization that pays", () => {
  it("hears nothing and stays", async () => {
    await signUp();
    await change({ subscriptionStatus: "active", customerId: "cus_1" });
    for (const now of [TRIAL_END - DAY_MS, TRIAL_END, DELETE_AT - DAY_MS, DELETE_AT + 400 * DAY_MS]) await run(now);
    expect(await mails()).toEqual([]);
    expect(await exists()).toBe(true);
  });

  it("is told again when it stops, and gets a whole notice again", async () => {
    await signUp();
    await run(TRIAL_END);
    await run(DELETE_AT - 2 * DAY_MS);
    await change({ subscriptionStatus: "active" });
    // The names billing takes out when a subscription pays.
    expect((await account()).sentStages).toEqual(["welcome", "ended", "deletion"]);
    await run(DELETE_AT);
    expect(await exists()).toBe(true);
    expect((await account()).sentStages).toEqual(["welcome"]);
    const lapse = DELETE_AT + 60 * DAY_MS;
    await change({ subscriptionStatus: "canceled", endedAt: new Date(lapse) });
    await clearJobs();
    await run(lapse);
    expect(await mails()).toMatchObject([{ stage: "ended", date: lapse + 30 * DAY_MS }]);
    await run(lapse + DAY_MS);
    expect(await stages()).toEqual(["ended"]);
    await run(lapse + 28 * DAY_MS);
    expect(await stages()).toEqual(["deletion", "ended"]);
    await run(lapse + 30 * DAY_MS - 1);
    expect(await exists()).toBe(true);
    await run(lapse + 30 * DAY_MS);
    expect(await exists()).toBe(false);
  });
});

describe("once and only once", () => {
  it("two workers at the same moment send one email", async () => {
    await signUp();
    // Each takes its time between reading the row and committing, so they overlap.
    const slowly: TxEnqueue = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await enqueue(...args);
    };
    await Promise.all([run(TRIAL_END, { enqueue: slowly }), run(TRIAL_END, { enqueue: slowly })]);
    expect(await stages()).toEqual(["ended"]);
  });

  it("a worker that dies between the emails and the mark leaves neither, and the next sends them", async () => {
    await signUp();
    await addPerson("omar", { role: "admin" });
    let queued = 0;
    const dying: TxEnqueue = async (...args) => {
      await enqueue(...args);
      if (++queued === 2) throw new Error("the worker died");
    };
    await run(TRIAL_END, { enqueue: dying });
    expect(queued).toBe(2);
    expect(await mails()).toEqual([]);
    expect((await account()).sentStages).toEqual(["welcome"]);
    await run(TRIAL_END + HOUR);
    expect(await stages()).toEqual(["ended", "ended"]);
  });
});

describe("the others", () => {
  it("get their emails when one organization fails", async () => {
    await signUp("acme");
    await signUp("beta", "Beta");
    const appUrl = async (id: string) => {
      if (id === "acme") throw new Error("no address");
      return `https://${id}.meetpad.test`;
    };
    await run(TRIAL_END, { appUrl });
    expect(await mails("acme")).toEqual([]);
    expect(await mails("beta")).toMatchObject([{ stage: "ended", to: "maya@beta.example", url: "https://beta.meetpad.test/settings/billing" }]);
  });

  it.each(["suspended", "cancelled"] as const)("a %s organization hears nothing and is not deleted", async (status) => {
    await signUp();
    await run(TRIAL_END);
    await run(DELETE_AT - 2 * DAY_MS);
    await clearJobs();
    await setStatus(status, DELETE_AT - DAY_MS);
    await run(DELETE_AT + 90 * DAY_MS);
    // Nor when it was suspended after the job listed it.
    expect(await sendDueStages(owner.db, "acme", deps(DELETE_AT + 90 * DAY_MS))).toEqual([]);
    expect(await mails()).toEqual([]);
    expect(await exists()).toBe(true);
    // Back again: a notice from before counts for nothing.
    const back = DELETE_AT + 91 * DAY_MS;
    await setStatus("active", back);
    await run(back + HOUR);
    expect(await mails()).toMatchObject([{ stage: "deletion", date: back + HOUR + 2 * DAY_MS }]);
    expect(await exists()).toBe(true);
  });

  it("an organization without a trial, and the server's own, are never touched", async () => {
    await owner.db.insert(organization).values({ id: "beta", name: "Beta", slug: "beta" });
    await addPerson("bo", { role: "admin" }, "beta");
    await addPerson("root", { role: "admin" }, "default");
    await owner.db.insert(hostedAccount).values({ id: newId(), organizationId: "default", plan: "organization", trialEndsAt: new Date(TRIAL_END), createdAt: new Date(SIGNED_UP) });
    for (const now of [SIGNED_UP + 30 * HOUR, TRIAL_END, DELETE_AT, DELETE_AT + 90 * DAY_MS]) await run(now);
    expect([...(await mails("beta")), ...(await mails("default"))]).toEqual([]);
    expect([await exists("beta"), await exists("default")]).toEqual([true, true]);
    await owner.db.delete(hostedAccount);
  });

  it("nothing ends where no plan can be bought, and nothing runs without self-serve", async () => {
    await signUp();
    for (const now of [TRIAL_END - DAY_MS, TRIAL_END, DELETE_AT, DELETE_AT + 9 * DAY_MS]) await run(now, { terms: { retentionDays: 30, billing: false } });
    await run(TRIAL_END, { enabled: false });
    expect(await mails()).toEqual([]);
    expect(await exists()).toBe(true);
  });
});

describe("the steps of the funnel its rows show", () => {
  const steps = async (org = "acme") =>
    Object.fromEntries((await owner.db.select().from(funnelEvent).where(eq(funnelEvent.organizationId, org))).map((row) => [row.step, row.occurredAt.getTime()]));
  const at = (hours: number) => SIGNED_UP + hours * HOUR;

  async function book(hours: number, email: string, source: "web" | "embed" | "api" | "reschedule", eventTypeId: string, organizerId: string) {
    const id = newId();
    const start = DELETE_AT + hours * HOUR;
    await owner.db.insert(booking).values({
      id, organizationId: "acme", uid: id, manageTokenHash: id, icalUid: id, eventTypeId, organizerId, status: "accepted", title: "Intro", timeZone: "UTC", source,
      startAt: new Date(start), endAt: new Date(start + HOUR), createdAt: new Date(at(hours)),
    });
    await owner.db.insert(attendee).values({ id: newId(), organizationId: "acme", bookingId: id, name: "x", email, timeZone: "UTC" });
  }
  async function eventType() {
    const [maya] = await owner.db.select({ id: user.id }).from(user).where(eq(user.organizationId, "acme"));
    const type = await runAsTenant("acme", () => createEventType(app.db, maya.id, form({ slug: "intro", title: "Intro" }), { defaultReminder: false }));
    return { maya: maya.id, type };
  }

  it("are none right after the sign-up, whose own administrator is no teammate", async () => {
    await signUp();
    await run(at(1));
    expect(Object.keys(await steps()).toSorted()).toEqual(["organization_created", "trial_started"]);
  });

  it("carry the first row's own time, whenever the job sees them, and never move", async () => {
    await signUp();
    const { maya, type } = await eventType();
    await addCalendar(at(9));
    await addCalendar(at(3));
    await book(4, "maya@acme.example", "web", type, maya); // trying their own page
    await book(5, "grace@example.com", "api", type, maya);
    await book(6, "grace@example.com", "embed", type, maya);
    await owner.db.insert(instanceInvitation).values([
      { id: newId(), organizationId: "acme", email: "a@acme.example", createdAt: new Date(at(8)), expiresAt: new Date(at(99)) },
      { id: newId(), organizationId: "acme", email: "b@acme.example", createdAt: new Date(at(7)), expiresAt: new Date(at(99)) },
    ]);
    await run(at(20));
    const first = { calendar_connected: at(3), first_booking_received: at(5), first_event_shared: at(6), teammate_invited: at(7) };
    expect(await steps()).toMatchObject(first);
    await owner.db.delete(connectedCalendar).where(eq(connectedCalendar.createdAt, new Date(at(3))));
    await run(at(21));
    expect(await steps()).toMatchObject(first);
    // The sign-up's own two steps and billing come from elsewhere.
    const elsewhere = ["signup_started", "email_verified", "billing_added"];
    expect(Object.keys(await steps()).toSorted()).toEqual(FUNNEL_STEPS.filter((step) => !elsewhere.includes(step)).toSorted());
  });

  it("count a single-use link as shared, and a team's invitation or link as a teammate invited", async () => {
    await signUp();
    const { type } = await eventType();
    await owner.db.insert(privateLink).values({ id: newId(), organizationId: "acme", eventTypeId: type, tokenHash: "t", encryptedToken: "x", createdAt: new Date(at(2)) });
    const teamId = newId();
    await owner.db.insert(team).values({ id: teamId, organizationId: "acme", name: "Sales", slug: "sales" });
    await owner.db.insert(teamInvitation).values({ id: newId(), organizationId: "acme", teamId, email: "a@x.example", createdAt: new Date(at(6)), expiresAt: new Date(at(99)) });
    await owner.db.insert(teamInviteLink).values({ id: newId(), organizationId: "acme", teamId, tokenHash: "l", encryptedToken: "x", createdAt: new Date(at(4)), expiresAt: new Date(at(99)) });
    await run(at(20));
    expect(await steps()).toMatchObject({ first_event_shared: at(2), teammate_invited: at(4) });
    expect((await steps()).first_booking_received).toBeUndefined();
  });

  it("stay each organization's own", async () => {
    await signUp("acme");
    await signUp("beta", "Beta");
    await addCalendar(at(3), "beta");
    await run(at(20));
    expect((await steps("acme")).calendar_connected).toBeUndefined();
    expect((await steps("beta")).calendar_connected).toBe(at(3));
  });
});

describe("in the worker", () => {
  it("runs every hour, with the organization's own address and the server's terms", async () => {
    expect(SCHEDULES.filter((s) => s.queue === QUEUES.hostedLifecycle.name)).toEqual([{ queue: "hosted.lifecycle", cron: "41 * * * *" }]);
    await signUp("acme");
    await signUp("beta", "Beta");
    const handlers = new Map<string, (jobs: unknown[]) => Promise<unknown>>();
    const recorder = {
      work: async (name: string, ...rest: unknown[]) => void handlers.set(name, rest.at(-1) as never),
      schedule: async () => {},
      send: boss.send.bind(boss),
    };
    await registerWorkers(recorder as never, { db: app.db, ownerDb: owner.db, mailer: { send: async () => {} } as never, from: "x@example.com", cipher, env: env.current as never });
    const job = () => handlers.get(QUEUES.hostedLifecycle.name)!([]);
    vi.useFakeTimers({ toFake: ["Date"], now: TRIAL_END });
    await job();
    vi.setSystemTime(DELETE_AT - 2 * DAY_MS);
    await job();
    expect((await mails()).map(({ stage, url, date }) => ({ stage, url, date })).toSorted((a, b) => a.stage.localeCompare(b.stage))).toEqual(
      ["deletion", "ended"].map((stage) => ({ stage, url: "https://acme.meetpad.test/settings/billing", date: DELETE_AT })),
    );
    // Without a way to ask Stripe, one with a Stripe customer stays; the other goes, and its host with it.
    await change({ customerId: "cus_1" }, "beta");
    expect(await domainDirectory().organizationFor("acme.meetpad.test")).toBe("acme");
    vi.setSystemTime(DELETE_AT);
    await job();
    expect([await exists("acme"), await exists("beta")]).toEqual([false, true]);
    expect(await domainDirectory().organizationFor("acme.meetpad.test")).toBeNull();
  });
});

describe("the maintenance job", () => {
  it("forgets people who never finished signing up", async () => {
    const row = (id: string, expiresAt: number) => ({ id, tokenHash: id, email: "x@example.com", plan: "organization", interval: "monthly", locale: "en", expiresAt: new Date(expiresAt) });
    await owner.db.insert(signup).values([row("prune-old", SIGNED_UP - 1), row("prune-new", SIGNED_UP + 1)]);
    await createMaintenanceHandler({ db: owner.db, now: () => new Date(SIGNED_UP) })();
    expect(await owner.db.select({ id: signup.id }).from(signup).where(and(like(signup.id, "prune-%")))).toEqual([{ id: "prune-new" }]);
    await owner.db.delete(signup);
  });
});
