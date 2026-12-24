import { describe, expect, it } from "vitest";
import {
  createCustomer,
  createPortalSession,
  createSubscriptionCheckout,
  customerHasDiscount,
  getCheckoutSession,
  getSubscription,
  listOpenCheckouts,
  listSubscriptions,
  setSubscriptionSeats,
  type SubscriptionCheckoutInput,
} from "./stripe-billing";
import { PaymentProviderError } from "./types";

/** What MeetPad sends Stripe for its own subscriptions, and what it reads back (ADR-0024). */

const NOW = Date.UTC(2030, 2, 10, 12);
const HOUR = 3_600_000;

type Sent = { method: string; path: string; form: Record<string, string>; key: string | null };

function server(...answers: (unknown | { status: number; body: unknown } | Error)[]) {
  const sent: Sent[] = [];
  const ctx = {
    secretKey: "sk_test_x",
    sleep: async () => {},
    fetch: async (url: string, init?: RequestInit) => {
      const { pathname, search } = new URL(url);
      sent.push({
        method: init?.method ?? "GET",
        path: pathname + search,
        form: Object.fromEntries(new URLSearchParams(String(init?.body ?? ""))),
        key: new Headers(init?.headers).get("idempotency-key"),
      });
      const answer = answers[Math.min(sent.length, answers.length) - 1];
      if (answer instanceof Error) throw answer;
      const { status, body } = answer && typeof answer === "object" && "status" in answer && "body" in answer ? (answer as { status: number; body: unknown }) : { status: 200, body: answer };
      return new Response(JSON.stringify(body), { status });
    },
  };
  return { ctx, sent };
}

const SUBSCRIPTION = {
  id: "sub_1",
  object: "subscription",
  status: "active",
  customer: "cus_1",
  metadata: { organizationId: "acme" },
  created: 1_900_000_000,
  cancel_at_period_end: false,
  cancel_at: null,
  ended_at: null,
  items: { data: [{ id: "si_1", quantity: 4, current_period_end: 1_902_592_000, price: { unit_amount: 1234, currency: "usd", recurring: { interval: "month", interval_count: 1 } } }] },
};

const checkout = (over: Partial<SubscriptionCheckoutInput> = {}): SubscriptionCheckoutInput => ({
  organizationId: "acme",
  attempt: 2,
  customerId: "cus_1",
  productName: "MeetPad Organization",
  currency: "USD",
  seats: 3,
  interval: "monthly",
  monthlyPrice: 1000,
  yearlyPrice: 800,
  trialEndsAt: NOW + 7 * 24 * HOUR,
  returnUrl: "https://acme.meetpad.test/settings/billing",
  now: NOW,
  ...over,
});

describe("the subscription Checkout", () => {
  it("charges each seat by the month, after the trial, and names the organization on both objects", async () => {
    const { ctx, sent } = server({ id: "cs_1", url: "https://checkout.stripe.com/cs_1", status: "open" });
    expect(await createSubscriptionCheckout(ctx, checkout())).toMatchObject({ id: "cs_1", url: "https://checkout.stripe.com/cs_1", status: "open" });
    expect(sent).toEqual([
      {
        method: "POST",
        path: "/v1/checkout/sessions",
        key: "billing-checkout:acme:2",
        form: {
          mode: "subscription",
          customer: "cus_1",
          client_reference_id: "acme",
          "line_items[0][quantity]": "3",
          "line_items[0][price_data][currency]": "usd",
          "line_items[0][price_data][unit_amount]": "1000",
          "line_items[0][price_data][recurring][interval]": "month",
          "line_items[0][price_data][product_data][name]": "MeetPad Organization",
          "metadata[organizationId]": "acme",
          "metadata[attempt]": "2",
          "subscription_data[metadata][organizationId]": "acme",
          "subscription_data[trial_end]": String((NOW + 7 * 24 * HOUR) / 1000),
          // What an invoice needs. Stripe takes a tax number for an existing customer only if it may store the business name.
          billing_address_collection: "required",
          "tax_id_collection[enabled]": "true",
          "customer_update[name]": "auto",
          "customer_update[address]": "auto",
          // The price in the page is the price charged, in the same currency.
          "adaptive_pricing[enabled]": "false",
          success_url: "https://acme.meetpad.test/settings/billing?checkout=done",
          cancel_url: "https://acme.meetpad.test/settings/billing",
        },
      },
    ]);
  });

  it("charges against the server's own Stripe product when one is set, so the card shows that product's statement text", async () => {
    const { ctx, sent } = server({ id: "cs_1", url: "https://checkout.stripe.com/cs_1", status: "open" });
    await createSubscriptionCheckout(ctx, checkout({ productId: "prod_meetpad" }));
    expect(sent[0].form).toMatchObject({ "line_items[0][price_data][product]": "prod_meetpad", "line_items[0][price_data][unit_amount]": "1000" });
    // An inline product has no statement text of its own: the account's would show.
    expect(Object.keys(sent[0].form).filter((name) => name.includes("product_data"))).toEqual([]);
  });

  it("charges a year at once: twelve months of the yearly price", async () => {
    const { ctx, sent } = server({ id: "cs_1", url: "https://checkout.stripe.com/cs_1", status: "open" });
    await createSubscriptionCheckout(ctx, checkout({ interval: "yearly" }));
    expect(sent[0].form).toMatchObject({ "line_items[0][price_data][unit_amount]": "9600", "line_items[0][price_data][recurring][interval]": "year" });
  });

  it.each([
    [48 * HOUR + 120_000, true],
    // Stripe would get it with less than 48 hours left, and refuse.
    [48 * HOUR + 1000, false],
    [HOUR, false],
    [-HOUR, false],
  ])("with %i ms of trial left, says when the trial ends: %s", async (left, says) => {
    const { ctx, sent } = server({ id: "cs_1", url: "https://checkout.stripe.com/cs_1", status: "open" });
    await createSubscriptionCheckout(ctx, checkout({ trialEndsAt: NOW + left }));
    expect("subscription_data[trial_end]" in sent[0].form).toBe(says);
  });

  it("fails on a session without an address", async () => {
    const { ctx } = server({ id: "cs_1", url: null, status: "open" });
    await expect(createSubscriptionCheckout(ctx, checkout())).rejects.toThrow(PaymentProviderError);
  });

  it("lists a customer's open Checkouts with the attempt each was opened by", async () => {
    const { ctx, sent } = server({ data: [{ id: "cs_1", url: "u", status: "open", metadata: { attempt: "4" } }, { id: "cs_2", url: "u", status: "open" }], has_more: false });
    expect((await listOpenCheckouts(ctx, "cus_1")).map((s) => [s.id, s.attempt])).toEqual([["cs_1", 4], ["cs_2", 0]]);
    expect(sent[0].path).toBe("/v1/checkout/sessions?customer=cus_1&status=open&limit=100");
  });

  it("reads one Checkout", async () => {
    const { ctx } = server({ id: "cs_1", url: null, status: "complete", subscription: "sub_1", metadata: {} });
    expect(await getCheckoutSession(ctx, "cs_1")).toMatchObject({ status: "complete", url: null });
  });
});

describe("the customer", () => {
  it("is made under the organization's own key, always with the same parameters", async () => {
    const { ctx, sent } = server({ id: "cus_1" });
    expect(await createCustomer(ctx, { organizationId: "acme", name: "Acme", email: "maya@acme.example" })).toBe("cus_1");
    expect(sent).toEqual([
      // Stripe refuses a key that comes back with other parameters: the name and address follow in a call of their own.
      { method: "POST", path: "/v1/customers", key: "billing-customer:acme", form: { "metadata[organizationId]": "acme" } },
      { method: "POST", path: "/v1/customers/cus_1", key: null, form: { name: "Acme", email: "maya@acme.example" } },
    ]);
  });

  it("waits for the same request already running at Stripe, which answers 409", async () => {
    const { ctx, sent } = server({ status: 409, body: { error: { message: "in use" } } }, { id: "cus_1" });
    expect(await createCustomer(ctx, { organizationId: "acme", name: "Acme", email: "maya@acme.example" })).toBe("cus_1");
    expect(sent.map((s) => s.path)).toEqual(["/v1/customers", "/v1/customers", "/v1/customers/cus_1"]);
  });
});

describe("reading a subscription", () => {
  it("reads the seats, the interval and the next date", async () => {
    const { ctx, sent } = server({ data: [SUBSCRIPTION], has_more: false });
    expect(await listSubscriptions(ctx, "cus_1")).toEqual([
      {
        id: "sub_1",
        status: "active",
        customerId: "cus_1",
        organizationId: "acme",
        itemId: "si_1",
        seats: 4,
        interval: "monthly",
        unitPrice: { amount: 1234, currency: "USD" },
        currentPeriodEnd: 1_902_592_000_000,
        cancelAtPeriodEnd: false,
        endedAt: null,
        createdAt: 1_900_000_000_000,
      },
    ]);
    expect(sent[0].path).toBe("/v1/subscriptions?customer=cus_1&status=all&limit=100");
  });

  it("reads the period from the subscription itself, where older API versions have it", async () => {
    const { ctx } = server({ ...SUBSCRIPTION, current_period_end: 1_901_000_000, items: { data: [{ id: "si_1", quantity: 1, price: { recurring: { interval: "year" } } }] } });
    expect(await getSubscription(ctx, "sub_1")).toMatchObject({ currentPeriodEnd: 1_901_000_000_000, interval: "yearly" });
  });

  it("reads what a seat costs each period, in the item's currency", async () => {
    const yearly = { ...SUBSCRIPTION.items.data[0], price: { unit_amount: 9600, currency: "eur", recurring: { interval: "year" } } };
    const { ctx } = server({ ...SUBSCRIPTION, discount: null, discounts: [], items: { data: [yearly] } });
    expect(await getSubscription(ctx, "sub_1")).toMatchObject({ interval: "yearly", unitPrice: { amount: 9600, currency: "EUR" } });
  });

  it.each([
    ["a discount, as older API versions have it", { discount: { id: "di_1", coupon: { percent_off: 20 } } }],
    ["discounts, as newer API versions have them", { discounts: ["di_1"] }],
    ["a discount on the item", { items: { data: [{ ...SUBSCRIPTION.items.data[0], discounts: ["di_1"] }] } }],
    ["a price without a whole unit amount (tiered, or in fractions of a cent)", { items: { data: [{ ...SUBSCRIPTION.items.data[0], price: { unit_amount: null, currency: "usd", recurring: { interval: "month" } } }] } }],
    ["a price without a currency", { items: { data: [{ ...SUBSCRIPTION.items.data[0], price: { unit_amount: 1234, recurring: { interval: "month" } } }] } }],
    ["a price for several months at a time", { items: { data: [{ ...SUBSCRIPTION.items.data[0], price: { unit_amount: 1234, currency: "usd", recurring: { interval: "month", interval_count: 3 } } }] } }],
    ["a price for another period than a month or a year", { items: { data: [{ ...SUBSCRIPTION.items.data[0], price: { unit_amount: 1234, currency: "usd", recurring: { interval: "week" } } }] } }],
  ])("knows no price a seat costs with %s", async (_, over) => {
    const { ctx } = server({ ...SUBSCRIPTION, ...over });
    expect((await getSubscription(ctx, "sub_1")).unitPrice).toBeNull();
  });

  it("reads a cancellation at a set date as ending then", async () => {
    const { ctx } = server({ ...SUBSCRIPTION, cancel_at: 1_901_500_000 });
    expect(await getSubscription(ctx, "sub_1")).toMatchObject({ cancelAtPeriodEnd: true, currentPeriodEnd: 1_901_500_000_000 });
  });

  it("reads every page of a long list", async () => {
    const { ctx, sent } = server({ data: [SUBSCRIPTION], has_more: true }, { data: [{ ...SUBSCRIPTION, id: "sub_2" }], has_more: false });
    expect((await listSubscriptions(ctx, "cus_1")).map((s) => s.id)).toEqual(["sub_1", "sub_2"]);
    expect(sent[1].path).toBe("/v1/subscriptions?customer=cus_1&status=all&limit=100&starting_after=sub_1");
  });
});

describe("a customer's discount", () => {
  it.each([
    ["none", { id: "cus_1", discount: null, discounts: [] }, false],
    ["no field for it at all", { id: "cus_1" }, false],
    ["one, as older API versions have it", { id: "cus_1", discount: { id: "di_1", coupon: { percent_off: 20 } } }, true],
    ["a list, as newer API versions have it", { id: "cus_1", discount: null, discounts: ["di_1"] }, true],
  ])("is read from the customer: %s", async (_, customer, discounted) => {
    const { ctx, sent } = server(customer);
    expect(await customerHasDiscount(ctx, "cus_1")).toBe(discounted);
    expect(sent).toEqual([{ method: "GET", path: "/v1/customers/cus_1", key: null, form: {} }]);
  });
});

describe("seats and the portal", () => {
  it("sets the seats of the subscription's item", async () => {
    const { ctx, sent } = server({ id: "si_1" });
    await setSubscriptionSeats(ctx, "si_1", 5);
    expect(sent).toEqual([{ method: "POST", path: "/v1/subscription_items/si_1", key: null, form: { quantity: "5" } }]);
  });

  it("opens the portal for a customer", async () => {
    const { ctx, sent } = server({ id: "bps_1", url: "https://billing.stripe.com/p/1" });
    expect(await createPortalSession(ctx, { customerId: "cus_1", returnUrl: "https://acme.meetpad.test/settings/billing" })).toBe("https://billing.stripe.com/p/1");
    expect(sent[0]).toMatchObject({ path: "/v1/billing_portal/sessions", form: { customer: "cus_1", return_url: "https://acme.meetpad.test/settings/billing" } });
  });
});

describe("when Stripe doesn't answer", () => {
  it.each([
    ["refused", new Error("connect ECONNREFUSED"), true, undefined],
    ["timed out", new DOMException("The operation was aborted due to timeout", "TimeoutError"), true, undefined],
    ["500", { status: 500, body: { error: { message: "boom" } } }, true, 500],
    ["a bad key", { status: 401, body: { error: { message: "Invalid API Key" } } }, false, 401],
  ] as const)("%s is a provider error", async (_name, answer, retryable, status) => {
    const { ctx } = server(answer);
    const failure = await listSubscriptions(ctx, "cus_1").catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(PaymentProviderError);
    expect(failure).toMatchObject({ retryable, status });
  });

  it("a time limit that runs out in the middle of the answer is one too", async () => {
    const body = new ReadableStream({ pull: (c) => c.error(new DOMException("timeout", "TimeoutError")) });
    const ctx = { secretKey: "sk_test_x", fetch: async () => new Response(body) };
    await expect(getSubscription(ctx, "sub_1")).rejects.toMatchObject({ name: "PaymentProviderError", retryable: true });
  });

  it("an answer that isn't Stripe's (a proxy's page with 200) is one too", async () => {
    const ctx = { secretKey: "sk_test_x", fetch: async () => new Response("<html>") };
    await expect(listSubscriptions(ctx, "cus_1")).rejects.toThrow(PaymentProviderError);
  });
});
