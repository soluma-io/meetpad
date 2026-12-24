import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { auditEvent, hostedAccount, organization, organizationDomain, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import type { BillingPageProps } from "@/features/billing/components/billing-page";
import { DAY_MS } from "@/features/hosted/state";
import type { ActionState } from "@/lib/actions";
import { createFakeStripe, type FakeStripe } from "./fakes/stripe";
import { authRequest, clearAuditLog, resetDatabase, testAuth, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * Who reaches Settings > Billing and its two actions (ADR-0024), with the real Better Auth and the app
 * role under row-level security: an administrator of a self-serve organization, on its own host, and
 * nobody else. Each action is tried as a Server Action and as a form posted before JavaScript loads.
 */

const A = "acme";
const B = "beta";
const NONE = "gamma"; // Not self-serve: no hosted_account row.
const PASSWORD = "correct horse battery";
const ENV = {
  APP_URL: "http://localhost:3000",
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  TRUSTED_PROXIES: ["10.0.0.0/8"],
  SIGNUP_MODE: "open",
  CAPTCHA: "off",
  OIDC_ONLY: false,
  oidc: null,
  EMBED_ALLOWED_ORIGINS: [],
  selfServe: { url: "https://meetpad.test/start", host: "meetpad.test", offer: null, baseDomain: "meetpad.test", trialDays: 7, retentionDays: 30 },
  billing: { currency: "USD", monthlyPrice: 1000, yearlyPrice: 800, minSeats: 3, stripe: { secretKey: "sk_test_billing", webhookSecret: "whsec_billing" } },
};

const state = vi.hoisted(() => ({ env: {} as Record<string, unknown>, db: undefined as unknown, auth: undefined as unknown, headers: new Headers() }));
class Redirect extends Error {
  constructor(readonly href: string) {
    super(`redirect ${href}`);
  }
}
class NotFound extends Error {}
vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ getEnv: () => state.env }));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => state.db }));
vi.mock("@/lib/auth/server", () => ({ getAuth: () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({
  headers: async () => state.headers,
  cookies: async () => ({ toString: () => state.headers.get("cookie") ?? "", set: () => {}, delete: () => {} }),
}));
vi.mock("next/navigation", () => ({
  redirect: (href: string) => {
    throw new Redirect(href);
  },
  notFound: () => {
    throw new NotFound("404");
  },
}));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en", getTranslations: async () => (key: string) => key }));
vi.mock("@/features/billing/components/billing-page", () => ({ BillingPage: () => null }));

const { addBillingAction, manageBillingAction } = await import("@/features/billing/server/actions");
const { default: BillingSettingsPage } = await import("@/app/(dashboard)/settings/(organization)/billing/page");

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };
let auth: ReturnType<typeof testAuth>["auth"];
let stripe: FakeStripe;
let calls: string[];
let answer: () => Response | null;

const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .filter((c) => !c.endsWith("="))
    .join("; ");

/** Signs a new person in to their organization and returns their session. */
async function person(org: string, name: string, role: "user" | "admin", consent: "none" | "read" = "none") {
  const email = `${name}@${org}.example`;
  return runAsTenant(org, async () => {
    expect((await auth.handler(authRequest("/sign-up/email", { email, password: PASSWORD, name }))).status).toBe(200);
    await owner.db.update(user).set({ emailVerified: true, role, impersonationConsent: consent }).where(eq(user.email, email));
    const response = await auth.handler(authRequest("/sign-in/email", { email, password: PASSWORD }));
    const [row] = await owner.db.select({ id: user.id }).from(user).where(eq(user.email, email));
    return { id: row.id, cookie: cookieOf(response) };
  });
}

/** An administrator viewing as a member, changes not allowed. */
async function impersonating(org: string) {
  const admin = await person(org, "ada", "admin");
  const member = await person(org, "mo", "user", "read");
  const request = authRequest("/impersonation/start", { userId: member.id, write: false, reason: "Support ticket 42" });
  request.headers.set("cookie", admin.cookie);
  const response = await runAsTenant(org, () => auth.handler(request));
  expect(response.status).toBe(200);
  return { member, cookie: cookieOf(response) };
}

const PATH = "/settings/billing";
const POSTS = {
  "a Server Action": { "next-action": "7f00aa" },
  "a form posted before JavaScript loads": { "content-type": "multipart/form-data; boundary=----meetpad", "x-meetpad-method": "POST" },
} as Record<string, Record<string, string>>;

type Outcome = { state?: ActionState; href?: string };
const ACTIONS: Record<string, () => Promise<ActionState>> = {
  addBillingAction: () => {
    const form = new FormData();
    form.set("interval", "yearly");
    return addBillingAction({ status: "idle" }, form);
  },
  manageBillingAction: () => manageBillingAction(),
};

async function post(action: () => Promise<ActionState>, org: string, cookie: string | null, how: Record<string, string>): Promise<Outcome> {
  state.headers = new Headers({ ...how, ...(cookie && { cookie }), "x-meetpad-path": PATH, "x-forwarded-for": "203.0.113.10, 10.0.0.2" });
  try {
    return { state: await runAsTenant(org, action) };
  } catch (error) {
    if (error instanceof Redirect) return { href: error.href };
    throw error;
  }
}

async function page(org: string, cookie: string | null, query: Record<string, string> = {}): Promise<BillingPageProps> {
  state.headers = new Headers({ ...(cookie && { cookie }), "x-meetpad-path": PATH, "x-meetpad-method": "GET" });
  const element = await runAsTenant(org, () => BillingSettingsPage({ params: Promise.resolve({}), searchParams: Promise.resolve(query) }));
  return (element as { props: BillingPageProps }).props;
}

const row = async (org = A) => (await owner.db.select().from(hostedAccount).where(eq(hostedAccount.organizationId, org)))[0];

beforeAll(async () => {
  owner = testDatabase();
  await createAppRole(owner.db);
  app = createTenantDatabase(appRoleUrl(owner.url), 3);
  state.db = app.db;
  auth = testAuth(app.db).auth;
  state.auth = auth;
  // The process's host directory reads organization_domain with the app role, as a server's does.
  vi.stubEnv("DATABASE_URL", appRoleUrl(owner.url));
  vi.stubEnv("MULTI_TENANT", "true");
});
afterAll(async () => {
  const holder = globalThis as { __meetpadDomains?: { pool: { end(): Promise<void> } } };
  await holder.__meetpadDomains?.pool.end();
  delete holder.__meetpadDomains;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await resetDatabase(owner.db);
  await clearAuditLog(owner.db);
  await removeOtherOrganizations(owner.db);
  await app.close();
  await owner.close();
});
beforeEach(async () => {
  state.env = ENV;
  stripe = createFakeStripe({ webhookSecret: "whsec_billing" });
  calls = [];
  answer = () => null;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push(new URL(url).pathname);
    return answer() ?? stripe.fetch(url, init);
  });
  await resetDatabase(owner.db);
  await clearAuditLog(owner.db);
  await removeOtherOrganizations(owner.db);
  for (const id of [A, B, NONE]) {
    await owner.db.insert(organization).values({ id, name: id, slug: id });
    await owner.db.insert(organizationDomain).values({ host: `${id}.meetpad.test`, organizationId: id, isPrimary: true });
  }
  for (const id of [A, B]) {
    await owner.db.insert(hostedAccount).values({ id: `ha_${id}`, organizationId: id, plan: "organization", interval: "yearly", trialEndsAt: new Date(Date.now() + 5 * DAY_MS), customerId: id === A ? "cus_a" : null });
  }
  stripe.customers.set("cus_a", { id: "cus_a", name: "acme", email: "", metadata: {}, discount: null });
});

describe.each(Object.entries(POSTS))("%s", (_how, how) => {
  describe.each(Object.entries(ACTIONS))("%s", (name, action) => {
    const refused = (outcome: Outcome) => {
      expect(outcome.state).toEqual({ status: "error", message: "Only administrators can change billing." });
      expect(calls).toEqual([]);
    };

    it("takes an administrator to Stripe", async () => {
      const { cookie } = await person(A, "maya", "admin");
      const { href } = await post(action, A, cookie, how);
      expect(href).toMatch(name === "addBillingAction" ? /^https:\/\/checkout\.stripe\.test\/pay\/cs_test_/ : /^https:\/\/billing\.stripe\.test\/portal\//);
    });

    it("refuses a member", async () => {
      refused(await post(action, A, (await person(A, "mo", "user")).cookie, how));
    });

    it("refuses someone signed out", async () => {
      refused(await post(action, A, null, how));
    });

    it("refuses another organization's administrator", async () => {
      refused(await post(action, A, (await person(B, "bo", "admin")).cookie, how));
    });

    it("refuses an administrator viewing as a member, and one viewing as someone who became an administrator since", async () => {
      const { member, cookie } = await impersonating(A);
      refused(await post(action, A, cookie, how));
      await owner.db.update(user).set({ role: "admin" }).where(eq(user.id, member.id));
      refused(await post(action, A, cookie, how));
    });

    it("says billing isn't set up, for an organization that didn't sign itself up and without keys", async () => {
      const gamma = await person(NONE, "gil", "admin");
      const off = { status: "error", message: "Billing isn't set up here." };
      expect((await post(action, NONE, gamma.cookie, how)).state).toEqual(off);
      const maya = await person(A, "maya", "admin");
      state.env = { ...ENV, billing: { ...ENV.billing, stripe: null } };
      expect((await post(action, A, maya.cookie, how)).state).toEqual(off);
      expect(calls).toEqual([]);
    });

    it("says so when Stripe fails, and works the next time", async () => {
      const { cookie } = await person(A, "maya", "admin");
      for (const down of [() => new Response("{}", { status: 500 }), () => { throw new DOMException("timeout", "TimeoutError"); }, () => { throw new TypeError("fetch failed"); }]) {
        answer = down;
        expect((await post(action, A, cookie, how)).state).toEqual({ status: "error", message: "Stripe can't be reached right now. Nothing was charged. Please try again." });
      }
      answer = () => null;
      expect((await post(action, A, cookie, how)).href).toMatch(/^https:/);
    });
  });
});

describe("adding billing", () => {
  it("sends the form's interval and comes back to the organization's own host, and the audit log says who", async () => {
    const maya = await person(A, "maya", "admin");
    await post(ACTIONS.addBillingAction, A, maya.cookie, POSTS["a Server Action"]);
    const [session] = stripe.sessions.values();
    expect(session).toMatchObject({ buys: { interval: "year" }, success_url: "http://acme.meetpad.test:3000/settings/billing?checkout=done", cancel_url: "http://acme.meetpad.test:3000/settings/billing" });
    const events = await owner.db.select().from(auditEvent).where(eq(auditEvent.action, "billing.checkout_opened"));
    expect(events).toMatchObject([{ organizationId: A, actorId: maya.id, data: { interval: "yearly" }, ip: "203.0.113.10" }]);
  });

  it("refuses a form without a known interval", async () => {
    const { cookie } = await person(A, "maya", "admin");
    const form = new FormData();
    form.set("interval", "weekly");
    expect((await post(() => addBillingAction({ status: "idle" }, form), A, cookie, POSTS["a Server Action"])).state).toEqual({ status: "error", message: "Choose how to pay." });
    expect(calls).toEqual([]);
  });

  it("says a plan exists already", async () => {
    const { cookie } = await person(A, "maya", "admin");
    stripe.subscribe("cus_a");
    expect((await post(ACTIONS.addBillingAction, A, cookie, POSTS["a Server Action"])).state?.message).toBe("Your organization already has a plan. Use Manage billing to change it.");
  });
});

describe("the page", () => {
  it("opens for an administrator, with the trial, the seats and both prices", async () => {
    const { cookie } = await person(A, "maya", "admin");
    const props = await page(A, cookie);
    expect(props).toMatchObject({
      view: { state: { kind: "trial", daysLeft: 5 }, used: 1, billed: 3, canAdd: true, canManage: true },
      prices: { monthly: { perSeat: 1000, total: 3000 }, yearly: { perSeat: 800, total: 28_800, saving: 7200 } },
      interval: "yearly",
      enabled: true,
      testMode: true,
      notice: null,
    });
    expect(props.chargedOn).toBe((await row()).trialEndsAt.getTime());
    expect(calls).toEqual([]);
  });

  it("sends a member, an administrator viewing as one, another organization's administrator and someone signed out away", async () => {
    const { cookie } = await impersonating(A);
    const member = await person(A, "mia", "user");
    const other = await person(B, "bo", "admin");
    await expect(page(A, cookie)).rejects.toMatchObject({ href: "/home" });
    await expect(page(A, member.cookie)).rejects.toMatchObject({ href: "/home" });
    await expect(page(A, other.cookie)).rejects.toMatchObject({ href: "/login" });
    await expect(page(A, null)).rejects.toMatchObject({ href: "/login" });
  });

  it("doesn't exist for an organization that didn't sign itself up, or on a server without self-serve", async () => {
    const gil = await person(NONE, "gil", "admin");
    await expect(page(NONE, gil.cookie)).rejects.toBeInstanceOf(NotFound);
    const maya = await person(A, "maya", "admin");
    state.env = { ...ENV, selfServe: null };
    await expect(page(A, maya.cookie)).rejects.toBeInstanceOf(NotFound);
  });

  it("without keys: says so, with nothing to press, and asks nobody", async () => {
    const { cookie } = await person(A, "maya", "admin");
    state.env = { ...ENV, billing: { ...ENV.billing, stripe: null } };
    expect(await page(A, cookie, { checkout: "done" })).toMatchObject({ enabled: false, testMode: false, notice: null, view: { canAdd: false, canManage: false } });
    expect(calls).toEqual([]);
  });

  it("back from Checkout, shows the plan before any webhook came", async () => {
    const { cookie } = await person(A, "maya", "admin");
    stripe.subscribe("cus_a", { quantity: 3 });
    expect(await page(A, cookie, { checkout: "done" })).toMatchObject({ notice: null, view: { state: { kind: "active" }, billed: 3, canAdd: false } });
    expect((await row()).subscriptionStatus).toBe("active");
    // Reloaded, it is known: Stripe isn't asked again.
    calls = [];
    await page(A, cookie, { checkout: "done" });
    expect(calls).toEqual([]);
  });

  it("back from Checkout without a payment, or without an answer from Stripe, says so and still opens", async () => {
    const { cookie } = await person(A, "maya", "admin");
    expect(await page(A, cookie, { checkout: "done" })).toMatchObject({ notice: "unconfirmed", view: { canAdd: true } });
    answer = () => new Response("{}", { status: 500 });
    expect(await page(A, cookie, { checkout: "done" })).toMatchObject({ notice: "outOfDate", view: { canAdd: true } });
  });
});
