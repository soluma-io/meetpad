import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FRONT_DOOR_HEADER, frontDoorTarget } from "./front-door";

const SELF_SERVE = { url: "https://app.meetpad.test", host: "app.meetpad.test", offer: null, baseDomain: "meetpad.test", trialDays: 7, retentionDays: 30 };
const env = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("@/lib/env", () => ({ getEnv: () => env.current }));
const hosts = vi.hoisted(() => new Map<string, string>());
vi.mock("./domains", async (orig) => ({
  ...(await orig<typeof import("./domains")>()),
  domainDirectory: () => ({
    organizationFor: async (host: string) => hosts.get(host) ?? null,
    hostEntry: async (host: string) => (hosts.has(host) ? { organizationId: hosts.get(host), custom: false } : null),
    hostsFor: async () => ({ primary: null, signIn: null, hosts: [] }),
    isServing: async () => true,
  }),
}));

beforeEach(() => {
  vi.stubEnv("MULTI_TENANT", "true");
  vi.stubEnv("SELF_SERVE_URL", SELF_SERVE.url);
  env.current = { selfServe: SELF_SERVE };
  hosts.clear();
  hosts.set("acme.meetpad.test", "acme");
});
afterEach(() => vi.unstubAllEnvs());

async function ask(host: string, path: string, init: { method?: string; headers?: Record<string, string> } = {}) {
  const { proxy } = await import("@/proxy");
  return proxy(new NextRequest(`https://${host}${path}`, { method: init.method ?? "GET", headers: { host, ...init.headers } }));
}
const servedFrom = (res: Response) => {
  const url = res.headers.get("x-middleware-rewrite");
  return url ? new URL(url).pathname : null;
};
const marked = (res: Response) => res.headers.get(`x-middleware-request-${FRONT_DOOR_HEADER}`);

describe("the front door's host", () => {
  it.each([
    ["/signup?plan=organization&billing=yearly", "/front_door/signup"],
    ["/signup/organization", "/front_door/organization"],
    ["/login", "/front_door/login"],
    ["/api/auth/callback/google?code=1&state=2", "/api/signup/callback/google"],
  ])("serves %s", async (path, target) => {
    const res = await ask("app.meetpad.test", path);
    expect(servedFrom(res)).toBe(target);
    expect(marked(res)).toBe("1");
    // The query travels on.
    expect(new URL(res.headers.get("x-middleware-rewrite")!).search).toBe(path.includes("?") ? path.slice(path.indexOf("?")) : "");
  });

  it("starts at the sign-in", async () => {
    const res = await ask("app.meetpad.test", "/");
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://app.meetpad.test/login");
  });

  it.each(["/home", "/maya", "/settings/billing", "/front_door/signup", "/api/v1/bookings", "/api/auth/sign-in/email", "/api/auth/callback/oidc", "/api/platform/v1/organizations", "/api/signup/callback/google"])(
    "has nothing at %s",
    async (path) => {
      expect((await ask("app.meetpad.test", path)).status).toBe(404);
    },
  );

  it("lets its forms lead to a new organization's host, and no other page's", async () => {
    expect((await ask("app.meetpad.test", "/signup")).headers.get("content-security-policy")).toContain(" https://*.meetpad.test;");
    expect((await ask("acme.meetpad.test", "/signup")).headers.get("content-security-policy")).not.toContain("*.meetpad.test");
  });

  it("refuses a Server Action without an origin, as everywhere", async () => {
    expect((await ask("app.meetpad.test", "/signup", { method: "POST", headers: { "next-action": "abc" } })).status).toBe(403);
  });

  it("wins over an organization that has the same host", async () => {
    hosts.set("app.meetpad.test", "acme");
    const res = await ask("app.meetpad.test", "/signup");
    expect(servedFrom(res)).toBe("/front_door/signup");
    expect(res.headers.get("x-middleware-request-x-meetpad-organization")).toBeNull();
  });
});

describe("every other host", () => {
  it("never passes on a client's copy of the mark", async () => {
    const res = await ask("acme.meetpad.test", "/front_door/signup", { headers: { [FRONT_DOOR_HEADER]: "1" } });
    expect(marked(res)).toBeNull();
    const api = await ask("acme.meetpad.test", "/api/signup/google", { headers: { [FRONT_DOOR_HEADER]: "1" } });
    expect(marked(api)).toBeNull();
  });

  // After a form's redirect Next.js asks itself for the next page, on localhost: the host is lost.
  // Where localhost is an organization's host too, its page would answer for the other one's.
  it("has no page for a request the server makes to itself for another host", async () => {
    hosts.set("localhost", "default");
    for (const forwarded of ["app.meetpad.test", "acme.meetpad.test:3000"]) {
      expect((await ask("localhost:3000", "/signup", { headers: { "x-forwarded-host": forwarded } })).status).toBe(404);
    }
    expect((await ask("localhost:3000", "/signup", { headers: { "x-forwarded-host": "localhost:3000" } })).status).toBe(200);
    expect((await ask("localhost:3000", "/signup")).status).toBe(200);
    // The header never chooses an organization, and a real host is not refused for it.
    expect((await ask("acme.meetpad.test", "/signup", { headers: { "x-forwarded-host": "other.meetpad.test" } })).status).toBe(200);
  });

  it("keeps its own sign-in and sign-up", async () => {
    expect(servedFrom(await ask("acme.meetpad.test", "/login"))).toBeNull();
  });

  it("has no front door when self-serve is off", async () => {
    vi.stubEnv("SELF_SERVE_URL", "");
    expect((await ask("app.meetpad.test", "/signup")).status).toBe(404);
  });

  it("has no front door on a server with one organization", async () => {
    vi.stubEnv("MULTI_TENANT", "false");
    expect(servedFrom(await ask("app.meetpad.test", "/signup"))).toBeNull();
  });
});

describe("frontDoorTarget", () => {
  it("serves the built-in icons", () => {
    expect(frontDoorTarget("/favicon.ico")).toBe("/favicon.ico");
    expect(frontDoorTarget("/api/branding/favicon")).toBe("/api/branding/favicon");
  });

  it("has no page for a name every object has", () => {
    expect(frontDoorTarget("constructor")).toBeNull();
  });
});
