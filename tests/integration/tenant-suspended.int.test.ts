import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { organization, organizationDomain, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { asJobOrganization } from "@/lib/jobs/enqueue";
import { QUEUES } from "@/lib/jobs/queues";
import { DomainDirectory, domainDirectory } from "@/lib/tenant/domains";
import { UNAVAILABLE_HEADER } from "@/lib/tenant/mode";
import { ServingCache } from "@/lib/tenant/status";
import { resetDatabase, testAuth, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * A suspended organization (ADR-0023, Stage 5): its pages show a notice, its API and actions answer
 * 403, nobody signs in, and the jobs that act in its name are dropped. Its data stays. The other
 * organization on the server is untouched, and a server with one organization never asks.
 */

const A = "org_a";
const B = "org_b";

const env = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("@/lib/env", () => ({ getEnv: () => env.current }));

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };
const previousMultiTenant = process.env.MULTI_TENANT;

beforeAll(async () => {
  owner = testDatabase();
  await createAppRole(owner.db);
  app = createTenantDatabase(appRoleUrl(owner.url), 2);
  // The proxy's directory connects as the app role, as on a server.
  vi.stubEnv("DATABASE_URL", appRoleUrl(owner.url));
});

afterAll(async () => {
  vi.unstubAllEnvs();
  for (const key of ["__meetpadDomains", "__meetpadEmbedOrigins"]) {
    await (globalThis as unknown as Record<string, { pool?: { end: () => Promise<void> } } | undefined>)[key]?.pool?.end();
  }
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  await app.close();
  await owner.close();
});

beforeEach(async () => {
  env.current = { APP_URL: "http://localhost:3000", EMBED_ALLOWED_ORIGINS: [] };
  process.env.MULTI_TENANT = "true";
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  for (const org of [A, B]) {
    await owner.db.insert(organization).values({ id: org, name: org.toUpperCase(), slug: org });
    await owner.db.insert(user).values({ id: `${org}_maya`, organizationId: org, name: "Maya", email: "maya@example.com", username: "maya", emailVerified: true });
  }
  await owner.db.update(organization).set({ status: "suspended" }).where(eq(organization.id, B));
  await owner.db.insert(organizationDomain).values([
    { host: "a.meet.test", organizationId: A, isPrimary: true },
    { host: "b.meet.test", organizationId: B, isPrimary: true },
  ]);
  domainDirectory().clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  if (previousMultiTenant === undefined) delete process.env.MULTI_TENANT;
  else process.env.MULTI_TENANT = previousMultiTenant;
});

const request = (host: string, path: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
  new NextRequest(`http://${host}${path}`, { method: init.method ?? "GET", headers: { host, ...init.headers } });

async function callProxy(req: NextRequest) {
  const { proxy } = await import("@/proxy");
  return proxy(req);
}

const rewrittenTo = (res: Response) => res.headers.get("x-middleware-rewrite");
/** A request header the proxy passed on to the app (NextResponse's `x-middleware-request-*`). */
const passedOn = (res: Response, name: string) => res.headers.get(`x-middleware-request-${name}`);

describe("the proxy", () => {
  it("shows a suspended organization's notice in place of any page, with 403 and the usual headers", async () => {
    for (const path of ["/maya", "/login", "/bookings", "/"]) {
      const res = await callProxy(request("b.meet.test", path));
      // The rewrite carries the status, so the page renders the notice instead of throwing forbidden().
      expect(res.status, path).toBe(403);
      expect(new URL(rewrittenTo(res) ?? "").pathname, path).toBe("/organization_unavailable");
      expect(passedOn(res, UNAVAILABLE_HEADER), path).toBe("1");
      expect(passedOn(res, "x-nonce"), path).toBeTruthy();
      expect(res.headers.get("content-security-policy"), path).toContain("nonce-");
      expect(res.headers.get("x-robots-tag"), path).toBe("noindex");
    }
  });

  it("answers 403 to a suspended organization's API, sign-in and Server Actions", async () => {
    const calls = [
      request("b.meet.test", "/api/auth/sign-in/email", { method: "POST" }),
      request("b.meet.test", "/api/v1/bookings"),
      request("b.meet.test", "/maya", { method: "POST", headers: { "next-action": "abc", origin: "http://b.meet.test" } }),
    ];
    for (const req of calls) {
      const res = await callProxy(req);
      expect(res.status, req.nextUrl.pathname).toBe(403);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toEqual({ error: "This organization is not available.", code: "ORGANIZATION_SUSPENDED" });
    }
  });

  it("leaves the active organization alone, and never trusts a client's notice header", async () => {
    const page = await callProxy(request("a.meet.test", "/maya", { headers: { [UNAVAILABLE_HEADER]: "1" } }));
    expect(rewrittenTo(page)).toBeNull();
    expect(page.headers.get("x-middleware-next")).toBe("1");
    expect(passedOn(page, UNAVAILABLE_HEADER)).toBeNull();
    const api = await callProxy(request("a.meet.test", "/api/v1/bookings"));
    expect(api.headers.get("x-middleware-next")).toBe("1");
  });

  it("keeps the server-wide endpoints on a suspended organization's host", async () => {
    const res = await callProxy(request("b.meet.test", "/api/health"));
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("serves a suspended organization again once it is active (after the cache)", async () => {
    expect((await callProxy(request("b.meet.test", "/api/v1/bookings"))).status).toBe(403);
    await owner.db.update(organization).set({ status: "active" }).where(eq(organization.id, B));
    domainDirectory().forgetStatus(B);
    expect((await callProxy(request("b.meet.test", "/api/v1/bookings"))).headers.get("x-middleware-next")).toBe("1");
  });

  it("reads no status on a server with one organization", async () => {
    delete process.env.MULTI_TENANT;
    const statusOf = vi.spyOn(DomainDirectory.prototype, "statusOf");
    const res = await callProxy(request("localhost:3000", "/maya"));
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(rewrittenTo(res)).toBeNull();
    expect((await callProxy(request("localhost:3000", "/api/v1/bookings"))).headers.get("x-middleware-next")).toBe("1");
    expect(statusOf).not.toHaveBeenCalled();
  });
});

describe("signing in", () => {
  const createSession = async (org: string) => {
    const { auth } = testAuth(app.db);
    const ctx = await auth.$context;
    return runAsTenant(org, () => ctx.internalAdapter.createSession(`${org}_maya`));
  };

  it("refuses a session in a suspended organization, with a reason", async () => {
    await expect(createSession(B)).rejects.toMatchObject({ body: { code: "ORGANIZATION_SUSPENDED", message: "This organization is not available." } });
  });

  it("still signs people in to the active organization", async () => {
    expect((await createSession(A))?.userId).toBe(`${A}_maya`);
  });
});

describe("jobs", () => {
  const job = (org: string) => ({ id: `job-${org}`, data: { organizationId: org } });

  async function runs(queue: string, org: string): Promise<boolean> {
    const { dropWhenUnavailable } = await import("@/jobs/register");
    const serving = new ServingCache();
    let ran = false;
    const handler = asJobOrganization(
      dropWhenUnavailable<{ id: string; data: unknown }, void>(
        queue,
        async () => {
          ran = true;
        },
        () => serving.serves(app.db),
      ),
    );
    await handler([job(org)]);
    return ran;
  }

  it("drops the jobs that act in a suspended organization's name", async () => {
    for (const queue of [QUEUES.smsSend.name, QUEUES.workflowRun.name, QUEUES.webhookDeliver.name]) {
      expect(await runs(queue, B), queue).toBe(false);
      expect(await runs(queue, A), queue).toBe(true);
    }
  });

  it("keeps running email, booking changes, payments and platform events", async () => {
    for (const queue of [QUEUES.emailSend.name, QUEUES.bookingProcess.name, QUEUES.paymentRefund.name, QUEUES.paymentRefund.deadLetter, QUEUES.platformEvent.name]) {
      expect(await runs(queue, B), queue).toBe(true);
    }
  });

  it("never asks on a server with one organization", async () => {
    delete process.env.MULTI_TENANT;
    const serves = vi.fn(async () => false);
    const { dropWhenUnavailable } = await import("@/jobs/register");
    let ran = false;
    await dropWhenUnavailable(
      QUEUES.smsSend.name,
      async () => {
        ran = true;
      },
      serves,
    )([{ id: "j" }]);
    expect(ran).toBe(true);
    expect(serves).not.toHaveBeenCalled();
  });
});
