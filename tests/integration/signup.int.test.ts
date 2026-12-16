import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { account, funnelEvent, hostedAccount, organization, organizationDomain, session, signup, user } from "@/db/schema";
import { runAsTenant } from "@/db/tenant";
import { clearHostedCache } from "@/features/hosted/server/account";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { renderEmail } from "@/lib/email/templates";
import type { Locale, Namespace } from "@/lib/i18n/config";
import { translator } from "@/lib/i18n/translator";
import { getProducer } from "@/lib/jobs/boss";
import { type EmailJobPayload, type EmailRequest, openEmail, QUEUES } from "@/lib/jobs/queues";
import { FRONT_DOOR_HEADER } from "@/lib/tenant/front-door";
import { clearAuditLog, resetDatabase, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * Signing an organization up (ADR-0024), from the first form to a signed-in administrator on the new
 * organization's host: the server actions and route handlers are called as Next.js calls them, on a
 * server with MULTI_TENANT=true whose app connects as the app role under row-level security.
 */

const FRONT = "https://app.meetpad.test";
const BASE = "meetpad.test";
const MAYA = "maya@acme.example";

const env = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("@/lib/env", () => ({ getEnv: () => env.current }));

/** One browser: its request headers and its cookies. */
const browser = vi.hoisted(() => ({ headers: new Headers(), jar: new Map<string, string>() }));
class Redirect extends Error {
  constructor(readonly href: string) {
    super(`redirect ${href}`);
  }
}
vi.mock("next/headers", () => ({
  headers: async () => browser.headers,
  cookies: async () => ({
    get: (name: string) => (browser.jar.has(name) ? { name, value: browser.jar.get(name) } : undefined),
    set: (name: string, value: string, options?: { maxAge?: number }) => void (options?.maxAge === 0 ? browser.jar.delete(name) : browser.jar.set(name, value)),
    toString: () => "",
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (href: string) => {
    throw new Redirect(href);
  },
}));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: () => {} }));
const locale = vi.hoisted(() => ({ current: "en" }));
vi.mock("@/lib/i18n/request", () => ({ requestLocale: async () => locale.current }));
vi.mock("next-intl/server", () => ({
  getTranslations: async (path: string) => {
    const [namespace, ...rest] = path.split(".");
    const t = translator(locale.current as Locale, namespace as Namespace) as unknown as (key: string, values?: object) => string;
    return (key: string, values?: object) => t([...rest, key].join("."), values);
  },
}));

const actions = await import("@/features/signup/server/actions");
const service = await import("@/features/signup/server/service");
const { platformDeps } = await import("@/features/platform/server/runtime");
const start = await import("@/app/api/signup/[provider]/route");
const callback = await import("@/app/api/signup/callback/[provider]/route");
const { getAuth } = await import("@/lib/auth/server");
const { signupCipher } = await import("@/features/signup/server/mail");

let owner: ReturnType<typeof testDatabase>;

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
/** Where an action redirects to, or the state it answers with. */
async function run<T>(action: () => Promise<T>): Promise<{ to?: string; state?: T }> {
  try {
    return { state: await action() };
  } catch (error) {
    if (error instanceof Redirect) return { to: error.href };
    throw error;
  }
}
let visitor = 0;
/** A new browser from a client address of its own, at the front door. */
function newBrowser() {
  visitor += 1;
  browser.headers = new Headers({ [FRONT_DOOR_HEADER]: "1", "x-forwarded-for": `198.51.${Math.floor(visitor / 200)}.${(visitor % 200) + 1}, 10.0.0.2` });
  browser.jar = new Map();
}

async function mail(): Promise<EmailRequest[]> {
  const { rows } = await owner.db.execute(sql`SELECT data FROM pgboss.job WHERE name = ${QUEUES.signupEmail.name} ORDER BY created_on`);
  return (rows as { data: EmailJobPayload }[]).map(({ data }) => openEmail(signupCipher(cipherFromEnv(env.current as never)), data));
}
async function lastCode(): Promise<string> {
  const last = (await mail()).at(-1);
  if (last?.template !== "signup-code") throw new Error(`the last mail is ${last?.template}`);
  return last.props.code;
}
const other = (code: string) => (code === "000000" ? "000001" : "000000");

const begin = (email = MAYA, extra: Record<string, string> = {}) => run(() => actions.startAction({}, form({ email, ...extra })));
const enterCode = (code: string) => run(() => actions.codeAction({}, form({ code })));
const create = (slug = "acme", organization = "Acme", name = "Maya Chen") => run(() => actions.createAction({}, form({ name, organization, slug })));
async function proven(email = MAYA, extra?: Record<string, string>) {
  await begin(email, extra);
  expect(await enterCode(await lastCode())).toEqual({ to: "/signup/organization" });
}

/** Opens a link on an organization's own host, as a browser following it. */
async function openAt(organizationId: string, url: string, cookie = "") {
  return runAsTenant(organizationId, async () => (await getAuth()).handler(new Request(url, { headers: { cookie } })));
}
const sessionCookie = (res: Response) => res.headers.getSetCookie().find((c) => /session_token=[^;]+/.test(c));

beforeAll(async () => {
  owner = testDatabase();
  await createAppRole(owner.db);
  await getProducer(owner.url);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await owner.db.delete(signup);
  await resetDatabase(owner.db);
  await clearAuditLog(owner.db);
  await removeOtherOrganizations(owner.db);
  const held = globalThis as {
    __meetpadDomains?: { pool: { end: () => Promise<void> } };
    __meetpadDb?: { pool: { end: () => Promise<void> } };
    __meetpadOwnerDb?: { pool: { end: () => Promise<void> } };
    __meetpadBoss?: Promise<{ stop: (o: object) => Promise<void> }>;
  };
  await (await held.__meetpadBoss)?.stop({ graceful: false, close: true });
  await Promise.all([held.__meetpadDomains?.pool.end(), held.__meetpadDb?.pool.end(), held.__meetpadOwnerDb?.pool.end()]);
  held.__meetpadBoss = held.__meetpadDomains = held.__meetpadDb = held.__meetpadOwnerDb = undefined;
  await owner.close();
});
beforeEach(async () => {
  vi.unstubAllGlobals();
  vi.stubEnv("MULTI_TENANT", "true");
  vi.stubEnv("SELF_SERVE_URL", FRONT);
  vi.stubEnv("DATABASE_URL", appRoleUrl(owner.url));
  env.current = {
    APP_URL: "https://meet.example.com",
    DATABASE_URL: appRoleUrl(owner.url),
    DATABASE_OWNER_URL: owner.url,
    DATABASE_POOL_MAX: 4,
    AUTH_SECRET: "test-secret-test-secret-test-secret-00",
    ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    TRUSTED_PROXIES: ["127.0.0.1/32", "10.0.0.0/8"],
    oauth: { google: { clientId: "g-client", clientSecret: "g-secret" }, microsoft: { clientId: "m-client", clientSecret: "m-secret", tenantId: "common" }, zoom: null },
    SIGNUP_MODE: "invite_only",
    OIDC_ONLY: false,
    oidc: null,
    platform: { domains: {}, defaultOffer: null, defaultBaseDomain: BASE, senders: {} },
    selfServe: { url: FRONT, host: "app.meetpad.test", offer: null, baseDomain: BASE, trialDays: 7, retentionDays: 30 },
    billing: { currency: "USD", monthlyPrice: 1000, yearlyPrice: 800, minSeats: 3, stripe: null },
  };
  locale.current = "en";
  clearHostedCache();
  await owner.db.delete(signup);
  await resetDatabase(owner.db);
  await clearAuditLog(owner.db);
  await removeOtherOrganizations(owner.db);
  await owner.db.execute(sql`DELETE FROM pgboss.job WHERE name IN (${QUEUES.signupEmail.name}, ${QUEUES.emailSend.name})`);
  newBrowser();
});

describe("from the first form to a signed-in administrator", () => {
  it("proves the address with a code, makes the organization and opens it signed in", async () => {
    locale.current = "de";
    expect(await begin(" Maya@Acme.example ", { plan: "organization", billing: "yearly", tz: "Europe/Berlin" })).toEqual({ to: "/signup" });
    const [sent] = await mail();
    expect(sent).toMatchObject({ to: MAYA, template: "signup-code", props: { locale: "de" } });
    const { to: _to, ...content } = sent;
    expect((await renderEmail(content)).subject).toBe(`${await lastCode()} ist Ihr Code für MeetPad`);
    expect(await enterCode(await lastCode())).toEqual({ to: "/signup/organization" });

    const { to } = await create();
    expect(to).toMatch(/^https:\/\/acme\.meetpad\.test\/api\/auth\/magic-link\/verify\?token=/);
    const res = await openAt("acme", to ?? "");
    expect(res.headers.get("location")).toBe("https://acme.meetpad.test/settings/welcome");
    expect(sessionCookie(res)).toBeDefined();
    const [maya] = await owner.db.select().from(user);
    expect(maya).toMatchObject({ organizationId: "acme", email: MAYA, role: "admin", locale: "de", timeZone: "Europe/Berlin" });
    expect(await owner.db.select().from(session)).toMatchObject([{ organizationId: "acme", userId: maya.id }]);
    expect(await owner.db.select().from(hostedAccount)).toMatchObject([{ plan: "organization", interval: "yearly" }]);
    const steps = await owner.db.select({ step: funnelEvent.step }).from(funnelEvent);
    expect(steps.map((s) => s.step).toSorted()).toEqual(["email_verified", "organization_created", "signup_started", "trial_started"]);

    // The link works once.
    const again = await openAt("acme", to ?? "");
    expect(sessionCookie(again)).toBeUndefined();
    expect(again.headers.get("location")).toContain("/login?error=INVALID_TOKEN");
    // It was handed over, never emailed: the only mail of the organization is its welcome.
    const { rows } = await owner.db.execute(sql`SELECT data->>'template' AS template FROM pgboss.job WHERE name = ${QUEUES.emailSend.name}`);
    expect(rows).toEqual([{ template: "hosted-lifecycle" }]);
  });

  it("makes the address from the name when the form was sent without one", async () => {
    await proven();
    const { to } = await create("", "Müller & Söhne");
    expect(new URL(to ?? "").host).toBe("mueller-and-soehne.meetpad.test");
  });
});

describe("the code", () => {
  it("counts tries: after five wrong ones the right code is refused, and a new code works", async () => {
    await begin();
    const code = await lastCode();
    for (let i = 0; i < 5; i += 1) expect((await enterCode(other(code))).state?.fieldErrors?.code).toContain("isn’t right");
    expect((await enterCode(code)).state?.fieldErrors?.code).toContain("no longer works");
    expect((await run(() => actions.resendAction())).state?.notice).toContain("new code");
    expect(await enterCode(await lastCode())).toEqual({ to: "/signup/organization" });
  });

  it("counts tries sent at the same moment one by one", async () => {
    await begin();
    const [row] = await owner.db.select().from(signup);
    const code = await lastCode();
    const results = await Promise.all(Array.from({ length: 8 }, () => service.verifySignupCode(owner.db, row.id, other(code))));
    expect(results.filter((r) => r === "wrong")).toHaveLength(5);
    expect(results.filter((r) => r === "expired")).toHaveLength(3);
  });

  it("ends after ten minutes, and the last one ends when a new one is sent", async () => {
    const now = Date.now();
    const { row, code } = await service.startSignup(owner.db, { email: MAYA, plan: "organization", interval: "monthly", locale: "en" }, now);
    expect(await service.verifySignupCode(owner.db, row.id, code ?? "", now + 10 * 60_000)).toBe("expired");
    const renewed = await service.renewSignupCode(owner.db, row.id, now);
    if (renewed?.code !== code) expect(await service.verifySignupCode(owner.db, row.id, code ?? "", now)).toBe("wrong");
    expect(await service.verifySignupCode(owner.db, row.id, renewed?.code ?? "", now)).toBe("verified");
    // The form sent twice is no error, and a proven address needs no more codes.
    expect(await service.verifySignupCode(owner.db, row.id, renewed?.code ?? "", now)).toBe("verified");
    expect(await service.renewSignupCode(owner.db, row.id, now)).toBeNull();
  });

  it("works only in the browser that asked for it", async () => {
    await begin();
    const code = await lastCode();
    newBrowser();
    expect(await enterCode(code)).toEqual({ to: "/signup" });
    await begin("eve@evil.example");
    newBrowserCookieCheck();
    expect((await enterCode(code)).state?.fieldErrors?.code).toBeDefined();
    expect(await owner.db.$count(signup, sql`${signup.verifiedAt} IS NOT NULL`)).toBe(0);
  });

  it("is limited by address, whoever asks, and by client, whatever the address", async () => {
    for (let i = 0; i < 5; i += 1) {
      newBrowser();
      expect(await begin()).toEqual({ to: "/signup" });
    }
    newBrowser();
    expect((await begin()).state?.error).toContain("Too many");
    newBrowser();
    for (let i = 0; i < 20; i += 1) expect(await begin(`p${i}@acme.example`)).toEqual({ to: "/signup" });
    expect((await begin("p20@acme.example")).state?.error).toContain("Too many");
    expect(await mail()).toHaveLength(25);
  });

  it.each(["", "maya", "maya@", "a b@c.de"])("refuses %j as an address, before anything is sent", async (email) => {
    expect((await begin(email)).state?.fieldErrors?.email).toBeDefined();
    expect(await owner.db.$count(signup)).toBe(0);
  });
});

/** The second browser holds a cookie of its own (over https with the prefix a sibling host can't set). */
function newBrowserCookieCheck() {
  expect([...browser.jar.keys()]).toEqual(["__Host-meetpad_signup"]);
}

describe("creating the organization", () => {
  it("needs a proven address", async () => {
    expect(await create()).toEqual({ to: "/signup" });
    await begin();
    expect(await create()).toEqual({ to: "/signup" });
    const [row] = await owner.db.select().from(signup);
    const input = { personName: "Maya", organizationName: "Acme", slug: "acme" };
    const selfServe = env.current.selfServe as never;
    await expect(service.createOrganization(owner.db, row.id, input, { platform: platformDeps(), selfServe })).rejects.toMatchObject({ code: "unproven" });
    expect(await owner.db.$count(organization)).toBe(1);
  });

  it("makes one organization when the form is sent twice at once, also with another address", async () => {
    await proven();
    const results = await Promise.all([create("acme"), create("acme"), create("acme-two")]);
    const hosts = new Set(results.map(({ to }) => new URL(to ?? "").host));
    expect(hosts.size).toBe(1);
    expect(await owner.db.$count(organization)).toBe(2);
    expect(await owner.db.$count(hostedAccount)).toBe(1);
  });

  it("goes on to the organization when the answer was lost after it was made", async () => {
    await proven();
    const [row] = await owner.db.select().from(signup);
    // The process died right after the commit: the browser has no link yet.
    await service.createOrganization(owner.db, row.id, { personName: "Maya", organizationName: "Acme", slug: "acme" }, { platform: platformDeps(), selfServe: env.current.selfServe as never });
    const { to } = await create("something-else", "Something else");
    expect(new URL(to ?? "").host).toBe("acme.meetpad.test");
    expect(await owner.db.$count(organization)).toBe(2);
  });

  it("names the address when it is taken or reserved, and keeps what was typed", async () => {
    await proven();
    await create();
    newBrowser();
    await proven("bo@beta.example");
    expect(await actions.checkSlugAction("acme")).toBe("taken");
    expect(await actions.checkSlugAction("beta")).toBe("free");
    expect(await actions.checkSlugAction("app")).toBe("reserved");
    const taken = await create("acme", "Beta", "Bo");
    expect(taken.state).toMatchObject({ fieldErrors: { slug: expect.stringContaining("taken") }, values: { name: "Bo", organization: "Beta", slug: "acme" } });
    expect((await create("login")).state?.fieldErrors?.slug).toContain("can’t be used");
    expect(await owner.db.$count(organization)).toBe(2);
  });

  it("gives a name to the first of two people who want it at the same moment", async () => {
    const make = async (email: string) => {
      const { row } = await service.startSignup(owner.db, { email, plan: "organization", interval: "monthly", locale: "en", provider: { id: "google", accountId: email, emailVerified: true } });
      return () => service.createOrganization(owner.db, row.id, { personName: "P", organizationName: "Acme", slug: "acme" }, { platform: platformDeps(), selfServe: env.current.selfServe as never });
    };
    const both = await Promise.allSettled([await make("a@a.example"), await make("b@b.example")].map((go) => go()));
    expect(both.map((r) => r.status).toSorted()).toEqual(["fulfilled", "rejected"]);
    expect(both.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "taken" } });
  });

  it("lets one address start three organizations, not four, also all at once", async () => {
    const make = async (slug: string) => {
      const { row } = await service.startSignup(owner.db, { email: MAYA, plan: "organization", interval: "monthly", locale: "en", provider: { id: "google", accountId: "g", emailVerified: true } });
      return service.createOrganization(owner.db, row.id, { personName: "Maya", organizationName: slug, slug }, { platform: platformDeps(), selfServe: env.current.selfServe as never });
    };
    const results = await Promise.allSettled(["one", "two", "three", "four", "five"].map(make));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    for (const r of results) if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "too_many" });
    expect(await owner.db.$count(hostedAccount)).toBe(3);
  });

  it("tells nobody without a proven address which addresses are taken", async () => {
    await proven();
    await create();
    newBrowser();
    expect(await actions.checkSlugAction("acme")).toBe("unknown");
    await begin("eve@evil.example");
    expect(await actions.checkSlugAction("acme")).toBe("unknown");
  });
});

describe("anywhere but the front door", () => {
  it("no form does anything", async () => {
    await proven();
    browser.headers.delete(FRONT_DOOR_HEADER);
    const sent = (await mail()).length;
    for (const { state } of [await begin("x@y.example"), await create(), await enterCode("123456"), await run(() => actions.resendAction()), await run(() => actions.findAction({}, form({ email: MAYA }))), await run(() => actions.goAction({}, form({ address: "acme" })))]) {
      expect(state).toEqual({ error: "Something went wrong. Please try again." });
    }
    expect(await actions.checkSlugAction("acme")).toBe("unknown");
    await actions.restartAction();
    expect(await mail()).toHaveLength(sent);
    expect(await owner.db.$count(signup)).toBe(1);
    expect(await owner.db.$count(organization)).toBe(1);
    const params = { params: Promise.resolve({ provider: "google" }) };
    expect((await start.GET(new Request(`${FRONT}/api/signup/google`), params)).status).toBe(404);
    expect((await callback.GET(new Request(`${FRONT}/api/signup/callback/google?state=x`), params)).status).toBe(404);
  });
});

describe("Google and Microsoft", () => {
  const jwt = (claims: object) => ["{}", JSON.stringify(claims), "x"].map((part) => Buffer.from(part).toString("base64url")).join(".");
  const answer = (claims: object) =>
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      expect(String(input instanceof Request ? input.url : input)).toMatch(/^https:\/\/(oauth2\.googleapis\.com\/token|login\.microsoftonline\.com\/common\/oauth2\/v2\.0\/token)$/);
      return Response.json({ access_token: "a", token_type: "Bearer", expires_in: 3600, id_token: jwt(claims) });
    });
  const GOOGLE = { sub: "g-1", email: MAYA, email_verified: true, name: "Maya Chen" };
  type Id = "google" | "microsoft";

  async function toProvider(id: Id = "google", query = "billing=yearly&tz=Europe/Berlin"): Promise<URL> {
    const res = await start.GET(new Request(`${FRONT}/api/signup/${id}?${query}`, { headers: browser.headers }), { params: Promise.resolve({ provider: id }) });
    for (const cookie of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie) ?? [];
      browser.jar.set(name, decodeURIComponent(value));
    }
    return new URL(res.headers.get("location") ?? "");
  }
  const comeBack = async (query: Record<string, string>, id: Id = "google") => {
    const request = new Request(`${FRONT}/api/auth/callback/${id}?${new URLSearchParams(query)}`, { headers: browser.headers });
    return (await callback.GET(request, { params: Promise.resolve({ provider: id }) })).headers.get("location");
  };

  it("vouches for the address: no code, and the account signs in with it at the organization afterwards", async () => {
    const url = await toProvider();
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("redirect_uri")).toBe(`${FRONT}/api/auth/callback/google`);
    answer(GOOGLE);
    const state = url.searchParams.get("state") ?? "";
    expect(await comeBack({ state, code: "c" })).toBe(`${FRONT}/signup/organization`);
    expect(await mail()).toEqual([]);
    expect(await create("acme", "Acme", "Maya")).toMatchObject({ to: expect.stringContaining("https://acme.meetpad.test/") });
    expect(await owner.db.select().from(account)).toMatchObject([{ organizationId: "acme", providerId: "google", accountId: "g-1" }]);
    expect(await owner.db.select().from(hostedAccount)).toMatchObject([{ interval: "yearly" }]);

    // Later, at the organization's own sign-in page: Google sends them back to the front door ...
    const signIn = await runAsTenant("acme", async () =>
      (await getAuth()).handler(
        new Request("https://acme.meetpad.test/api/auth/sign-in/social", {
          method: "POST",
          headers: { "content-type": "application/json", origin: "https://acme.meetpad.test", "x-forwarded-for": "203.0.113.10, 10.0.0.2" },
          body: JSON.stringify({ provider: "google", callbackURL: "/home", errorCallbackURL: "/login" }),
        }),
      ),
    );
    const atGoogle = new URL(((await signIn.json()) as { url: string }).url);
    expect(atGoogle.searchParams.get("redirect_uri")).toBe(`${FRONT}/api/auth/callback/google`);
    newBrowser();
    const forwarded = await comeBack({ state: atGoogle.searchParams.get("state") ?? "", code: "c2", scope: "email" });
    // ... which passes them on, query and all, to the host where the sign-in began, and only there is it spent.
    expect(forwarded).toMatch(/^https:\/\/acme\.meetpad\.test\/api\/auth\/callback\/google\?state=.+&code=c2&scope=email$/);
    const cookie = signIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const done = await openAt("acme", forwarded ?? "", cookie);
    expect(done.headers.get("location")).toBe("/home");
    expect(sessionCookie(done)).toBeDefined();
    expect(await owner.db.$count(user)).toBe(1);
  });

  it("gets a code when the provider doesn't vouch for the address", async () => {
    const url = await toProvider("microsoft");
    expect(url.searchParams.get("redirect_uri")).toBe(`${FRONT}/api/auth/callback/microsoft`);
    answer({ oid: "m-1", email: MAYA, name: "Maya Chen" });
    expect(await comeBack({ state: url.searchParams.get("state") ?? "", code: "c" }, "microsoft")).toBe(`${FRONT}/signup`);
    expect(await create()).toEqual({ to: "/signup" });
    expect(await enterCode(await lastCode())).toEqual({ to: "/signup/organization" });
  });

  it("comes back with a message when consent is denied, the provider fails, or names no address", async () => {
    const problem = async (query: Record<string, string>) => {
      const state = (await toProvider()).searchParams.get("state") ?? "";
      return new URL((await comeBack({ state, ...query })) ?? "").search;
    };
    expect(await problem({ error: "access_denied" })).toBe("?error=denied&billing=yearly");
    vi.stubGlobal("fetch", async () => new Response("down", { status: 500 }));
    expect(await problem({ code: "c" })).toBe("?error=provider&billing=yearly");
    vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("fetch failed")));
    expect(await problem({ code: "c" })).toBe("?error=provider&billing=yearly");
    answer({ sub: "g-1" });
    expect(await problem({ code: "c" })).toBe("?error=address&billing=yearly");
    expect(await owner.db.$count(signup)).toBe(0);
  });

  it("doesn't wait for a provider that never answers", async () => {
    const state = (await toProvider()).searchParams.get("state") ?? "";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const fetched = new Promise<void>((resolve) => vi.stubGlobal("fetch", () => (resolve(), new Promise(() => {}))));
      const answered = comeBack({ state, code: "c" });
      await fetched;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await answered).toContain("?error=provider");
    } finally {
      vi.useRealTimers();
    }
  });

  it("finishes only in the browser that began, with its own state, and only once", async () => {
    answer(GOOGLE);
    const state = (await toProvider()).searchParams.get("state") ?? "";
    expect(await comeBack({ state: `${state}x`, code: "c" })).toBe(`${FRONT}/login?error=provider`);
    const jar = browser.jar;
    newBrowser();
    expect(await comeBack({ state, code: "c" })).toBe(`${FRONT}/login?error=provider`);
    browser.jar = jar;
    expect(await comeBack({ state, code: "c" })).toBe(`${FRONT}/signup/organization`);
    expect(await comeBack({ state, code: "c" })).toBe(`${FRONT}/login?error=provider`);
    expect(await owner.db.$count(signup)).toBe(1);
  });
});

describe("finding the way to sign in", () => {
  const find = (email: string) => run(() => actions.findAction({}, form({ email })));
  const go = (address: string) => run(() => actions.goAction({}, form({ address })));

  it("answers the same for every address, and emails what it found", async () => {
    await proven();
    await create();
    await owner.db.execute(sql`DELETE FROM pgboss.job WHERE name = ${QUEUES.signupEmail.name}`);
    newBrowser();
    const known = await find(MAYA);
    const unknown = await find("nobody@else.example");
    expect(known.state?.notice?.replace(MAYA, "X")).toBe(unknown.state?.notice?.replace("nobody@else.example", "X"));
    expect(await mail()).toMatchObject([
      { to: MAYA, template: "sign-in-places", props: { organizations: [{ name: "Acme", url: "https://acme.meetpad.test/login" }] } },
      { to: "nobody@else.example", template: "sign-in-places", props: { organizations: [], signupUrl: `${FRONT}/signup` } },
    ]);
  });

  it("leaves out organizations that don't serve, disabled accounts and unproven addresses", async () => {
    for (const slug of ["one", "two", "three"]) {
      newBrowser();
      await proven();
      await create(slug, slug);
    }
    expect(await service.signInPlaces(owner.db, MAYA.toUpperCase())).toHaveLength(3);
    await owner.db.update(organization).set({ status: "suspended" }).where(eq(organization.id, "one"));
    await owner.db.update(user).set({ disabledAt: new Date() }).where(eq(user.organizationId, "two"));
    await owner.db.update(user).set({ emailVerified: false }).where(eq(user.organizationId, "three"));
    expect(await service.signInPlaces(owner.db, MAYA)).toEqual([]);
  });

  it("goes straight to an organization by its address, and nowhere else", async () => {
    await proven();
    await create();
    await owner.db.insert(organizationDomain).values({ host: "book.acme.example", organizationId: "acme", kind: "custom", isPrimary: false });
    newBrowser();
    for (const typed of ["acme", " ACME ", "acme.meetpad.test", "https://acme.meetpad.test/login?x=1", "book.acme.example"]) expect(await go(typed)).toEqual({ to: "https://acme.meetpad.test/login" });
    for (const typed of ["", "nobody", "evil.example", "//evil.example", "acme@evil.example", "app"]) expect((await go(typed)).state?.fieldErrors?.address).toBeDefined();
    await owner.db.update(organization).set({ status: "cancelled" }).where(and(eq(organization.id, "acme")));
    expect((await go("acme")).state?.fieldErrors?.address).toBeDefined();
  });
});
