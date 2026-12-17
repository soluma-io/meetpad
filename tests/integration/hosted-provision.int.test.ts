import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { account, auditEvent, funnelEvent, hostedAccount, instanceInvitation, organization, organizationDomain, organizationSettings, signup, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { bookingPaused, clearHostedCache, currentHostedState, forgetHosted } from "@/features/hosted/server/account";
import { recordFunnel } from "@/features/hosted/server/funnel";
import { DAY_MS } from "@/features/hosted/state";
import { addOrganizationDomain, type PlatformDeps, PlatformError, provisionOrganization, type ProvisionInput } from "@/features/platform/server/organizations";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { renderEmail } from "@/lib/email/templates";
import { type EmailJobPayload, openEmail } from "@/lib/jobs/queues";
import { clearAuditLog, resetDatabase, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, pgError, removeOtherOrganizations, RLS_REFUSED } from "./tenant-helpers";

/**
 * A self-serve sign-up's organization (ADR-0024): made by the same `provisionOrganization` as the
 * platform API's, with its first administrator's account and a trial in place of an invitation.
 */

const NOW = Date.UTC(2030, 2, 10, 12);
const SELF_SERVE = { url: "https://meetpad.test/start", host: "meetpad.test", offer: null, baseDomain: "meetpad.test", trialDays: 7, retentionDays: 30 };
const ENV = {
  APP_URL: "https://meet.example.com",
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  OIDC_ONLY: false,
  oidc: null,
  platform: { domains: {}, defaultOffer: null, defaultBaseDomain: "meetpad.test", senders: {} },
  selfServe: SELF_SERVE,
  billing: { currency: "USD", monthlyPrice: 1000, yearlyPrice: 800, minSeats: 3, stripe: { secretKey: "sk_test_x", webhookSecret: "whsec_x" } },
};
const env = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("@/lib/env", () => ({ getEnv: () => env.current }));

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };
let queued: { key: string; payload: unknown }[];

const deps = (over: Partial<PlatformDeps> = {}): PlatformDeps => ({
  env: ENV as unknown as PlatformDeps["env"],
  cipher: (id) => cipherFromEnv(ENV as never).forOrganization(id),
  enqueue: async (_tx, key, payload) => void queued.push({ key, payload }),
  now: () => NOW,
  ...over,
});
const ACME: ProvisionInput = {
  slug: "acme",
  name: "Acme",
  firstAdminEmail: "Maya@Acme.example",
  owner: { name: "Maya Chen", locale: "de", timeZone: "Europe/Berlin", provider: { id: "google", accountId: "g-1" } },
  trial: { endsAt: new Date(NOW + 7 * DAY_MS), plan: "organization", interval: "yearly" },
};

beforeAll(async () => {
  owner = testDatabase();
  await createAppRole(owner.db);
  app = createTenantDatabase(appRoleUrl(owner.url), 2);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await removeOtherOrganizations(owner.db);
  await app.close();
  await owner.close();
});
beforeEach(async () => {
  vi.stubEnv("MULTI_TENANT", "true");
  env.current = ENV;
  queued = [];
  clearHostedCache();
  await resetDatabase(owner.db);
  await clearAuditLog(owner.db);
  await removeOtherOrganizations(owner.db);
});

describe("a self-serve organization", () => {
  it("has its administrator's working account, their sign-in and a trial, and nobody to invite", async () => {
    await provisionOrganization(owner.db, ACME, deps());

    const [maya] = await owner.db.select().from(user).where(eq(user.organizationId, "acme"));
    expect(maya).toMatchObject({ email: "maya@acme.example", name: "Maya Chen", role: "admin", emailVerified: true, locale: "de", timeZone: "Europe/Berlin" });
    expect(await owner.db.select().from(account)).toMatchObject([{ organizationId: "acme", userId: maya.id, providerId: "google", accountId: "g-1", password: null }]);
    expect(await owner.db.select().from(hostedAccount)).toMatchObject([
      { organizationId: "acme", plan: "organization", interval: "yearly", trialEndsAt: new Date(NOW + 7 * DAY_MS), subscriptionStatus: null, sentStages: ["welcome"] },
    ]);
    expect(await owner.db.select({ host: organizationDomain.host }).from(organizationDomain)).toEqual([{ host: "acme.meetpad.test" }]);
    expect((await owner.db.select().from(organizationSettings).where(eq(organizationSettings.organizationId, "acme")))[0].signupMode).toBe("invite_only");
    // The invitation is the record of how the account came to be, used up.
    expect(await owner.db.select().from(instanceInvitation)).toMatchObject([{ email: "maya@acme.example", role: "admin", acceptedAt: new Date(NOW) }]);
    expect((await owner.db.select({ step: funnelEvent.step }).from(funnelEvent)).map((r) => r.step).toSorted()).toEqual(["organization_created", "trial_started"]);
    expect((await owner.db.select().from(auditEvent).where(eq(auditEvent.organizationId, "acme"))).map((e) => e.action).toSorted()).toEqual(["user.invitation_accepted", "user.invited"]);
  });

  it("is welcomed by one email, in its administrator's time zone", async () => {
    await provisionOrganization(owner.db, ACME, deps());
    expect(queued.map((job) => job.key)).toEqual(["emailSend"]);
    const request = openEmail(deps().cipher("acme"), queued[0].payload as EmailJobPayload);
    expect(request).toMatchObject({ to: "maya@acme.example", template: "hosted-lifecycle", props: { stage: "welcome", url: "https://acme.meetpad.test/home" } });
    const { to: _to, ...content } = request;
    const mail = await renderEmail(content);
    expect(mail.subject).toBe("Acme is ready on MeetPad");
    expect(mail.text).toContain("March 17, 2030");
    expect(mail.text).toContain("acme.meetpad.test");
  });

  it("is all or nothing: a failure at the last step leaves no trace", async () => {
    const failing = deps({
      within: async () => {
        throw new Error("the worker died");
      },
    });
    await expect(provisionOrganization(owner.db, ACME, failing)).rejects.toThrow("the worker died");
    expect(await owner.db.$count(organization)).toBe(1);
    expect(await owner.db.$count(user)).toBe(0);
    expect(await owner.db.$count(hostedAccount)).toBe(0);
    // And the address is free again.
    await provisionOrganization(owner.db, ACME, deps());
  });

  it("can't have the address people sign up on", async () => {
    const attempt = provisionOrganization(owner.db, { ...ACME, host: SELF_SERVE.host }, deps());
    await expect(attempt).rejects.toThrow(PlatformError);
    await expect(attempt).rejects.toMatchObject({ code: "conflict" });
  });

  it("can't be given it later either", async () => {
    vi.stubEnv("SELF_SERVE_URL", SELF_SERVE.url);
    await provisionOrganization(owner.db, ACME, deps());
    for (const kind of ["subdomain", "custom"] as const) {
      await expect(addOrganizationDomain(owner.db, { host: SELF_SERVE.host, organizationId: "acme", kind })).rejects.toMatchObject({ code: "conflict" });
    }
    expect(await owner.db.select().from(organizationDomain).where(eq(organizationDomain.host, SELF_SERVE.host))).toEqual([]);
  });

  it("leaves the platform API's organizations as they were: an invitation and no trial", async () => {
    await provisionOrganization(owner.db, { slug: "beta", name: "Beta", firstAdminEmail: "bo@beta.example" }, deps());
    expect(await owner.db.$count(user)).toBe(0);
    expect(await owner.db.$count(hostedAccount)).toBe(0);
    expect(await owner.db.$count(funnelEvent)).toBe(0);
    expect((queued[0].payload as EmailJobPayload).template).toBe("instance-invitation");
  });
});

describe("where it stands", () => {
  const asAcme = <T>(fn: () => Promise<T>) => runAsTenant("acme", fn);

  it("pauses when the trial ends, seen by the organization itself under row-level security", async () => {
    await provisionOrganization(owner.db, ACME, deps());
    await provisionOrganization(owner.db, { slug: "beta", name: "Beta", firstAdminEmail: "bo@beta.example" }, deps());
    const end = NOW + 7 * DAY_MS;
    expect(await asAcme(() => bookingPaused(app.db, end - 1))).toBe(false);
    expect(await asAcme(() => bookingPaused(app.db, end))).toBe(true);
    expect((await asAcme(() => currentHostedState(app.db, end - DAY_MS)))?.state).toEqual({ kind: "trial", endsAt: end, daysLeft: 1 });
    // An organization the platform made has no trial to end.
    expect(await runAsTenant("beta", () => bookingPaused(app.db, end + 365 * DAY_MS))).toBe(false);
    expect(await runAsTenant("beta", () => currentHostedState(app.db))).toBeNull();
  });

  it("opens again as soon as the row says it pays and the cache is dropped", async () => {
    await provisionOrganization(owner.db, ACME, deps());
    const later = NOW + 8 * DAY_MS;
    expect(await asAcme(() => bookingPaused(app.db, later))).toBe(true);
    await owner.db.update(hostedAccount).set({ subscriptionStatus: "active" });
    forgetHosted("acme");
    expect(await asAcme(() => bookingPaused(app.db, later))).toBe(false);
  });

  it("is never paused without billing, or without self-serve", async () => {
    await provisionOrganization(owner.db, ACME, deps());
    const later = NOW + 8 * DAY_MS;
    env.current = { ...ENV, billing: { ...ENV.billing, stripe: null } };
    expect(await asAcme(() => bookingPaused(app.db, later))).toBe(false);
    clearHostedCache();
    env.current = { ...ENV, selfServe: null };
    expect(await asAcme(() => bookingPaused(app.db, later))).toBe(false);
  });
});

describe("the funnel", () => {
  it("records each step once, with the time it happened", async () => {
    await provisionOrganization(owner.db, ACME, deps());
    const first = new Date(NOW + DAY_MS);
    const record = (at: Date) => runAsTenant("acme", () => recordFunnel(app.db, "acme", "calendar_connected", at));
    expect(await record(first)).toBe(true);
    expect(await record(new Date(NOW + 2 * DAY_MS))).toBe(false);
    const rows = await owner.db.select().from(funnelEvent).where(eq(funnelEvent.step, "calendar_connected"));
    expect(rows).toMatchObject([{ organizationId: "acme", occurredAt: first }]);
  });
});

describe("people part-way through signing up", () => {
  it("are invisible to every organization: the app's role reads and writes no row", async () => {
    await owner.db.insert(signup).values({
      id: "s1", tokenHash: "h", email: "maya@acme.example", plan: "organization", interval: "monthly", locale: "en", expiresAt: new Date(NOW + DAY_MS),
    });
    await provisionOrganization(owner.db, ACME, deps());
    expect(await runAsTenant("acme", () => app.db.select().from(signup))).toEqual([]);
    expect(await runAsTenant("acme", () => app.db.update(signup).set({ verifiedAt: new Date(NOW) }).returning())).toEqual([]);
    const refused = await pgError(
      runAsTenant("acme", () => app.db.execute(sql`INSERT INTO signup (id, token_hash, email, plan, interval, locale, expires_at) VALUES ('s2', 'x', 'a@b.c', 'p', 'monthly', 'en', now())`)),
    );
    expect(refused.code).toBe(RLS_REFUSED);
    await owner.db.delete(signup);
  });
});
