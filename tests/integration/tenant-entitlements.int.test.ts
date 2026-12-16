import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { account, organization, organizationDomain, rateLimit, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { setDisabledBySubject } from "@/features/admin-users/server/by-subject";
import { setUserDisabled } from "@/features/admin-users/server/service";
import { addOrganizationDomain, PlatformError } from "@/features/platform/server/organizations";
import { createSmsSendHandler } from "@/jobs/sms-send";
import { OIDC_PROVIDER_ID } from "@/lib/auth/oidc";
import { createCipher } from "@/lib/crypto/encryption";
import { assertSeatAvailable, EntitlementError, entitlementsFor, NO_LIMITS } from "@/lib/entitlements";
import type { SmsMessage } from "@/lib/integrations/sms/types";
import { authRequest, resetDatabase, testAuth, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * The entitlements seam (ADR-0023, Stage 5): on a hosted server (MULTI_TENANT) the control plane's
 * plan sets an organization's seats, its daily SMS and whether it may add custom domains, and
 * MeetPad checks them when an account is created or enabled, when an SMS goes out and when a
 * domain is added. A server with one organization has no limits. Requests run as the app role
 * under row-level security, like a shared server.
 */

const A = "plan_a";
const B = "plan_b";
const PASSWORD = "correct horse battery";

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };

const inA = <T,>(fn: () => T | PromiseLike<T>) => runAsTenant(A, fn);
const inB = <T,>(fn: () => T | PromiseLike<T>) => runAsTenant(B, fn);

beforeAll(async () => {
  owner = testDatabase();
  await createAppRole(owner.db);
  app = createTenantDatabase(appRoleUrl(owner.url), 3);
});

afterAll(async () => {
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  await app.close();
  await owner.close();
});

beforeEach(async () => {
  vi.stubEnv("MULTI_TENANT", "true");
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  await owner.db.insert(organization).values([
    { id: A, name: "Plan A", slug: A, plan: "team-2", seatLimit: 2, smsDailyLimit: 2, customDomains: false },
    { id: B, name: "Plan B", slug: B },
  ]);
});

afterEach(() => vi.unstubAllEnvs());

const person = (org: string, id: string, extra: Partial<typeof user.$inferInsert> = {}) =>
  owner.db.insert(user).values({ id, organizationId: org, name: id, email: `${id}@example.com`, emailVerified: true, ...extra });

async function signUp(org: string, email: string, ip: string, signupMode: "open" | "invite_only" = "open") {
  const { auth } = testAuth(app.db, { signupMode });
  return runAsTenant(org, async () => {
    const response = await auth.handler(authRequest("/sign-up/email", { email, password: PASSWORD, name: "New Person" }, ip));
    return { status: response.status, body: (await response.json().catch(() => null)) as { code?: string } | null };
  });
}

describe("seats", () => {
  it("refuses a new account once the plan's seats are taken, and counts only accounts that are not disabled", async () => {
    await person(A, "a1");
    expect((await signUp(A, "a2@example.com", "203.0.113.31")).status).toBe(200);
    const refused = await signUp(A, "a3@example.com", "203.0.113.32");
    expect(refused).toEqual({ status: 403, body: expect.objectContaining({ code: "SEAT_LIMIT_REACHED" }) });
    expect(await owner.db.select().from(user).where(eq(user.email, "a3@example.com"))).toHaveLength(0);

    // A disabled account frees its seat.
    await owner.db.update(user).set({ disabledAt: new Date() }).where(eq(user.id, "a1"));
    expect((await signUp(A, "a3@example.com", "203.0.113.33")).status).toBe(200);

    // B's plan sets no limit.
    for (const [i, local] of ["b1", "b2", "b3"].entries()) expect((await signUp(B, `${local}@example.com`, `203.0.113.4${i}`)).status).toBe(200);
  });

  it("refuses to enable an account when that would take a seat the plan doesn't have", async () => {
    await person(A, "admin_a", { role: "admin" });
    await person(A, "a2");
    await person(A, "a3", { disabledAt: new Date() });
    await expect(inA(() => setUserDisabled(app.db, "admin_a", "a3", false))).rejects.toBeInstanceOf(EntitlementError);
    expect((await owner.db.select({ disabledAt: user.disabledAt }).from(user).where(eq(user.id, "a3")))[0].disabledAt).not.toBeNull();
    // Enabling one already enabled takes no new seat; disabling needs none.
    await expect(inA(() => setUserDisabled(app.db, "admin_a", "a2", false))).resolves.toMatchObject({ allowed: true });
    await expect(inA(() => setUserDisabled(app.db, "admin_a", "a2", true))).resolves.toMatchObject({ allowed: true });
    await expect(inA(() => setUserDisabled(app.db, "admin_a", "a3", false))).resolves.toMatchObject({ allowed: true });
  });

  it("keeps the identity provider from turning an account on past the plan's seats", async () => {
    await person(A, "a1");
    await person(A, "a2");
    await person(A, "a3", { disabledAt: new Date() });
    await owner.db.insert(account).values({ id: "acc-a3", organizationId: A, userId: "a3", providerId: OIDC_PROVIDER_ID, accountId: "sub-a3" });
    expect(await inA(() => setDisabledBySubject(app.db, "sub-a3", false))).toEqual({ ok: false, reason: "SEAT_LIMIT" });
    await owner.db.update(user).set({ disabledAt: new Date() }).where(eq(user.id, "a2"));
    expect(await inA(() => setDisabledBySubject(app.db, "sub-a3", false))).toEqual({ ok: true, found: 1, changed: 1, sessionsEnded: 0 });
  });

  it("reads only the organization's own plan as the app role", async () => {
    expect(await inA(() => entitlementsFor(app.db))).toEqual({ seatLimit: 2, smsDailyLimit: 2, customDomains: false });
    expect(await inB(() => entitlementsFor(app.db))).toEqual(NO_LIMITS);
    // A can't see B's row, so it can't read B's plan.
    await expect(inA(() => entitlementsFor(app.db, B))).rejects.toThrow(/No organization/);
  });
});

describe("the first account of an organization", () => {
  it("does not become its administrator on a shared server, and needs an invitation when sign-ups are invite-only", async () => {
    expect((await signUp(B, "first@example.com", "203.0.113.51")).status).toBe(200);
    expect((await owner.db.select({ role: user.role }).from(user).where(eq(user.email, "first@example.com")))[0].role).toBe("user");
    expect((await signUp(A, "first@example.com", "203.0.113.52", "invite_only")).status).toBe(403);
    // A sign-up makes an account inside the host's organization, never an organization.
    expect((await owner.db.select({ id: organization.id }).from(organization)).map((o) => o.id).toSorted()).toEqual([A, B, "default"].toSorted());
  });
});

describe("SMS", () => {
  it("caps an organization's day at its plan's limit, and leaves an organization without one at the server's", async () => {
    const cipher = createCipher({ current: Buffer.alloc(32, 9).toString("base64") });
    const sent: SmsMessage[] = [];
    const handler = createSmsSendHandler({
      db: app.db,
      cipher,
      sms: { provider: "http", send: async (message) => (sent.push(message), { ok: true, providerId: `p${sent.length}` }) },
      perNumberDaily: 100,
      dailyLimit: 3,
      planDailyLimit: async () => (await entitlementsFor(app.db)).smsDailyLimit,
    });
    const job = (n: number) => ({ id: `j${n}`, data: { to: `+1555000010${n}`, sealedBody: cipher.encrypt(`hello ${n}`) } });
    for (const n of [1, 2, 3]) await inA(() => handler([job(n)]));
    expect(sent).toHaveLength(2);
    for (const n of [4, 5, 6, 7]) await inB(() => handler([job(n)]));
    expect(sent).toHaveLength(5);
    expect(await owner.db.select({ org: rateLimit.organizationId, count: rateLimit.count }).from(rateLimit).where(eq(rateLimit.key, "sms:instance")).orderBy(rateLimit.organizationId)).toEqual([
      { org: A, count: 3 },
      { org: B, count: 4 },
    ]);
  });
});

describe("custom domains", () => {
  it("are refused when the plan doesn't include them; a subdomain of the server always works", async () => {
    await expect(addOrganizationDomain(owner.db, { host: "book.acme.example", organizationId: A, kind: "custom" })).rejects.toMatchObject({ code: "entitlement" });
    await expect(addOrganizationDomain(owner.db, { host: "book.acme.example", organizationId: A, kind: "custom" })).rejects.toBeInstanceOf(PlatformError);
    await addOrganizationDomain(owner.db, { host: "plan-a.meet.test", organizationId: A, primary: true });
    await addOrganizationDomain(owner.db, { host: "book.b.example", organizationId: B, kind: "custom" });
    await owner.db.update(organization).set({ customDomains: true }).where(eq(organization.id, A));
    await addOrganizationDomain(owner.db, { host: "book.acme.example", organizationId: A, kind: "custom" });
  });
});

describe("a server with one organization", () => {
  it("has no limits, whatever the organization's row says", async () => {
    vi.stubEnv("MULTI_TENANT", "");
    await owner.db.update(organization).set({ seatLimit: 0, smsDailyLimit: 0, customDomains: false }).where(eq(organization.id, "default"));
    await person("default", "d1");
    expect(await entitlementsFor(owner.db, "default")).toEqual(NO_LIMITS);
    await expect(assertSeatAvailable(owner.db, "default")).resolves.toBeUndefined();
    await addOrganizationDomain(owner.db, { host: "book.default.example", organizationId: "default", kind: "custom" });
    await owner.db.update(organization).set({ seatLimit: null, smsDailyLimit: null, customDomains: null }).where(eq(organization.id, "default"));
    await owner.db.delete(organizationDomain).where(eq(organizationDomain.organizationId, "default"));
  });
});
