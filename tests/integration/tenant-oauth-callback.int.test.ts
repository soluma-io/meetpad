import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { credential, organization, organizationDomain, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { OAUTH_COOKIE, sealReturnState } from "@/lib/integrations/oauth-state";
import type { FetchLike } from "@/lib/integrations/types";
import { domainDirectory } from "@/lib/tenant/domains";
import { resetDatabase, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * The calendar providers' shared OAuth callback (ADR-0023, Stage 4). The providers know one
 * redirect URI, on APP_URL, while each organization signs in on its own host. The `state` names
 * the organization that sealed it; the callback opens it with that organization's key, sends the
 * browser on to the host the flow started on, and only there exchanges the code, as that
 * organization. The app connection is the app role under row-level security.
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
    ZOOM_CLIENT_ID: "zoom-client",
    ZOOM_CLIENT_SECRET: "zoom-secret",
  });
  return { ...actual, getEnv: () => env };
});
let db: Database;
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));

/**
 * The signed-in member, looked up like a session: through the app connection, so only in the
 * organization the work runs as (a route that forgot to run as the state's organization finds no one).
 */
const signedIn = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => {
    if (!signedIn.userId) return null;
    const [found] = await db.select().from(user).where(eq(user.id, signedIn.userId));
    return found ? { user: found, session: { id: `s-${found.id}`, token: "t" } } : null;
  },
  twoFactorSetupPending: async () => false,
  impersonationRefusal: async () => null,
}));

/** Zoom's token and profile endpoints; every token request is kept. */
const zoom = vi.hoisted(() => ({ tokenRequests: [] as URLSearchParams[] }));
vi.mock("@/lib/integrations/safe-fetch", async (orig) => {
  const fetch: FetchLike = async (raw, init = {}) => {
    const url = new URL(raw);
    if (url.href === "https://zoom.us/oauth/token") {
      zoom.tokenRequests.push(new URLSearchParams(String(init.body)));
      return Response.json({ access_token: "zoom-access", refresh_token: "zoom-refresh", expires_in: 3600 });
    }
    if (url.href === "https://api.zoom.us/v2/users/me") return Response.json({ email: "maya@zoom.example" });
    return Response.json({ error: "not found" }, { status: 404 });
  };
  return { ...(await orig<typeof import("@/lib/integrations/safe-fetch")>()), createProviderFetch: () => fetch };
});
// No job queue in this test: the deps email nobody.
vi.mock("@/features/calendars/server/runtime", async () => {
  const { createIntegrationDeps } = await import("@/features/calendars/server/deps");
  return {
    getIntegrationDeps: () => createIntegrationDeps({ db, env: getEnv(), cipher: cipherFromEnv(getEnv()), sendEmail: async () => undefined }),
  };
});

const { GET: connect } = await import("@/app/api/integrations/[provider]/connect/route");
const { GET: callback } = await import("@/app/api/integrations/[provider]/callback/route");
const { proxy } = await import("@/proxy");

const A = "org-a";
const B = "org-b";
const params = { params: Promise.resolve({ provider: "zoom" }) } as never;

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };

async function seed() {
  for (const org of [A, B]) {
    await owner.db.insert(organization).values({ id: org, name: org.toUpperCase(), slug: org });
    await owner.db.insert(user).values({ id: `${org}_maya`, organizationId: org, name: "Maya", email: "maya@example.com", username: "maya", emailVerified: true });
  }
  await owner.db.insert(organizationDomain).values([
    { host: "a.meet.test", organizationId: A, isPrimary: true },
    { host: "b.meet.test", organizationId: B, isPrimary: true },
  ]);
}

const request = (host: string, path: string, cookie?: string) =>
  new Request(`https://${host}${path}`, { headers: { host, ...(cookie ? { cookie } : {}) } });

/** Starts a flow on `host` as `org`'s member: the state the provider is given and the browser's cookie. */
async function start(org: string, host: string) {
  signedIn.userId = `${org}_maya`;
  // The proxy names the organization from the host; runAsTenant stands in for its header.
  const res = await runAsTenant(org, () => connect(request(host, "/api/integrations/zoom/connect"), params as never));
  const location = new URL(res.headers.get("location")!);
  expect(location.origin).toBe("https://zoom.us");
  const setCookie = res.headers.get("set-cookie")!;
  expect(setCookie.startsWith(`${OAUTH_COOKIE}=`)).toBe(true);
  return { state: location.searchParams.get("state")!, redirectUri: location.searchParams.get("redirect_uri"), cookie: setCookie.split(";")[0] };
}

const callbackPath = (state: string, code = "the-code") => `/api/integrations/zoom/callback?${new URLSearchParams({ code, state })}`;
const credentials = () => owner.db.select({ organizationId: credential.organizationId, userId: credential.userId, label: credential.label }).from(credential);
const body = (state: string) => state.slice(state.indexOf(".") + 1);

beforeAll(async () => {
  owner = testDatabase();
  await createAppRole(owner.db);
  app = createTenantDatabase(appRoleUrl(owner.url), 2);
  // The process's host directory reads organization_domain as the server's does.
  vi.stubEnv("DATABASE_URL", appRoleUrl(owner.url));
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
  db = app.db;
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  await seed();
  domainDirectory().clear();
  signedIn.userId = null;
  zoom.tokenRequests.length = 0;
});

describe("on a server with several organizations", () => {
  it("asks the provider to return to APP_URL, with a state that names the organization", async () => {
    const { state, redirectUri } = await start(B, "b.meet.test");
    expect(redirectUri).toBe("https://meet.test/api/integrations/zoom/callback");
    expect(state.startsWith(`${B}.`)).toBe(true);
  });

  it("lets the callback through the proxy on APP_URL's host, which is no organization's", async () => {
    const at = (host: string, path: string) => proxy(new NextRequest(`https://${host}${path}`, { headers: { host } }));
    expect((await at("meet.test", "/api/integrations/zoom/callback?code=c&state=s")).status).not.toBe(404);
    expect((await at("meet.test", "/api/integrations/zoom/connect")).status).toBe(404);
    for (const path of ["/calendars", "/availability/calendars"]) expect((await at("meet.test", path)).status, path).toBe(404);
    // On an organization's host it still carries that organization.
    const onB = await at("b.meet.test", "/api/integrations/zoom/callback?code=c&state=s");
    expect(onB.headers.get("x-middleware-request-x-meetpad-organization")).toBe(B);
  });

  it("sends a callback on APP_URL's host on to the organization's host, query intact", async () => {
    const { state } = await start(B, "b.meet.test");
    const path = callbackPath(state);
    signedIn.userId = null; // APP_URL's host has no session
    const res = await callback(request("meet.test", path), params);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`https://b.meet.test${path}`);
    expect(zoom.tokenRequests).toHaveLength(0);
  });

  it("exchanges the code on the organization's host, as that organization", async () => {
    const { state, cookie } = await start(B, "b.meet.test");
    const res = await callback(request("b.meet.test", callbackPath(state), cookie), params);
    expect(res.headers.get("location")).toBe("https://b.meet.test/availability/calendars?connected=zoom");
    expect(zoom.tokenRequests).toHaveLength(1);
    expect(zoom.tokenRequests[0].get("redirect_uri")).toBe("https://meet.test/api/integrations/zoom/callback");
    expect(await credentials()).toEqual([{ organizationId: B, userId: `${B}_maya`, label: "maya@zoom.example" }]);
  });

  it("comes back to the welcome steps when started from there, and to no address a client names", async () => {
    const from = async (value: string) => {
      signedIn.userId = `${B}_maya`;
      const res = await runAsTenant(B, () => connect(request("b.meet.test", `/api/integrations/zoom/connect?from=${encodeURIComponent(value)}`), params as never));
      const state = new URL(res.headers.get("location")!).searchParams.get("state")!;
      const denied = await callback(request("b.meet.test", `/api/integrations/zoom/callback?${new URLSearchParams({ error: "access_denied", state })}`), params);
      const done = await callback(request("b.meet.test", callbackPath(state), res.headers.get("set-cookie")!.split(";")[0]), params);
      return [denied, done].map((r) => r.headers.get("location"));
    };
    expect(await from("welcome")).toEqual(["https://b.meet.test/settings/welcome?step=calendar&error=denied", "https://b.meet.test/settings/welcome?step=calendar&connected=zoom"]);
    expect(await from("https://evil.example")).toEqual(["https://b.meet.test/availability/calendars?error=denied", "https://b.meet.test/availability/calendars?connected=zoom"]);
  });

  it("refuses a state whose organization was changed, and never sends the browser to that organization", async () => {
    const { state, cookie } = await start(B, "b.meet.test");
    const forged = `${A}.${body(state)}`;
    for (const host of ["meet.test", "b.meet.test", "a.meet.test"]) {
      const res = await callback(request(host, callbackPath(forged), cookie), params);
      expect(res.headers.get("location")).toBe(`https://${host}/availability/calendars?error=state`);
    }
    // Not an organization id at all.
    const res = await callback(request("meet.test", callbackPath(`B.${body(state)}`)), params);
    expect(res.headers.get("location")).toBe("https://meet.test/availability/calendars?error=state");
    expect(zoom.tokenRequests).toHaveLength(0);
    expect(await credentials()).toEqual([]);
  });

  it("only sends the browser to a host of the organization that sealed the state", async () => {
    const seal = (origin: string) =>
      sealReturnState(cipherFromEnv(getEnv()), B, { nonce: "n".repeat(32), origin, provider: "zoom", exp: Date.now() + 60_000 });
    for (const origin of ["https://a.meet.test", "https://evil.test", "https://b.meet.test.evil.test", "http://b.meet.test", "https://b.meet.test/x"]) {
      const res = await callback(request("meet.test", callbackPath(seal(origin))), params);
      expect(res.headers.get("location"), origin).toBe("https://meet.test/availability/calendars?error=state");
    }
    // An expired state, and one for another provider.
    const expired = sealReturnState(cipherFromEnv(getEnv()), B, { nonce: "n".repeat(32), origin: "https://b.meet.test", provider: "zoom", exp: Date.now() - 1 });
    expect((await callback(request("meet.test", callbackPath(expired)), params)).headers.get("location")).toBe("https://meet.test/availability/calendars?error=state");
    const google = { params: Promise.resolve({ provider: "google" }) } as never;
    const { state } = await start(B, "b.meet.test");
    expect((await callback(request("meet.test", `/api/integrations/google/callback?${new URLSearchParams({ code: "c", state })}`), google)).headers.get("location")).toBe(
      "https://meet.test/availability/calendars?error=state",
    );
  });

  it("doesn't complete a flow started in B for a session of A", async () => {
    const { state, cookie } = await start(B, "b.meet.test");
    signedIn.userId = `${A}_maya`;
    const res = await callback(request("b.meet.test", callbackPath(state), cookie), params);
    expect(res.headers.get("location")).toBe("https://b.meet.test/availability/calendars?error=state");
    // A's own cookie with B's state, on B's host, as B's member: A's key sealed it.
    const fromA = await start(A, "a.meet.test");
    signedIn.userId = `${B}_maya`;
    const mixed = await callback(request("b.meet.test", callbackPath(state), fromA.cookie), params);
    expect(mixed.headers.get("location")).toBe("https://b.meet.test/availability/calendars?error=state");
    // A's state on B's host goes to A, where B's cookie and session are not.
    const bounced = await callback(request("b.meet.test", callbackPath(fromA.state), cookie), params);
    expect(bounced.headers.get("location")).toBe(`https://a.meet.test${callbackPath(fromA.state)}`);
    expect(zoom.tokenRequests).toHaveLength(0);
    expect(await credentials()).toEqual([]);
  });

  it("sends a declined consent back to the organization's calendars page", async () => {
    const { state, cookie } = await start(B, "b.meet.test");
    const path = `/api/integrations/zoom/callback?${new URLSearchParams({ error: "access_denied", state })}`;
    const first = await callback(request("meet.test", path), params);
    expect(first.headers.get("location")).toBe(`https://b.meet.test${path}`);
    const second = await callback(request("b.meet.test", path, cookie), params);
    expect(second.headers.get("location")).toBe("https://b.meet.test/availability/calendars?error=denied");
  });

  it("sends the connect route's own redirects to the organization's host", async () => {
    signedIn.userId = null;
    const res = await runAsTenant(B, () => connect(request("b.meet.test", "/api/integrations/zoom/connect"), params));
    expect(res.headers.get("location")).toBe("https://b.meet.test/login?next=%2Favailability%2Fcalendars");
  });
});

describe("on a server with one organization", () => {
  beforeEach(async () => {
    vi.stubEnv("MULTI_TENANT", "false");
    // As on such a server: no row-level security in the way of `default`'s rows.
    db = owner.db;
    await owner.db.insert(user).values({ id: "default_maya", name: "Maya", email: "maya@example.com", username: "maya", emailVerified: true });
  });

  it("connects on APP_URL as before, the state naming `default`", async () => {
    const { state, cookie, redirectUri } = await start("default", "meet.test");
    expect(redirectUri).toBe("https://meet.test/api/integrations/zoom/callback");
    expect(state.startsWith("default.")).toBe(true);
    const res = await callback(request("meet.test", callbackPath(state), cookie), params);
    expect(res.headers.get("location")).toBe("https://meet.test/availability/calendars?connected=zoom");
    expect(await credentials()).toEqual([{ organizationId: "default", userId: "default_maya", label: "maya@zoom.example" }]);
  });

  it("never sends the browser elsewhere, and refuses a changed organization", async () => {
    const { state, cookie } = await start("default", "meet.test");
    const forged = await callback(request("meet.test", callbackPath(`${B}.${body(state)}`), cookie), params);
    expect(forged.headers.get("location")).toBe("https://meet.test/availability/calendars?error=state");
    const elsewhere = await callback(request("b.meet.test", callbackPath(`${B}.${body(state)}`), cookie), params);
    expect(elsewhere.headers.get("location")).toBe("https://meet.test/availability/calendars?error=state");
    expect(await credentials()).toEqual([]);
  });
});
