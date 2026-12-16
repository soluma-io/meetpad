import type { Job, PgBoss } from "pg-boss";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { organization, organizationDomain, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { createBooking } from "@/features/bookings/server/service";
import { DEFAULT_EVENT_TYPE, eventTypeFormSchema } from "@/features/event-types/schemas";
import { createEventType, findPublicEventType, findPublicHost } from "@/features/event-types/server/service";
import { ensureDefaultSchedule } from "@/features/schedules/server/service";
import { invalidateInstanceSettings } from "@/features/instance/server/service";
import { createCipher } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { JOB_ORGANIZATION } from "@/lib/jobs/enqueue";
import { type EmailJobPayload, openEmail, QUEUES } from "@/lib/jobs/queues";
import { domainDirectory } from "@/lib/tenant/domains";
import { registerWorkers } from "@/jobs/register";
import { GET as icsRoute } from "@/app/api/bookings/[uid]/ics/route";
import { resetDatabase, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * Links MeetPad builds outside a request (job emails, ICS files) point at the organization's own
 * primary host (ADR-0023, Stage 3), never at another organization's or the server's APP_URL. The
 * iCalendar UID's domain is an identifier, not a link: it stays the server's.
 */

const KEY = Buffer.alloc(32, 7).toString("base64");
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  const env = actual.parseEnv({
    NODE_ENV: "test",
    DATABASE_URL: "postgres://unused@localhost/unused",
    APP_URL: "https://meet.test",
    AUTH_SECRET: "test-secret-test-secret-test-secret-00",
    ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    SMTP_HOST: "localhost",
    SMTP_FROM: "MeetPad <no-reply@meet.test>",
  });
  return { ...actual, getEnv: () => env };
});
let db: Database;
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));

const A = "org_a";
const B = "org_b";
const NOW = Date.parse("2026-10-01T08:00:00Z");
const MON_10 = Date.parse("2026-10-05T10:00:00Z");
/** Without an organization source: sealed values open in any organization, which keeps the test short. */
const cipher = createCipher({ current: KEY });

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };

async function seed() {
  for (const org of [A, B]) await owner.db.insert(organization).values({ id: org, name: org.toUpperCase(), slug: org });
  await owner.db.insert(organizationDomain).values([
    { host: "a.meet.test", organizationId: A, isPrimary: true },
    { host: "b.meet.test", organizationId: B, isPrimary: true },
  ]);
}

/** A booking in `org`, of an event type that needs the host's confirmation when `requested`. */
async function book(org: string, requested = false) {
  return runAsTenant(org, async () => {
    await app.db.insert(user).values({ id: `${org}_ada`, name: "Ada", email: "ada@example.com", username: "ada", emailVerified: true, timeZone: "UTC" });
    await ensureDefaultSchedule(app.db, `${org}_ada`, "UTC");
    await createEventType(
      app.db,
      `${org}_ada`,
      eventTypeFormSchema.parse({ ...DEFAULT_EVENT_TYPE, title: "Intro", slug: "intro", minNoticeMinutes: 0, requiresConfirmation: requested }),
      {},
    );
    const host = (await findPublicHost(app.db, "ada"))!;
    const eventType = (await findPublicEventType(app.db, host.id, "intro"))!;
    const booker = { name: "Grace", email: "grace@example.com", timeZone: "UTC", locale: "en" };
    return createBooking(app.db, { host, eventType, start: MON_10, durationMin: 30, booker, guests: [], now: NOW });
  });
}

/** The worker's consumers, registered on a stand-in for pg-boss that keeps what they queue. */
async function worker() {
  const handlers = new Map<string, (jobs: Job<unknown>[]) => Promise<unknown>>();
  const sent: { name: string; data: Record<string, unknown> }[] = [];
  const boss = {
    work: async (name: string, ...rest: unknown[]) => (handlers.set(name, rest.pop() as (jobs: Job<unknown>[]) => Promise<unknown>), name),
    schedule: async () => undefined,
    send: async (name: string, data: Record<string, unknown>) => (sent.push({ name, data }), "job-id"),
  } as unknown as PgBoss;
  const mailer = { send: async () => undefined } as never;
  await registerWorkers(boss, { db: app.db, ownerDb: owner.db, mailer, from: "no-reply@meet.test", cipher, env: getEnv() });
  /** Runs one booking job as `org` and returns the emails it queued, opened, as text with ICS lines unfolded. */
  const process = async (org: string, bookingId: string, event: "created" | "requested", token: string) => {
    sent.length = 0;
    const job = { id: `job-${bookingId}`, data: { bookingId, event, sealedToken: cipher.encrypt(token), [JOB_ORGANIZATION]: org }, retryCount: 0, retryLimit: 0 };
    await handlers.get(QUEUES.bookingProcess.name)!([job as unknown as Job<unknown>]);
    const emails = sent.filter((s) => s.name === QUEUES.emailSend.name);
    return emails.map((s) => JSON.stringify(openEmail(cipher, s.data as EmailJobPayload)).replace(/\\r\\n[ \t]/g, ""));
  };
  return { process };
}

/** Every host of an http(s) link in `text`. */
const hostsIn = (text: string) => new Set([...text.matchAll(/https?:\/\/([a-z0-9.-]+)/g)].map((m) => m[1]));

beforeAll(async () => {
  owner = testDatabase();
  await createAppRole(owner.db);
  app = createTenantDatabase(appRoleUrl(owner.url), 2);
  db = app.db;
  // The process's host directory reads organization_domain like the server's does, and the
  // environment carries APP_URL as the server's does (the UID domain is read from it).
  vi.stubEnv("DATABASE_URL", appRoleUrl(owner.url));
  vi.stubEnv("APP_URL", "https://meet.test");
});

afterAll(async () => {
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  const domains = (globalThis as { __meetpadDomains?: { pool: { end(): Promise<void> } } }).__meetpadDomains;
  await domains?.pool.end();
  delete (globalThis as { __meetpadDomains?: unknown }).__meetpadDomains;
  vi.unstubAllEnvs();
  await app.close();
  await owner.close();
});

beforeEach(async () => {
  vi.stubEnv("MULTI_TENANT", "true");
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  await seed();
  domainDirectory().clear();
  invalidateInstanceSettings();
});


describe("job emails", () => {
  it("link to the booking's organization: A's on A's host, B's on B's", async () => {
    const a = await book(A);
    const b = await book(B);
    const { process } = await worker();

    const fromA = await process(A, a.booking.id, "created", a.token);
    const fromB = await process(B, b.booking.id, "created", b.token);
    expect(fromA.length).toBeGreaterThanOrEqual(2); // the booker's confirmation and the host's notice
    expect(fromB.length).toBeGreaterThanOrEqual(2);
    for (const email of fromA) {
      expect(hostsIn(email)).toContain("a.meet.test");
      expect(hostsIn(email)).not.toContain("b.meet.test");
      expect(hostsIn(email)).not.toContain("meet.test");
    }
    for (const email of fromB) {
      expect(hostsIn(email)).toContain("b.meet.test");
      expect(hostsIn(email)).not.toContain("a.meet.test");
      expect(hostsIn(email)).not.toContain("meet.test");
    }
    // The booker's manage link (cancel and reschedule start there) carries the organization's host.
    const booker = fromB.find((email) => email.includes('"to":"grace@example.com"'))!;
    expect(booker).toContain(`https://b.meet.test/booking/${b.booking.uid}?token=`);
    // The calendar file's UID keeps the server's domain: a host change never orphans an event.
    expect(booker).toContain(`UID:${b.booking.icalUid}@meet.test`);
  });

  it("puts the host's accept and decline links on the organization's host", async () => {
    const b = await book(B, true);
    const { process } = await worker();
    const emails = await process(B, b.booking.id, "requested", b.token);
    const host = emails.find((email) => email.includes('"to":"ada@example.com"'))!;
    expect(host).toContain(`https://b.meet.test/booking/${b.booking.uid}/decide?action=accept`);
    expect(host).toContain(`https://b.meet.test/booking/${b.booking.uid}/decide?action=reject`);
    expect(hostsIn(host)).not.toContain("meet.test");
  });

  it("stay on APP_URL on a server with one organization", async () => {
    vi.stubEnv("MULTI_TENANT", "");
    const a = await book(A);
    const { process } = await worker();
    const emails = await process(A, a.booking.id, "created", a.token);
    expect(emails.length).toBeGreaterThanOrEqual(2);
    for (const email of emails) {
      expect(hostsIn(email)).toContain("meet.test");
      expect(hostsIn(email)).not.toContain("a.meet.test");
    }
  });
});

describe("the ICS download", () => {
  const download = async (org: string, uid: string, token: string) =>
    runAsTenant(org, async () => {
      const response = await icsRoute(new Request(`https://x.test/api/bookings/${uid}/ics?token=${token}`), { params: Promise.resolve({ uid }) });
      expect(response.status).toBe(200);
      return (await response.text()).replace(/\r\n[ \t]/g, "");
    });

  it("links to the organization's host and keeps the server's UID domain", async () => {
    const b = await book(B);
    const ics = await download(B, b.booking.uid, b.token);
    expect(ics).toContain(`URL:https://b.meet.test/booking/${b.booking.uid}`);
    expect(ics).toContain(`UID:${b.booking.icalUid}@meet.test`);
    expect(hostsIn(ics)).toEqual(new Set(["b.meet.test"]));
  });

  it("links to APP_URL on a server with one organization", async () => {
    vi.stubEnv("MULTI_TENANT", "");
    const b = await book(B);
    const ics = await download(B, b.booking.uid, b.token);
    expect(ics).toContain(`URL:https://meet.test/booking/${b.booking.uid}`);
  });
});
