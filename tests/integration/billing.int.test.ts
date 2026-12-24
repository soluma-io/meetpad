import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { auditEvent, funnelEvent, hostedAccount, type HostedAccountRow, organization, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { createBillingSeatsHandler } from "@/jobs/billing-seats";
import { addedSeatBill, billAfterAdding } from "@/features/billing/server/seat-note";
import { type BillingDeps, BillingError, hasLiveSubscription, openPortal, startCheckout, syncSubscription } from "@/features/billing/server/service";
import { bookingPaused, clearHostedCache } from "@/features/hosted/server/account";
import { deleteHostedOrganization } from "@/features/hosted/server/delete";
import { DAY_MS } from "@/features/hosted/state";
import { PaymentProviderError } from "@/lib/payments/types";
import { createFakeStripe, type FakeStripe } from "./fakes/stripe";
import { clearAuditLog, resetDatabase, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * MeetPad's own subscriptions (ADR-0024) against the fake Stripe: Checkout, the portal, what a
 * webhook or the seats job writes, and what is left when Stripe or this process fails half-way.
 * People's requests run on the app role under row-level security; the webhook and the job on the owner's
 * connection, as on a server with MULTI_TENANT=true.
 */

const A = "acme";
const B = "beta";
const NONE = "gamma"; // Not self-serve: no hosted_account row.
const SECRET = "whsec_billing";
const RETURN_URL = "https://acme.meetpad.test/settings/billing";
const BILLING = { currency: "USD", monthlyPrice: 1000, yearlyPrice: 800, minSeats: 3, stripe: { secretKey: "sk_test_billing", webhookSecret: SECRET } };
const ENV = {
  APP_URL: "https://meet.example.com",
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  selfServe: { url: "https://meetpad.test/start", host: "meetpad.test", offer: null, baseDomain: "meetpad.test", trialDays: 7, retentionDays: 30 },
  billing: BILLING,
};

const state = vi.hoisted(() => ({ env: {} as Record<string, unknown>, db: undefined as unknown, ownerDb: undefined as unknown }));
vi.mock("@/lib/env", () => ({ getEnv: () => state.env }));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => state.db, getOwnerDb: () => state.ownerDb }));

const { POST: receiveWebhook } = await import("@/app/api/billing/stripe/webhook/route");

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };
let stripe: FakeStripe;
let calls: string[];
type Hook = (method: string, path: string, form: URLSearchParams) => unknown;
/** Runs before a call reaches Stripe, and may throw (unreachable) or answer in its place; `after` once Stripe has done it. */
let before: Hook;
let after: Hook;

const deps = (over: Partial<BillingDeps> = {}): BillingDeps => ({
  billing: BILLING,
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 10))),
  fetch: async (url, init) => {
    const { pathname } = new URL(url);
    const method = init?.method ?? "GET";
    const form = new URLSearchParams(String(init?.body ?? ""));
    calls.push(`${method} ${pathname}`);
    const instead = await before(method, pathname, form);
    if (instead instanceof Response) return instead;
    const response = await stripe.fetch(url, init);
    await after(method, pathname, form);
    return response;
  },
  ...over,
});

const refused = () => {
  throw new TypeError("fetch failed: connect ECONNREFUSED");
};
const timedOut = () => {
  throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
};
const broken = () => new Response(JSON.stringify({ error: { message: "Something went wrong" } }), { status: 500 });
const DOWN = [
  ["refuses the connection", refused],
  ["times out", timedOut],
  ["answers 500", broken],
] as const;

const row = async (id = A): Promise<HostedAccountRow> => (await owner.db.select().from(hostedAccount).where(eq(hostedAccount.organizationId, id)))[0];
const change = (patch: Partial<HostedAccountRow>, id = A) => owner.db.update(hostedAccount).set(patch).where(eq(hostedAccount.organizationId, id));
const audits = async (id = A) => (await owner.db.select({ action: auditEvent.action }).from(auditEvent).where(eq(auditEvent.organizationId, id)).orderBy(auditEvent.at, auditEvent.id)).map((e) => e.action);
const funnel = async (id = A) => (await owner.db.select({ step: funnelEvent.step }).from(funnelEvent).where(eq(funnelEvent.organizationId, id))).map((e) => e.step);

/** A person's start of Checkout: their own organization, on the app's connection. */
const start = (interval: "monthly" | "yearly" = "monthly", over: Partial<BillingDeps> = {}, id = A) =>
  runAsTenant(id, () => startCheckout(app.db, id, { interval, email: "maya@acme.example", returnUrl: RETURN_URL }, deps(over)));
const codeOf = async (attempt: Promise<unknown>): Promise<string> => {
  const error = await attempt.then(() => null, (e: unknown) => e);
  if (!(error instanceof BillingError)) throw new Error(`not a BillingError: ${String(error)}`);
  return error.code;
};
const sessionOf = (url: string) => stripe.sessions.get(url.split("/").at(-1)!)!;
const open = () => [...stripe.sessions.values()].filter((s) => s.status === "open");
const addUsers = (n: number, id = A) =>
  owner.db.insert(user).values(Array.from({ length: n }, (_, i) => ({ id: `${id}_extra${i}`, organizationId: id, name: "P", email: `p${i}@${id}.example`, emailVerified: true })));

/** Pays A's plan through Checkout and syncs it, as the webhook would. */
async function subscribed(interval: "monthly" | "yearly" = "monthly") {
  const { url } = await start(interval);
  stripe.pay(sessionOf(url).id);
  const id = sessionOf(url).subscription!;
  await syncSubscription(owner.db, A, id, deps());
  return stripe.subscriptions.get(id)!;
}

beforeAll(async () => {
  vi.stubEnv("MULTI_TENANT", "true");
  owner = testDatabase();
  await createAppRole(owner.db);
  app = createTenantDatabase(appRoleUrl(owner.url), 4);
  state.db = app.db;
  state.ownerDb = owner.db;
});
afterAll(async () => {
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
  stripe = createFakeStripe({ webhookSecret: SECRET });
  calls = [];
  before = () => {};
  after = () => {};
  clearHostedCache();
  await resetDatabase(owner.db);
  await clearAuditLog(owner.db);
  await removeOtherOrganizations(owner.db);
  for (const id of [A, B, NONE]) {
    await owner.db.insert(organization).values({ id, name: id.toUpperCase(), slug: id });
    await owner.db.insert(user).values({ id: `${id}_admin`, organizationId: id, name: "Maya", email: `maya@${id}.example`, role: "admin", emailVerified: true });
  }
  for (const id of [A, B]) {
    await owner.db.insert(hostedAccount).values({ id: `ha_${id}`, organizationId: id, plan: "organization", trialEndsAt: new Date(Date.now() + 5 * DAY_MS), sentStages: ["welcome"] });
  }
});

describe("starting Checkout", () => {
  it("makes the customer and a Checkout for the seats in use, at least the plan's", async () => {
    const { url } = await start();
    const session = sessionOf(url);
    expect(session).toMatchObject({ status: "open", amount_total: 3000, currency: "usd", success_url: `${RETURN_URL}?checkout=done`, cancel_url: RETURN_URL, description: "MeetPad Organization" });
    expect(session.metadata.organizationId).toBe(A);
    expect(session.buys).toMatchObject({ quantity: 3, interval: "month", metadata: { organizationId: A } });
    const { customerId, checkoutSessionId, subscriptionStatus } = await row();
    expect(stripe.customers.get(customerId!)).toMatchObject({ name: "ACME", email: "maya@acme.example", metadata: { organizationId: A } });
    expect({ checkoutSessionId, subscriptionStatus }).toEqual({ checkoutSessionId: session.id, subscriptionStatus: null });
  });

  it("charges against the server's own product when BILLING_STRIPE_PRODUCT names one", async () => {
    let sent: URLSearchParams | undefined;
    before = (method, path, form) => {
      if (method === "POST" && path === "/v1/checkout/sessions") sent = form;
    };
    await start("monthly", { billing: { ...BILLING, stripe: { ...BILLING.stripe, productId: "prod_meetpad" } } });
    expect(sent?.get("line_items[0][price_data][product]")).toBe("prod_meetpad");
    expect(sent?.has("line_items[0][price_data][product_data][name]")).toBe(false);
  });

  it("bills every account in use, by the year, after the trial", async () => {
    await addUsers(4);
    await owner.db.update(user).set({ disabledAt: new Date() }).where(eq(user.id, "acme_extra0"));
    const session = sessionOf((await start("yearly")).url);
    expect(session.buys).toMatchObject({ quantity: 4, unitAmount: 9600, interval: "year", trialEnd: Math.floor((await row()).trialEndsAt.getTime() / 1000) });
  });

  it("charges at once when less than two days of the trial are left", async () => {
    await change({ trialEndsAt: new Date(Date.now() + DAY_MS) });
    expect(sessionOf((await start()).url).buys!.trialEnd).toBeNull();
  });

  it("leaves one open Checkout when started again: the newer one", async () => {
    const first = sessionOf((await start("monthly")).url);
    const second = sessionOf((await start("yearly")).url);
    expect([first.status, second.status]).toEqual(["expired", "open"]);
    expect(stripe.customers.size).toBe(1);
    expect((await row()).checkoutSessionId).toBe(second.id);
  });

  // One may be done before the other is counted, which then closes the first's Checkout; the next two tests force the overlap.
  it("two at once make one customer and leave one open Checkout: the stored one, which at least one of them got", async () => {
    const urls = (await Promise.all([start(), start()])).map((s) => s.url);
    expect(stripe.customers.size).toBe(1);
    expect(open().map((s) => s.id)).toEqual([(await row()).checkoutSessionId]);
    expect(urls).toContain(open()[0].url);
  });

  it("two at once, the older one slow to open its Checkout: it gives its own up and returns the newer one", async () => {
    let second: Promise<{ url: string }> | undefined;
    before = async (method, path) => {
      if (method !== "POST" || path !== "/v1/checkout/sessions" || second) return;
      second = start("yearly");
      await second;
    };
    const first = await start("monthly");
    expect(first.url).toBe((await second!).url);
    expect(open().map((s) => s.buys!.interval)).toEqual(["year"]);
  });

  it("two at once, the older one slow to close old Checkouts: it leaves the newer one's open", async () => {
    let second: Promise<{ url: string }> | undefined;
    before = async (method, path) => {
      if (method !== "GET" || path !== "/v1/checkout/sessions" || second) return;
      second = start("yearly");
      await second;
    };
    const first = await start("monthly");
    expect(first.url).toBe((await second!).url);
    expect(sessionOf(first.url).status).toBe("open");
    expect(open()).toHaveLength(1);
  });

  it("is refused while a subscription pays", async () => {
    await subscribed();
    expect(await codeOf(start())).toBe("subscribed");
    expect(open()).toHaveLength(0);
  });

  it.each(["unpaid", "paused"])("is refused while Stripe could still collect for one that is %s", async (status) => {
    (await subscribed()).status = status;
    expect(await codeOf(start())).toBe("subscribed");
    expect((await row()).subscriptionStatus).toBe(status);
  });

  it("finds an earlier Checkout paid that no webhook told of: stores the plan and refuses another", async () => {
    const { url } = await start();
    stripe.pay(sessionOf(url).id);
    expect((await row()).subscriptionStatus).toBeNull();
    expect(await codeOf(start())).toBe("subscribed");
    expect(await row()).toMatchObject({ subscriptionId: sessionOf(url).subscription, subscriptionStatus: "trialing" });
    expect(stripe.sessions.size).toBe(1);
  });

  it("finds one paid while it was being closed", async () => {
    const { url } = await start();
    before = (method, path) => {
      if (path.endsWith("/expire")) stripe.pay(sessionOf(url).id);
    };
    expect(await codeOf(start())).toBe("subscribed");
    expect((await row()).subscriptionStatus).toBe("trialing");
    expect(stripe.sessions.size).toBe(1);
  });

  it("can be bought again after the plan ended", async () => {
    stripe.end((await subscribed()).id);
    expect(sessionOf((await start()).url).status).toBe("open");
  });

  // The process dies at each step (seen from Stripe: the call arrives, the answer never does); the next start recovers.
  it.each([
    ["POST", /^\/v1\/customers$/, "the customer is made but not stored"],
    ["GET", /^\/v1\/checkout\/sessions$/, "the start is counted but nothing is open"],
    ["POST", /^\/v1\/checkout\/sessions$/, "the Checkout is open but not stored"],
  ] as const)("recovers when it stops after %s %s: %s", async (method, path, _what) => {
    after = (m, p) => {
      if (m === method && path.test(p)) refused();
    };
    expect(await codeOf(start())).toBe("unavailable");
    after = () => {};
    const { url } = await start();
    expect(stripe.customers.size).toBe(1);
    expect(open().map((s) => s.url)).toEqual([url]);
    expect((await row()).checkoutSessionId).toBe(sessionOf(url).id);
  });

  it.each(DOWN)("says it is unavailable when Stripe %s, and works again after", async (_name, down) => {
    before = down;
    expect(await codeOf(start())).toBe("unavailable");
    before = () => {};
    expect(sessionOf((await start()).url).status).toBe("open");
  });

  it("holds no lock on the row while Stripe is asked", async () => {
    before = async () => {
      // Another connection writes the row during every call; a held lock would stop it.
      await owner.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '200ms'`);
        await tx.update(hostedAccount).set({ setupDone: [] }).where(eq(hostedAccount.organizationId, A));
      });
    };
    expect((await start()).url).toContain("cs_test_");
  });

  it("is off without keys, and for an organization that didn't sign itself up", async () => {
    expect(await codeOf(start("monthly", { billing: { ...BILLING, stripe: null } }))).toBe("off");
    expect(await codeOf(start("monthly", {}, NONE))).toBe("off");
    expect(calls).toEqual([]);
  });

  it("never reaches another organization's row", async () => {
    const attempt = runAsTenant(B, () => startCheckout(app.db, A, { interval: "monthly", email: "x@beta.example", returnUrl: RETURN_URL }, deps()));
    expect(await codeOf(attempt)).toBe("off");
    expect(calls).toEqual([]);
  });
});

describe("the portal", () => {
  const portal = (id = A, over: Partial<BillingDeps> = {}) => runAsTenant(id, () => openPortal(app.db, id, { returnUrl: RETURN_URL }, deps(over)));

  it("opens for the organization's own customer", async () => {
    await subscribed();
    expect((await portal()).url).toBe("https://billing.stripe.test/portal/1");
    expect(stripe.portals).toEqual([{ customer: (await row()).customerId, return_url: RETURN_URL }]);
  });

  it("is off without a customer or without keys", async () => {
    expect(await codeOf(portal())).toBe("off");
    await subscribed();
    expect(await codeOf(portal(A, { billing: { ...BILLING, stripe: null } }))).toBe("off");
  });

  it.each(DOWN)("is unavailable when Stripe %s", async (_name, down) => {
    await subscribed();
    before = down;
    expect(await codeOf(portal())).toBe("unavailable");
  });
});

describe("storing what Stripe says", () => {
  it("stores the subscription, and the funnel step and audit entry once", async () => {
    const subscription = await subscribed("yearly");
    const stored = await row();
    expect(stored).toMatchObject({
      subscriptionId: subscription.id,
      subscriptionStatus: "trialing",
      subscriptionItemId: subscription.items.data[0].id,
      seats: 3,
      interval: "yearly",
      currentPeriodEnd: new Date(subscription.items.data[0].current_period_end * 1000),
      cancelAtPeriodEnd: false,
      endedAt: null,
    });
    expect(await syncSubscription(owner.db, A, subscription.id, deps())).toEqual(stored);
    expect(await audits()).toEqual(["billing.started"]);
    expect(await funnel()).toEqual(["billing_added"]);
  });

  it("marks when it stopped paying, and forgets that when it pays again", async () => {
    const first = await subscribed();
    const endedAt = Date.now() - 2 * DAY_MS;
    stripe.end(first.id, endedAt);
    await syncSubscription(owner.db, A, first.id, deps());
    expect(await row()).toMatchObject({ subscriptionStatus: "canceled", endedAt: new Date(Math.floor(endedAt / 1000) * 1000) });

    await change({ sentStages: ["welcome", "ending", "ended", "deletion"], deletionNoticeAt: new Date() });
    const again = sessionOf((await start()).url);
    stripe.pay(again.id);
    await syncSubscription(owner.db, A, again.subscription!, deps());
    expect(await row()).toMatchObject({ subscriptionId: again.subscription, endedAt: null, sentStages: ["welcome", "ending"], deletionNoticeAt: null });
    expect(await audits()).toEqual(["billing.started", "billing.ended", "billing.started"]);
    expect(await funnel()).toEqual(["billing_added"]);
  });

  it("keeps the moment it stopped paying while Stripe still gives up on it", async () => {
    const subscription = await subscribed();
    subscription.status = "unpaid";
    const stoppedAt = Date.now() - 3 * DAY_MS;
    await syncSubscription(owner.db, A, subscription.id, deps({ now: () => stoppedAt }));
    await syncSubscription(owner.db, A, subscription.id, deps());
    expect((await row()).endedAt).toEqual(new Date(stoppedAt));
  });

  it("an old cancelled subscription never replaces a live one, whichever is asked for", async () => {
    const old = await subscribed();
    stripe.end(old.id);
    await syncSubscription(owner.db, A, old.id, deps());
    const session = sessionOf((await start()).url);
    stripe.pay(session.id);
    await syncSubscription(owner.db, A, old.id, deps());
    expect(await row()).toMatchObject({ subscriptionId: session.subscription, subscriptionStatus: "trialing", endedAt: null });
  });

  it("a live subscription counts, even when another one ended after it began", async () => {
    const other = await subscribed();
    const { customerId } = await row();
    const live = stripe.subscribe(customerId!);
    stripe.end(other.id);
    stripe.subscriptions.get(other.id)!.ended_at = live.created + 3600;
    await syncSubscription(owner.db, A, other.id, deps());
    expect(await row()).toMatchObject({ subscriptionId: live.id, subscriptionStatus: "active", endedAt: null });
  });

  it("a subscription that was never paid for changes nothing", async () => {
    await start();
    const { customerId } = await row();
    const { id } = stripe.subscribe(customerId!, { status: "incomplete_expired" });
    expect((await syncSubscription(owner.db, A, id, deps())).subscriptionId).toBeNull();
  });

  it("a slow answer never overwrites a newer one", async () => {
    const subscription = await subscribed();
    let raced = false;
    after = async (_method, path) => {
      if (path !== "/v1/subscriptions" || raced) return;
      raced = true;
      // Stripe has answered "still trialing"; before that is stored, the plan ends and that is stored.
      stripe.end(subscription.id);
      await syncSubscription(owner.db, A, subscription.id, deps());
    };
    expect((await syncSubscription(owner.db, A, subscription.id, deps())).subscriptionStatus).toBe("canceled");
    expect((await row()).subscriptionStatus).toBe("canceled");
    expect(await audits()).toEqual(["billing.started", "billing.ended"]);
  });

  it("refuses a subscription of another organization", async () => {
    await start();
    await start("monthly", {}, B);
    const others = stripe.subscribe((await row(B)).customerId!, { metadata: { organizationId: B } });
    await expect(syncSubscription(owner.db, A, others.id, deps())).rejects.toThrow();
    expect((await row()).subscriptionId).toBeNull();
  });

  it("lifts the pause at once on the server that heard", async () => {
    await change({ trialEndsAt: new Date(Date.now() - DAY_MS) });
    expect(await runAsTenant(A, () => bookingPaused(app.db))).toBe(true);
    await subscribed();
    expect(await runAsTenant(A, () => bookingPaused(app.db))).toBe(false);
  });
});

describe("the price a seat costs", () => {
  const seatPrice = async () => {
    const { seatAmount, seatCurrency, seatInterval } = await row();
    return { seatAmount, seatCurrency, seatInterval };
  };
  /** What Invite says one more account adds, for an administrator. */
  const line = async () => (await runAsTenant(A, () => addedSeatBill(owner.db, { mayOpenBilling: true, locale: "en", timeZone: "UTC" })))?.price;
  const raised = { ...BILLING, monthlyPrice: 1500, yearlyPrice: 1300 };
  /** An account added by hand from the command line, past the seats billed. */
  const addedByHand = () => owner.db.insert(user).values({ id: "acme_by_hand", organizationId: A, name: "P", email: "hand@acme.example", emailVerified: true });

  it("is the subscription's own, kept after the settings' prices change", async () => {
    await subscribed("yearly");
    expect(await seatPrice()).toEqual({ seatAmount: 9600, seatCurrency: "USD", seatInterval: "yearly" });
    await addUsers(2); // 3 accounts: the next takes a seat.
    state.env = { ...ENV, billing: raised };
    clearHostedCache();
    expect(await line()).toBe("$96.00");
    await addedByHand();
    expect(await billAfterAdding(owner.db, A, { billing: raised })).toContain("which adds $96.00 a year to the bill");
    // Stripe, read again with the new settings, still says what the subscription pays.
    await syncSubscription(owner.db, A, (await row()).subscriptionId!, deps({ billing: raised }));
    expect(await line()).toBe("$96.00");
  });

  it("is stored by the seats job for a subscription bought before it was kept, within its next run", async () => {
    await subscribed();
    await change({ seatAmount: null, seatCurrency: null, seatInterval: null });
    await addUsers(2);
    clearHostedCache();
    expect(await line()).toBeNull();
    await createBillingSeatsHandler({ db: owner.db, billing: deps() })();
    expect(await seatPrice()).toEqual({ seatAmount: 1000, seatCurrency: "USD", seatInterval: "monthly" });
    expect(await line()).toBe("$10.00");
  });

  it("is not known, and no amount is said, with a discount or a price without a whole unit amount", async () => {
    const subscription = await subscribed();
    await addUsers(2);
    state.env = { ...ENV, billing: raised };
    subscription.discounts = ["di_1"];
    await syncSubscription(owner.db, A, subscription.id, deps());
    expect(await seatPrice()).toEqual({ seatAmount: null, seatCurrency: null, seatInterval: null });
    expect(await line()).toBeNull();
    await addedByHand();
    expect(await billAfterAdding(owner.db, A, { billing: raised })).toContain("which adds one seat to the bill");
    subscription.discounts = [];
    subscription.items.data[0].price.unit_amount = null;
    await syncSubscription(owner.db, A, subscription.id, deps());
    expect(await seatPrice()).toMatchObject({ seatAmount: null });
    expect(await line()).toBeNull();
  });

  it("is not known, and no amount is said, with a discount on the customer", async () => {
    const subscription = await subscribed();
    await addUsers(2);
    stripe.customers.get(subscription.customer)!.discount = { id: "di_1", coupon: { percent_off: 20 } };
    await syncSubscription(owner.db, A, subscription.id, deps());
    expect(await seatPrice()).toEqual({ seatAmount: null, seatCurrency: null, seatInterval: null });
    expect(await line()).toBeNull();
    stripe.customers.get(subscription.customer)!.discount = null;
    await syncSubscription(owner.db, A, subscription.id, deps());
    expect(await seatPrice()).toMatchObject({ seatAmount: 1000 });
  });

  it.each([
    ["answers 500", broken],
    ["times out", timedOut],
  ])("is not known when reading the customer %s, and the rest of the sync is stored", async (_, fail) => {
    const subscription = await subscribed();
    await addUsers(2);
    expect(await seatPrice()).toMatchObject({ seatAmount: 1000 });
    before = (method, path) => (method === "GET" && path === `/v1/customers/${subscription.customer}` ? fail() : undefined);
    subscription.status = "past_due";
    subscription.items.data[0].quantity = 4;
    const stored = await syncSubscription(owner.db, A, subscription.id, deps());
    expect(stored).toMatchObject({ subscriptionStatus: "past_due", seats: 4, seatAmount: null, seatCurrency: null, seatInterval: null });
    expect(await line()).toBeNull();
  });
});

describe("hasLiveSubscription", () => {
  it.each([
    ["active", true],
    ["trialing", true],
    ["past_due", true],
    ["unpaid", true],
    ["paused", true],
    ["canceled", false],
    ["incomplete_expired", false],
  ])("a subscription that is %s: %s", async (status, live) => {
    const session = sessionOf((await start()).url);
    session.status = "expired";
    const { customerId } = await row();
    stripe.subscribe(customerId!, { status });
    expect(await hasLiveSubscription(customerId!, deps())).toBe(live);
  });

  it.each(DOWN)("throws when Stripe %s: nobody is deleted on a guess", async (_name, down) => {
    before = down;
    await expect(hasLiveSubscription("cus_1", deps())).rejects.toThrow(PaymentProviderError);
  });

  it("counts a Checkout that can still be paid", async () => {
    const session = sessionOf((await start()).url);
    const { customerId } = await row();
    expect(await hasLiveSubscription(customerId!, deps())).toBe(true);
    session.status = "expired";
    expect(await hasLiveSubscription(customerId!, deps())).toBe(false);
  });

  it("an organization whose time is up goes only when nobody can pay for it any more", async () => {
    const session = sessionOf((await start()).url);
    await change({
      trialEndsAt: new Date(Date.now() - 40 * DAY_MS),
      pausedNoticeAt: new Date(Date.now() - 39 * DAY_MS),
      deletionNoticeAt: new Date(Date.now() - 5 * DAY_MS),
    });
    const remove = () =>
      deleteHostedOrganization(owner.db, A, { terms: { retentionDays: 30, billing: true }, hasLiveSubscription: (id) => hasLiveSubscription(id, deps()) });
    expect(await remove()).toBe("kept");
    session.status = "expired";
    before = broken;
    expect(await remove()).toBe("kept");
    before = () => {};
    expect(await remove()).toBe("deleted");
    expect(await row()).toBeUndefined();
    expect(await row(B)).toBeDefined();
  });

  it("throws when billing is off", async () => {
    await expect(hasLiveSubscription("cus_1", deps({ billing: { ...BILLING, stripe: null } }))).rejects.toThrow(BillingError);
  });
});

describe("POST /api/billing/stripe/webhook", () => {
  const deliver = (event: { body: string; headers: Headers }) =>
    receiveWebhook(new Request("https://acme.meetpad.test/api/billing/stripe/webhook", { method: "POST", body: event.body, headers: event.headers }));
  beforeEach(() => vi.stubGlobal("fetch", (url: string, init?: RequestInit) => deps().fetch(url, init)));

  it("stores the plan a paid Checkout bought", async () => {
    const session = sessionOf((await start()).url);
    const response = await deliver(stripe.pay(session.id));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await row()).toMatchObject({ subscriptionId: session.subscription, subscriptionStatus: "trialing" });
    expect(await funnel()).toEqual(["billing_added"]);
  });

  it("the same event twice, and events in the wrong order, end in the same row", async () => {
    const session = sessionOf((await start()).url);
    const paid = stripe.pay(session.id);
    const subscription = stripe.subscriptions.get(session.subscription!)!;
    const created = stripe.webhook("customer.subscription.created", structuredClone(subscription));
    const ended = stripe.end(subscription.id);
    await deliver(ended);
    const stored = await row();
    expect(stored.subscriptionStatus).toBe("canceled");
    for (const event of [ended, created, paid]) expect((await deliver(event)).status).toBe(200);
    expect(await row()).toEqual(stored);
    expect(await audits()).toEqual(["billing.ended"]);
  });

  it("believes Stripe, not the event", async () => {
    const subscription = await subscribed();
    const forged = stripe.webhook("customer.subscription.updated", { ...subscription, status: "canceled", items: { data: [] } });
    expect((await deliver(forged)).status).toBe(200);
    expect(await row()).toMatchObject({ subscriptionStatus: "trialing", seats: 3 });
  });

  it.each([
    ["a wrong signature", (h: Headers) => h.set("stripe-signature", "t=1,v1=00")],
    ["no signature", (h: Headers) => h.delete("stripe-signature")],
  ])("refuses %s with 400 and writes nothing", async (_name, spoil) => {
    const event = stripe.pay(sessionOf((await start()).url).id);
    spoil(event.headers);
    calls = [];
    expect((await deliver(event)).status).toBe(400);
    expect(calls).toEqual([]);
    expect((await row()).subscriptionId).toBeNull();
  });

  it("refuses a body signed with the secret of booking payments", async () => {
    const session = sessionOf((await start()).url);
    stripe.pay(session.id);
    const event = createFakeStripe({ webhookSecret: "whsec_bookings" }).webhook("checkout.session.completed", session);
    expect((await deliver(event)).status).toBe(400);
  });

  it("refuses a body far larger than Stripe sends", async () => {
    expect((await deliver(stripe.webhook("customer.subscription.updated", { padding: "x".repeat(600 * 1024) }))).status).toBe(413);
  });

  it.each([
    ["an organization this server doesn't have", { customer: "cus_x", metadata: { organizationId: "nobody" } }],
    ["one that didn't sign itself up", { customer: "cus_x", metadata: { organizationId: NONE } }],
    ["a customer that isn't the named organization's", { customer: "cus_x", metadata: { organizationId: A } }],
    ["nobody", { customer: "cus_x" }],
  ])("answers 200 to an event about %s, and writes nothing", async (_name, object) => {
    await start();
    const stored = [await row(A), await row(B)];
    calls = [];
    const response = await deliver(stripe.webhook("customer.subscription.updated", { id: "sub_x", object: "subscription", ...object }));
    expect(response.status).toBe(200);
    expect(calls).toEqual([]);
    expect([await row(A), await row(B)]).toEqual(stored);
  });

  it("answers 200 to events it has no use for", async () => {
    expect((await deliver(stripe.webhook("invoice.created", { customer: "cus_x" }))).status).toBe(200);
    expect((await deliver(stripe.webhook("checkout.session.completed", { id: "cs_x", mode: "payment", customer: null }))).status).toBe(200);
  });

  it.each(DOWN)("answers 500 when Stripe %s, so Stripe sends it again", async (_name, down) => {
    const event = stripe.pay(sessionOf((await start()).url).id);
    before = down;
    expect((await deliver(event)).status).toBe(500);
    before = () => {};
    expect((await deliver(event)).status).toBe(200);
    expect((await row()).subscriptionStatus).toBe("trialing");
  });

  it("answers 404 while billing is off", async () => {
    const event = stripe.webhook("customer.subscription.updated", {});
    state.env = { ...ENV, billing: { ...BILLING, stripe: null } };
    expect((await deliver(event)).status).toBe(404);
  });
});

describe("the seats job", () => {
  const run = (over: Partial<BillingDeps> = {}) => createBillingSeatsHandler({ db: owner.db, billing: deps(over) })();
  const billed = (id: string) => stripe.subscriptions.get(id)!.items.data[0].quantity;
  const writes = () => calls.filter((c) => c.startsWith("POST /v1/subscription_items"));

  it("bills the plan's least seats for fewer accounts, and one for each account above", async () => {
    const { id } = await subscribed();
    await addUsers(1); // 2 accounts
    await run();
    expect([billed(id), writes()]).toEqual([3, []]);
    await owner.db.insert(user).values([3, 4].map((n) => ({ id: `acme_${n}`, organizationId: A, name: "P", email: `n${n}@acme.example`, emailVerified: true })));
    await run();
    expect(billed(id)).toBe(4);
    expect((await row()).seats).toBe(4);
    expect(writes()).toHaveLength(1);
    await run();
    expect(writes()).toHaveLength(1);
    await owner.db.update(user).set({ disabledAt: new Date() }).where(eq(user.id, "acme_4"));
    await run();
    expect(billed(id)).toBe(3);
    expect(await audits()).toEqual(["billing.started", "billing.changed", "billing.changed"]);
  });

  it("heals a webhook that never came, for the end of a plan too", async () => {
    const session = sessionOf((await start()).url);
    stripe.pay(session.id);
    await run();
    expect((await row()).subscriptionStatus).toBe("trialing");
    stripe.end(session.subscription!);
    await run();
    expect((await row()).subscriptionStatus).toBe("canceled");
    expect(writes()).toEqual([]);
  });

  it("one organization that fails doesn't stop the others", async () => {
    await subscribed();
    const other = sessionOf((await start("monthly", {}, B)).url);
    stripe.pay(other.id);
    await addUsers(5, B);
    stripe.customers.delete((await row(A)).customerId!);
    const gone = (await row(A)).customerId!;
    const fetch = deps().fetch;
    await run({ fetch: async (url, init) => (url.includes(gone) ? broken() : fetch(url, init)) });
    expect(billed(other.subscription!)).toBe(6);
  });

  it("gives up for this run when Stripe is down, instead of waiting for each organization", async () => {
    for (let i = 0; i < 8; i++) {
      await owner.db.insert(organization).values({ id: `many-${i}`, name: "Many", slug: `many-${i}` });
      await owner.db.insert(hostedAccount).values({ id: `many-${i}`, organizationId: `many-${i}`, plan: "organization", trialEndsAt: new Date(), customerId: `cus_many${i}` });
    }
    before = timedOut;
    await run();
    expect(calls).toHaveLength(5);
  });

  it("does nothing while billing is off, and asks nothing for organizations that never opened a Checkout", async () => {
    await run();
    expect(calls).toEqual([]);
    await subscribed();
    calls = [];
    await run({ billing: { ...BILLING, stripe: null } });
    expect(calls).toEqual([]);
  });
});
