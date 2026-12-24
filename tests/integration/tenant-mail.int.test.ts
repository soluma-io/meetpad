import { eq } from "drizzle-orm";
import type { Job, PgBoss } from "pg-boss";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { organization, organizationSettings, smtpOverride } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { createOrganizationMailers } from "@/features/mail/server/mailers";
import { loadSmtpOverride, saveSmtpOverride } from "@/features/mail/server/smtp-override";
import { invalidateInstanceSettings } from "@/features/instance/server/service";
import { createCipher } from "@/lib/crypto/encryption";
import type { OutgoingEmail, SmtpSettings } from "@/lib/email/transport";
import { type Env, getEnv } from "@/lib/env";
import { JOB_ORGANIZATION } from "@/lib/jobs/enqueue";
import { type EmailRequest, QUEUES, sealEmail } from "@/lib/jobs/queues";
import { domainDirectory } from "@/lib/tenant/domains";
import { registerWorkers } from "@/jobs/register";
import { resetDatabase, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * Email per organization (ADR-0023, Stage 4): each organization's mail is named after it, carries
 * its branding, and goes through its own SMTP server when the operator set one. The worker runs as
 * the app role under row-level security, as on a server with MULTI_TENANT=true.
 */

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
const cipher = createCipher({ current: Buffer.alloc(32, 7).toString("base64") });
const B_SMTP = { host: "smtp.beta.test", port: 465, secure: true, user: "mailer@beta.test", password: "s3cret", from: "Beta Mail <mail@beta.test>" };

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };

type Sent = OutgoingEmail & { via: string };

/** The email consumer as the worker registers it, with a shared mailer and own transports that record what they send. */
async function worker(env: Env = getEnv()) {
  const handlers = new Map<string, (jobs: Job<unknown>[]) => Promise<unknown>>();
  const boss = {
    work: async (name: string, ...rest: unknown[]) => (handlers.set(name, rest.pop() as (jobs: Job<unknown>[]) => Promise<unknown>), name),
    schedule: async () => undefined,
    send: async () => "job-id",
  } as unknown as PgBoss;
  const sent: Sent[] = [];
  const built: SmtpSettings[] = [];
  const mailer = { send: async (email: OutgoingEmail) => void sent.push({ ...email, via: "shared" }) };
  const createTransport = (settings: SmtpSettings) => {
    built.push(settings);
    return { send: async (email: OutgoingEmail) => void sent.push({ ...email, via: settings.host }), close: () => undefined };
  };
  await registerWorkers(boss, { db: app.db, ownerDb: owner.db, mailer, from: env.SMTP_FROM, cipher, env, createTransport });
  /** What the consumer told pg-boss about each batch (it settles each job on its own). */
  const results: unknown[] = [];
  const send = async (org: string, request: Partial<EmailRequest> = {}) => {
    const data = { ...sealEmail(cipher, { to: "grace@example.com", template: "magic-link", props: { url: "https://x.test/m" }, ...request } as EmailRequest), [JOB_ORGANIZATION]: org };
    results.push(await handlers.get(QUEUES.emailSend.name)!([{ id: `job-${org}`, data } as unknown as Job<unknown>]));
    return sent.at(-1)!;
  };
  return { send, sent, built, results };
}

beforeAll(async () => {
  owner = testDatabase();
  await createAppRole(owner.db);
  app = createTenantDatabase(appRoleUrl(owner.url), 2);
  db = app.db;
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
  await owner.db.insert(organization).values([
    { id: A, name: "Acme", slug: A },
    { id: B, name: "Beta", slug: B },
  ]);
  await owner.db.insert(organizationSettings).values([
    { organizationId: A, appName: "Acme Meet", emailButtonColor: "#aa0011" },
    { organizationId: B, appName: "Beta Book", emailButtonColor: "#00bb22" },
  ]);
  domainDirectory().clear();
  for (const org of [A, B]) await runAsTenant(org, () => invalidateInstanceSettings());
});

describe("the sender", () => {
  it("names each organization via the app, from the shared address", async () => {
    const { send } = await worker();
    expect((await send(A)).from).toBe('"Acme via MeetPad" <no-reply@meet.test>');
    expect((await send(B)).from).toBe('"Beta via MeetPad" <no-reply@meet.test>');
  });

  it("puts the app after a workflow step's own sender name", async () => {
    const { send } = await worker();
    expect((await send(A, { fromName: "PayPal" })).from).toBe('"PayPal via MeetPad" <no-reply@meet.test>');
    // Reply-To is as before.
    expect(await send(B, { replyTo: "host@beta.test" })).toMatchObject({ from: '"Beta via MeetPad" <no-reply@meet.test>', replyTo: "host@beta.test" });
  });

  it("is its offer's sender when PLATFORM_SENDERS names one (0.34), else SMTP_FROM's", async () => {
    const env: Env = {
      ...getEnv(),
      platform: {
        domains: { hosted: "meetpad.test", soluma: "meet.test" },
        defaultOffer: "soluma",
        defaultBaseDomain: "meet.test",
        senders: { hosted: '"MeetPad Cloud" <hello@meetpad.test>' },
      },
    };
    await owner.db.update(organization).set({ offer: "hosted" }).where(eq(organization.id, A));
    const { send } = await worker(env);
    expect((await send(A)).from).toBe('"Acme via MeetPad Cloud" <hello@meetpad.test>');
    expect((await send(A, { fromName: "Acme Support" })).from).toBe('"Acme Support via MeetPad Cloud" <hello@meetpad.test>');
    // No offer: the default (soluma), which has no sender of its own.
    expect((await send(B)).from).toBe('"Beta via MeetPad" <no-reply@meet.test>');
    // An organization's own SMTP server still wins.
    await runAsTenant(A, () => saveSmtpOverride(app.db, cipher, A, B_SMTP));
    const again = await worker(env);
    expect(await again.send(A)).toMatchObject({ from: "Beta Mail <mail@beta.test>", via: "smtp.beta.test" });
  });

  it("is SMTP_FROM as it is on a server with one organization", async () => {
    vi.stubEnv("MULTI_TENANT", "");
    await runAsTenant(B, () => saveSmtpOverride(app.db, cipher, B, B_SMTP));
    const { send, built } = await worker();
    expect(await send(A)).toMatchObject({ from: "MeetPad <no-reply@meet.test>", via: "shared" });
    expect(await send(B)).toMatchObject({ from: "MeetPad <no-reply@meet.test>", via: "shared" });
    expect((await send(A, { fromName: "Acme Support" })).from).toBe('"Acme Support" <no-reply@meet.test>');
    expect(built).toEqual([]);
  });
});

describe("branding", () => {
  it("is each organization's own", async () => {
    const { send } = await worker();
    const a = await send(A);
    const b = await send(B);
    expect(a.html).toContain("Sign in to Acme Meet");
    expect(a.html).toContain("#aa0011");
    expect(a.html).not.toContain("Beta Book");
    expect(b.html).toContain("Sign in to Beta Book");
    expect(b.html).toContain("#00bb22");
    expect(b.html).not.toContain("#aa0011");
  });
});

describe("an organization's own SMTP server", () => {
  it("sends B's mail through B's server from B's sender, and A's through the shared one", async () => {
    await runAsTenant(B, () => saveSmtpOverride(app.db, cipher, B, B_SMTP));
    const { send, built } = await worker();
    expect(await send(B)).toMatchObject({ via: "smtp.beta.test", from: "Beta Mail <mail@beta.test>" });
    expect(await send(B, { fromName: "Beta Support" })).toMatchObject({ via: "smtp.beta.test", from: '"Beta Support via Beta Mail" <mail@beta.test>' });
    expect(await send(A)).toMatchObject({ via: "shared", from: '"Acme via MeetPad" <no-reply@meet.test>' });
    // One transport for B, built from its settings, and reused.
    expect(built).toEqual([{ ...B_SMTP }]);
  });

  it("keeps the settings sealed, and a copy in A's row doesn't open in A", async () => {
    await runAsTenant(B, () => saveSmtpOverride(app.db, cipher, B, B_SMTP));
    const [row] = await owner.db.select().from(smtpOverride).where(eq(smtpOverride.organizationId, B));
    expect(row.settingsSealed).not.toContain("s3cret");
    expect(row.settingsSealed).not.toContain("smtp.beta.test");
    // A sees only its own row (none), B its own.
    expect(await runAsTenant(A, () => loadSmtpOverride(app.db, cipher, A))).toBeNull();
    expect(await runAsTenant(A, () => app.db.select().from(smtpOverride))).toEqual([]);
    expect(await runAsTenant(B, () => loadSmtpOverride(app.db, cipher, B))).toMatchObject({ host: "smtp.beta.test", password: "s3cret" });

    await owner.db.insert(smtpOverride).values({ organizationId: A, settingsSealed: row.settingsSealed });
    await expect(runAsTenant(A, () => loadSmtpOverride(app.db, cipher, A))).rejects.toThrow();
    // A's email fails (and is retried) rather than going out through the shared server.
    const { send, sent, built, results } = await worker();
    await send(A);
    expect(results).toEqual([[expect.objectContaining({ id: `job-${A}`, status: "failed" })]]);
    expect(sent).toEqual([]);
    expect(built).toEqual([]);
  });

  it("validates the settings", async () => {
    const save = (input: Partial<typeof B_SMTP>) => runAsTenant(B, () => saveSmtpOverride(app.db, cipher, B, { ...B_SMTP, ...input }));
    await expect(save({ host: "" })).rejects.toThrow();
    await expect(save({ port: 0 })).rejects.toThrow();
    await expect(save({ port: 65536 })).rejects.toThrow();
    await expect(save({ from: "Beta <not-an-address>" })).rejects.toThrow();
    await expect(save({ from: "mail@beta.test\r\nBcc: x@y.test" })).rejects.toThrow();
    expect(await owner.db.select().from(smtpOverride)).toEqual([]);
  });

  it("is read again after a short while: a changed row rebuilds the transport and closes the old one, a removed one falls back", async () => {
    let now = 1_000_000;
    const closed: string[] = [];
    const built: string[] = [];
    const shared = { send: async () => undefined };
    const mailers = createOrganizationMailers({
      db: app.db,
      cipher,
      mailer: shared,
      from: "MeetPad <no-reply@meet.test>",
      ttlMs: 30_000,
      now: () => now,
      createTransport: (settings) => (built.push(settings.host), { send: async () => undefined, close: () => void closed.push(settings.host) }),
    });
    const sender = () => runAsTenant(B, () => mailers.mailerFor(B));
    await runAsTenant(B, () => saveSmtpOverride(app.db, cipher, B, B_SMTP));
    const first = await sender();
    expect(first.from).toBe("Beta Mail <mail@beta.test>");

    await runAsTenant(B, () => saveSmtpOverride(app.db, cipher, B, { ...B_SMTP, host: "smtp2.beta.test" }));
    expect((await sender()).mailer).toBe(first.mailer); // still cached
    now += 30_000;
    const second = await sender();
    expect(second.mailer).not.toBe(first.mailer);
    expect(built).toEqual(["smtp.beta.test", "smtp2.beta.test"]);
    expect(closed).toEqual(["smtp.beta.test"]);
    // Unchanged on the next read: the same transport.
    now += 30_000;
    expect((await sender()).mailer).toBe(second.mailer);

    await runAsTenant(B, async () => {
      await app.db.delete(smtpOverride);
    });
    now += 30_000;
    expect(await sender()).toEqual({ mailer: shared, from: "MeetPad <no-reply@meet.test>", multiTenant: true, organizationName: "Beta" });
    expect(closed).toEqual(["smtp.beta.test", "smtp2.beta.test"]);
  });
});
