import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { auditEvent, organization, organizationDomain } from "@/db/schema";
import { runAsTenant } from "@/db/tenant";
import {
  addCustomDomain,
  DomainError,
  GRACE_MS,
  listDomains,
  MAX_CUSTOM_DOMAINS,
  PENDING_TTL_MS,
  recheckCustomDomains,
  removeCustomDomain,
  setPrimaryDomain,
  verifyCustomDomain,
} from "@/features/domains/server/service";
import { updateOrganization } from "@/features/platform/server/organizations";
import { createDomainRecheckHandler } from "@/jobs/domain-recheck";
import { challengeName, type TxtLookup } from "@/lib/tenant/dns";
import { domainDirectory } from "@/lib/tenant/domains";
import { organizationAppUrl, organizationOrigins, organizationSignInUrl } from "@/lib/tenant/origin";
import { GET as allowedRoute } from "@/app/api/platform/v1/domains/allowed/route";
import { NO_OFFERS } from "@/lib/tenant/offers";
import { resetDatabase, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * Custom domains (ADR-0023, Stage 7): an organization's administrator adds a host of their own,
 * proves it with a TXT record, and the host then serves the organization (proxy, links, the
 * on-demand TLS `ask`). The re-check job takes a verification back after the grace period, and a
 * plan without custom domains takes them all back at once.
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
    PLATFORM_BASE_DOMAIN: "meet.test",
  });
  return { ...actual, getEnv: () => env };
});

const A = "acme";
const B = "beta";
const T0 = Date.parse("2026-12-01T08:00:00Z");
const HOUR = 3_600_000;
const server = { appUrl: "https://meet.test", baseDomains: ["meet.test"] };
const admin = { actor: { id: "admin-1", label: "Ada <ada@acme.example>" }, ip: "203.0.113.9", userAgent: "test" };

let owner: ReturnType<typeof testDatabase>;

/** A DNS that answers what the test publishes: `txt[name] = values`. */
const dns = () => {
  const txt: Record<string, string[]> = {};
  let fail: string | null = null;
  const lookup: TxtLookup = async (name) => {
    if (fail) throw Object.assign(new Error(fail), { code: fail });
    if (!(name in txt)) throw Object.assign(new Error("queryTxt ENOTFOUND"), { code: "ENOTFOUND" });
    return txt[name].map((value) => [value]);
  };
  return { txt, lookup, failWith: (code: string | null) => (fail = code) };
};

const row = async (host: string) => (await owner.db.select().from(organizationDomain).where(eq(organizationDomain.host, host)))[0];
const auditOf = (org: string) =>
  owner.db.select({ action: auditEvent.action, targetId: auditEvent.targetId, data: auditEvent.data }).from(auditEvent).where(eq(auditEvent.organizationId, org));

async function add(host: string, org = A, now = T0) {
  return addCustomDomain(owner.db, { organizationId: org, host, server, now, ...admin });
}

async function addVerified(host: string, org = A, now = T0) {
  const net = dns();
  const domain = await add(host, org, now);
  net.txt[challengeName(domain.host)] = [domain.token!];
  await verifyCustomDomain(owner.db, { organizationId: org, host, lookup: net.lookup, now, ...admin });
  return { net, token: domain.token! };
}

beforeAll(async () => {
  owner = testDatabase();
  await createAppRole(owner.db);
  // The process's host directory reads organization_domain with the app role, as a server's does.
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
  await owner.db.insert(organizationDomain).values([
    { host: "acme.meet.test", organizationId: A, isPrimary: true, createdAt: new Date(T0 - HOUR) },
    { host: "beta.meet.test", organizationId: B, isPrimary: true, createdAt: new Date(T0 - HOUR) },
  ]);
  domainDirectory().clear();
});

afterEach(() => {
  vi.stubEnv("MULTI_TENANT", "true");
});

describe("adding a custom domain", () => {
  it("stores it unverified with a token, and it does not serve yet", async () => {
    const domain = await add("https://Book.Acme.example/");
    expect(domain).toMatchObject({ host: "book.acme.example", kind: "custom", isPrimary: false, serving: false, verifiedAt: null });
    expect(domain.token).toMatch(/^mp-[0-9a-f]{32}$/);
    expect(await domainDirectory().organizationFor("book.acme.example")).toBeNull();
    expect(await auditOf(A)).toEqual([expect.objectContaining({ action: "domain.added", targetId: "book.acme.example" })]);
    // Adding it again is a no-op that keeps the token.
    expect((await add("book.acme.example")).token).toBe(domain.token);
  });

  it("refuses invalid names, the server's own names and a host another organization uses", async () => {
    await expect(add("localhost")).rejects.toMatchObject({ code: "invalid" });
    await expect(add("book.acme.example:8443")).rejects.toMatchObject({ code: "invalid" });
    await expect(add("meet.test")).rejects.toMatchObject({ code: "reserved" });
    await expect(add("beta.meet.test")).rejects.toMatchObject({ code: "reserved" });
    await add("book.shared.example", B);
    await expect(add("book.shared.example")).rejects.toMatchObject({ code: "taken" });
  });

  it("lets another organization take a claim nobody verified within the pending period", async () => {
    await add("book.shared.example", B, T0);
    await expect(add("book.shared.example", A, T0 + PENDING_TTL_MS - 1)).rejects.toBeInstanceOf(DomainError);
    const taken = await add("book.shared.example", A, T0 + PENDING_TTL_MS);
    expect(taken.serving).toBe(false);
    expect((await row("book.shared.example")).organizationId).toBe(A);
    expect(await auditOf(B)).toContainEqual(expect.objectContaining({ action: "domain.removed", data: { reason: "claimed_elsewhere" } }));
    // A verified domain is never taken.
    await addVerified("book.verified.example", B, T0);
    await expect(add("book.verified.example", A, T0 + 2 * PENDING_TTL_MS)).rejects.toMatchObject({ code: "taken" });
  });

  it("counts the pending period from when a domain lost its verification, not from when it was added", async () => {
    const { net } = await addVerified("book.shared.example", B, T0);
    delete net.txt[challengeName("book.shared.example")];
    await recheckCustomDomains(owner.db, { lookup: net.lookup, now: T0 + HOUR });
    const lost = T0 + HOUR + GRACE_MS;
    expect(await recheckCustomDomains(owner.db, { lookup: net.lookup, now: lost })).toMatchObject({ unverified: 1 });
    expect((await row("book.shared.example")).pendingSince?.getTime()).toBe(lost);
    // Added long ago, but waiting only since it lost its verification: still B's.
    await expect(add("book.shared.example", A, lost + 1)).rejects.toMatchObject({ code: "taken" });
    await expect(add("book.shared.example", A, lost + PENDING_TTL_MS - 1)).rejects.toMatchObject({ code: "taken" });
    expect((await add("book.shared.example", A, lost + PENDING_TTL_MS)).host).toBe("book.shared.example");
  });

  it("stops at MAX_CUSTOM_DOMAINS", async () => {
    for (let i = 0; i < MAX_CUSTOM_DOMAINS; i++) await add(`d${i}.acme.example`);
    await expect(add("one-more.acme.example")).rejects.toMatchObject({ code: "limit" });
  });

  it("is refused when the organization's plan doesn't include custom domains (Stage 5's seam)", async () => {
    await owner.db.update(organization).set({ customDomains: false }).where(eq(organization.id, A));
    await expect(add("book.acme.example")).rejects.toMatchObject({ code: "entitlement" });
  });
});

describe("verifying", () => {
  it("verifies only when the TXT record holds the token", async () => {
    const net = dns();
    const { token } = await add("book.acme.example");
    const verify = () => verifyCustomDomain(owner.db, { organizationId: A, host: "book.acme.example", lookup: net.lookup, now: T0 + HOUR, ...admin });

    expect((await verify()).result).toBe("missing");
    net.txt["_meetpad-challenge.book.acme.example"] = ["mp-somebody-else"];
    expect((await verify()).result).toBe("mismatch");
    net.failWith("ETIMEOUT");
    expect((await verify()).result).toBe("error");
    expect((await row("book.acme.example")).verifiedAt).toBeNull();

    net.failWith(null);
    net.txt["_meetpad-challenge.book.acme.example"] = ["v=spf1 -all", token!];
    const { result, domain } = await verify();
    expect(result).toBe("ok");
    expect(domain).toMatchObject({ serving: true, checkResult: "ok", verifiedAt: new Date(T0 + HOUR) });
    expect(await auditOf(A)).toContainEqual(expect.objectContaining({ action: "domain.verified", targetId: "book.acme.example" }));
    domainDirectory().clear();
    expect(await domainDirectory().hostEntry("book.acme.example")).toEqual({ organizationId: A, custom: true });
  });

  it("gives a custom domain from before 0.33 that has no token one, to publish", async () => {
    await owner.db.insert(organizationDomain).values({ host: "old.acme.example", organizationId: A, kind: "custom", createdAt: new Date(T0 - 30 * 24 * HOUR) });
    const net = dns();
    const first = await verifyCustomDomain(owner.db, { organizationId: A, host: "old.acme.example", lookup: net.lookup, now: T0, ...admin });
    expect(first.result).toBe("missing");
    expect(first.domain).toMatchObject({ serving: false, pendingSince: new Date(T0) });
    expect(first.domain.token).toMatch(/^mp-[0-9a-f]{32}$/);
    net.txt[challengeName("old.acme.example")] = [first.domain.token!];
    const second = await verifyCustomDomain(owner.db, { organizationId: A, host: "old.acme.example", lookup: net.lookup, now: T0 + HOUR, ...admin });
    expect(second).toMatchObject({ result: "ok", domain: { serving: true } });
  });

  it("works on the organization's own domains only", async () => {
    const net = dns();
    await add("book.beta.example", B);
    await expect(verifyCustomDomain(owner.db, { organizationId: A, host: "book.beta.example", lookup: net.lookup, ...admin })).rejects.toMatchObject({ code: "not_found" });
    await expect(removeCustomDomain(owner.db, { organizationId: A, host: "book.beta.example", ...admin })).rejects.toMatchObject({ code: "not_found" });
    await expect(setPrimaryDomain(owner.db, { organizationId: A, host: "beta.meet.test", ...admin })).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("the primary domain", () => {
  it("is what links use once picked; sign-in stays on the subdomain", async () => {
    await expect(add("book.acme.example").then(() => setPrimaryDomain(owner.db, { organizationId: A, host: "book.acme.example", ...admin }))).rejects.toMatchObject({
      code: "not_serving",
    });
    await addVerified("book.acme.example");
    await setPrimaryDomain(owner.db, { organizationId: A, host: "book.acme.example", ...admin });
    domainDirectory().clear();

    expect(await organizationAppUrl(A)).toBe("https://book.acme.example");
    expect(await organizationSignInUrl(A)).toBe("https://acme.meet.test");
    expect(await organizationOrigins(A)).toEqual({ primary: "https://book.acme.example", signIn: "https://acme.meet.test", others: ["https://acme.meet.test"] });
    // Inside a request or job of the organization too.
    expect(await runAsTenant(A, () => organizationAppUrl())).toBe("https://book.acme.example");
    // Another organization is untouched.
    expect(await organizationAppUrl(B)).toBe("https://beta.meet.test");
  });

  it("goes back to the subdomain when the custom primary is removed", async () => {
    await addVerified("book.acme.example");
    await setPrimaryDomain(owner.db, { organizationId: A, host: "book.acme.example", ...admin });
    await expect(removeCustomDomain(owner.db, { organizationId: A, host: "acme.meet.test", ...admin })).rejects.toMatchObject({ code: "not_custom" });
    await removeCustomDomain(owner.db, { organizationId: A, host: "book.acme.example", ...admin });
    expect((await listDomains(owner.db, A)).map((d) => [d.host, d.isPrimary])).toEqual([["acme.meet.test", true]]);
    domainDirectory().clear();
    expect(await organizationAppUrl(A)).toBe("https://acme.meet.test");
  });

  it("is the server's APP_URL on a server with one organization", async () => {
    vi.stubEnv("MULTI_TENANT", "false");
    expect(await organizationAppUrl(A)).toBe("https://meet.test");
    expect(await organizationSignInUrl(A)).toBe("https://meet.test");
  });
});

describe("the re-check job", () => {
  it("keeps a domain through the grace period, then stops serving it and moves the primary back", async () => {
    const { net } = await addVerified("book.acme.example");
    await setPrimaryDomain(owner.db, { organizationId: A, host: "book.acme.example", ...admin });

    // Still there: fine.
    expect(await recheckCustomDomains(owner.db, { lookup: net.lookup, now: T0 + HOUR })).toMatchObject({ checked: 1, failing: 0, unverified: 0 });
    // Gone: the grace period starts.
    delete net.txt["_meetpad-challenge.book.acme.example"];
    expect(await recheckCustomDomains(owner.db, { lookup: net.lookup, now: T0 + 2 * HOUR })).toMatchObject({ failing: 1 });
    expect(await row("book.acme.example")).toMatchObject({ failingSince: new Date(T0 + 2 * HOUR), checkResult: "missing", isPrimary: true });
    // A DNS failure changes nothing.
    net.failWith("ESERVFAIL");
    await recheckCustomDomains(owner.db, { lookup: net.lookup, now: T0 + 2 * HOUR + GRACE_MS });
    expect(await row("book.acme.example")).toMatchObject({ failingSince: new Date(T0 + 2 * HOUR), checkResult: "error" });
    expect((await row("book.acme.example")).verifiedAt).not.toBeNull();
    net.failWith(null);
    // Still gone after the grace period: no longer verified, and the subdomain is primary again.
    expect(await recheckCustomDomains(owner.db, { lookup: net.lookup, now: T0 + 2 * HOUR + GRACE_MS })).toMatchObject({ unverified: 1 });
    expect(await row("book.acme.example")).toMatchObject({ verifiedAt: null, failingSince: null, isPrimary: false });
    expect((await row("acme.meet.test")).isPrimary).toBe(true);
    expect(await auditOf(A)).toContainEqual(expect.objectContaining({ action: "domain.unverified", data: { reason: "record_missing" } }));
  });

  it("forgives a record that comes back within the grace period", async () => {
    const { net, token } = await addVerified("book.acme.example");
    delete net.txt["_meetpad-challenge.book.acme.example"];
    await recheckCustomDomains(owner.db, { lookup: net.lookup, now: T0 + HOUR });
    net.txt["_meetpad-challenge.book.acme.example"] = [token];
    await recheckCustomDomains(owner.db, { lookup: net.lookup, now: T0 + 2 * HOUR });
    delete net.txt["_meetpad-challenge.book.acme.example"];
    await recheckCustomDomains(owner.db, { lookup: net.lookup, now: T0 + HOUR + GRACE_MS });
    // The grace period started again at the second disappearance.
    expect(await row("book.acme.example")).toMatchObject({ failingSince: new Date(T0 + HOUR + GRACE_MS) });
    expect((await row("book.acme.example")).verifiedAt).not.toBeNull();
  });

  it("verifies a waiting domain once its record appears, within the pending period only", async () => {
    const net = dns();
    const fresh = await add("book.acme.example", A, T0);
    const stale = await add("old.acme.example", A, T0 - PENDING_TTL_MS);
    net.txt[challengeName(fresh.host)] = [fresh.token!];
    net.txt[challengeName(stale.host)] = [stale.token!];
    const changed = vi.fn();
    await createDomainRecheckHandler({ db: owner.db, lookup: net.lookup, enabled: true, onChanged: changed, now: () => T0 + HOUR })();
    expect((await row("book.acme.example")).verifiedAt).toEqual(new Date(T0 + HOUR));
    expect((await row("old.acme.example")).verifiedAt).toBeNull();
    expect(changed).toHaveBeenCalledOnce();
  });

  it("does nothing on a server with one organization", async () => {
    const net = dns();
    const fresh = await add("book.acme.example");
    net.txt[challengeName(fresh.host)] = [fresh.token!];
    await createDomainRecheckHandler({ db: owner.db, lookup: net.lookup, enabled: false })();
    expect((await row("book.acme.example")).verifiedAt).toBeNull();
  });
});

describe("plans", () => {
  it("a plan that drops custom domains stops them serving at once, and verifying needs the plan again", async () => {
    const { net } = await addVerified("book.acme.example");
    await setPrimaryDomain(owner.db, { organizationId: A, host: "book.acme.example", ...admin });
    await updateOrganization(owner.db, A, { customDomains: false }, { enqueue: async () => undefined, env: { PLATFORM_EVENTS_URL: undefined, platform: NO_OFFERS } as never });
    expect(await row("book.acme.example")).toMatchObject({ verifiedAt: null, isPrimary: false });
    expect((await row("acme.meet.test")).isPrimary).toBe(true);
    expect(await auditOf(A)).toContainEqual(expect.objectContaining({ action: "domain.unverified", data: { reason: "plan" } }));
    await expect(verifyCustomDomain(owner.db, { organizationId: A, host: "book.acme.example", lookup: net.lookup, ...admin })).rejects.toMatchObject({ code: "entitlement" });
    // The job holds the line too, when the plan changed some other way.
    await owner.db.update(organization).set({ customDomains: true }).where(eq(organization.id, A));
    await verifyCustomDomain(owner.db, { organizationId: A, host: "book.acme.example", lookup: net.lookup, ...admin });
    await owner.db.update(organization).set({ customDomains: false }).where(eq(organization.id, A));
    expect(await recheckCustomDomains(owner.db, { lookup: net.lookup, now: T0 + HOUR })).toMatchObject({ withdrawnForPlan: 1, checked: 0 });
    expect((await row("book.acme.example")).verifiedAt).toBeNull();
  });
});

describe("GET /api/platform/v1/domains/allowed (on-demand TLS ask)", () => {
  const ask = (domain: string) => allowedRoute(new Request(`http://meetpad:3000/api/platform/v1/domains/allowed?domain=${encodeURIComponent(domain)}`));

  it("answers 200 for subdomains and verified custom domains of active organizations only", async () => {
    await addVerified("book.acme.example");
    await add("pending.acme.example");
    domainDirectory().clear();
    expect((await ask("book.acme.example")).status).toBe(200);
    expect((await ask("acme.meet.test")).status).toBe(200);
    expect((await ask("pending.acme.example")).status).toBe(404);
    expect((await ask("nowhere.example")).status).toBe(404);
    expect((await ask("book.acme.example:443")).status).toBe(404);

    await owner.db.update(organization).set({ status: "suspended" }).where(eq(organization.id, A));
    domainDirectory().clear();
    expect((await ask("book.acme.example")).status).toBe(404);
  });

  it("answers for an organization's hosts under every offer's base domain (0.34)", async () => {
    // Beta's hosted address next to its first one, and a hosted organization on the other base domain only.
    await owner.db.insert(organization).values({ id: "gamma", name: "Gamma", slug: "gamma", offer: "hosted" });
    await owner.db.insert(organizationDomain).values([
      { host: "beta.meetpad.test", organizationId: B },
      { host: "gamma.meetpad.test", organizationId: "gamma", isPrimary: true },
    ]);
    domainDirectory().clear();
    for (const host of ["acme.meet.test", "beta.meet.test", "beta.meetpad.test", "gamma.meetpad.test"]) expect((await ask(host)).status, host).toBe(200);
    expect((await ask("acme.meetpad.test")).status).toBe(404);
  });

  it("does not exist on a server with one organization", async () => {
    vi.stubEnv("MULTI_TENANT", "false");
    expect((await ask("acme.meet.test")).status).toBe(404);
  });

  it("never refuses the proxy's own questions, which carry no client address", async () => {
    const statuses = new Set<number>();
    for (let i = 0; i < 400; i++) statuses.add((await ask(`random-${i}.example`)).status);
    expect(statuses).toEqual(new Set([404]));
    expect((await ask("acme.meet.test")).status).toBe(200);
  });

  it("limits how often one client asks", async () => {
    const statuses = new Set<number>();
    const request = () =>
      allowedRoute(new Request("http://meetpad:3000/api/platform/v1/domains/allowed?domain=x.example", { headers: { "x-forwarded-for": "198.51.100.77" } }));
    for (let i = 0; i < 305; i++) statuses.add((await request()).status);
    expect(statuses).toEqual(new Set([404, 429]));
    expect((await request()).headers.get("retry-after")).toBe("60");
  });
});

it("keeps the organization's rows to itself: a domain change is audited in its own log only", async () => {
  await addVerified("book.acme.example");
  expect(await owner.db.select().from(auditEvent).where(and(eq(auditEvent.organizationId, B), eq(auditEvent.targetType, "domain")))).toEqual([]);
});
