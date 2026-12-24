import { signStripePayload } from "@/lib/payments/stripe";

/**
 * An in-memory Stripe for the payment tests: the Checkout Session, expire and refund endpoints
 * the adapter uses, plus helpers that "pay" a session and build the signed webhook Stripe would
 * send. The E2E suite serves it over HTTP (tests/e2e/fake-stripe-server.ts).
 *
 * For MeetPad's own subscriptions (ADR-0024) it also keeps customers and subscriptions: paying a
 * Checkout in subscription mode starts one. As at Stripe, an idempotency key that comes back with
 * other parameters is refused there, and a subscription Checkout needs a customer that exists.
 */

export type FakeSession = {
  id: string;
  url: string;
  status: "open" | "complete" | "expired";
  payment_status: "paid" | "unpaid";
  payment_intent: string | null;
  amount_total: number;
  currency: string;
  customer_email: string;
  /** The line item's name (the event type's title). */
  description: string;
  success_url: string;
  cancel_url: string;
  metadata: Record<string, string>;
  expires_at: number;
  mode: "payment" | "subscription";
  /** Subscription mode: who pays, for what, and the subscription once it is paid. */
  customer: string | null;
  subscription: string | null;
  buys?: { quantity: number; unitAmount: number; currency: string; interval: "month" | "year"; trialEnd: number | null; metadata: Record<string, string> };
};

export type FakeCustomer = {
  id: string;
  name: string;
  email: string;
  metadata: Record<string, string>;
  /** A discount on every invoice of the customer's, as older API versions have it; set by a test. */
  discount: { id: string; coupon: { percent_off: number } } | null;
};

export type FakeSubscription = {
  id: string;
  object: "subscription";
  status: string;
  customer: string;
  metadata: Record<string, string>;
  created: number;
  cancel_at_period_end: boolean;
  cancel_at: number | null;
  ended_at: number | null;
  /** Ids of the discounts on it; set by a test to give it one. */
  discounts: string[];
  items: { data: { id: string; quantity: number; current_period_end: number; price: { unit_amount: number | null; currency: string; recurring: { interval: "month" | "year" } } }[] };
};

/** `name[key]` fields of a form as an object. */
const nested = (form: URLSearchParams, name: string): Record<string, string> =>
  Object.fromEntries([...form].flatMap(([key, value]) => (key.startsWith(`${name}[`) && key.indexOf("]", name.length) === key.length - 1 ? [[key.slice(name.length + 1, -1), value]] : [])));

export function createFakeStripe(options: { checkoutBase?: string; portalBase?: string; webhookSecret?: string; /** Signs the events about subscriptions, whose endpoint is another; default `webhookSecret`. */ billingWebhookSecret?: string; idPrefix?: string } = {}) {
  const sessions = new Map<string, FakeSession>();
  const customers = new Map<string, FakeCustomer>();
  const subscriptions = new Map<string, FakeSubscription>();
  const portals: { customer: string; return_url: string }[] = [];
  /** What each idempotency key was first sent with, and its answer. */
  const answered = new Map<string, { request: string; body: unknown }>();
  const refunds: { payment_intent: string; amount: number; idempotencyKey: string | null }[] = [];
  const byKey = new Map<string, string>();
  let failNext: { status: number; message: string } | null = null;
  let n = 0;
  let lastForm: URLSearchParams | null = null;
  const secret = options.webhookSecret ?? "whsec_fake";
  const billingSecret = options.billingWebhookSecret ?? secret;
  const portalBase = options.portalBase ?? "https://billing.stripe.test/portal";
  const checkoutBase = options.checkoutBase ?? "https://checkout.stripe.test/pay";
  /** Keeps session ids unique across restarts of a long-lived fake whose database outlives it. */
  const idPrefix = options.idPrefix ?? "";

  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const missing = (what: string) => reply(404, { error: { message: `No such ${what}` } });

  /** Runs `make` once per idempotency key, and refuses the key with other parameters, as Stripe does. */
  function once(key: string | null, request: string, make: () => unknown): Response {
    const before = key === null ? undefined : answered.get(key);
    if (before && before.request !== request) {
      return reply(400, { error: { type: "idempotency_error", message: "Keys for idempotent requests can only be used with the same parameters they were first used with." } });
    }
    const body = before ? before.body : make();
    if (key !== null && !before) answered.set(key, { request, body: structuredClone(body) });
    return reply(200, body);
  }

  /** The endpoints of customers, subscriptions and the portal; null for any other. */
  function handleBilling(method: string, path: string, query: URLSearchParams, form: URLSearchParams, key: string | null): Response | null {
    if (method === "POST" && path === "/v1/customers") {
      return once(key, `${path} ${form}`, () => {
        const customer: FakeCustomer = { id: `cus_${idPrefix}${++n}`, name: form.get("name") ?? "", email: form.get("email") ?? "", metadata: nested(form, "metadata"), discount: null };
        customers.set(customer.id, customer);
        return customer;
      });
    }
    const customerPath = /^\/v1\/customers\/([^/]+)$/.exec(path);
    if (customerPath) {
      const customer = customers.get(customerPath[1]);
      if (!customer) return missing("customer");
      if (method === "POST") Object.assign(customer, { name: form.get("name") ?? customer.name, email: form.get("email") ?? customer.email });
      return reply(200, customer);
    }
    if (method === "POST" && path === "/v1/checkout/sessions" && form.get("mode") === "subscription") {
      const customer = customers.get(form.get("customer") ?? "");
      if (!customer) return reply(400, { error: { message: "No such customer" } });
      const trialEnd = form.has("subscription_data[trial_end]") ? Number(form.get("subscription_data[trial_end]")) : null;
      return once(key, `${path} ${form}`, () => {
        const id = `cs_test_${idPrefix}${++n}`;
        const quantity = Number(form.get("line_items[0][quantity]"));
        const unitAmount = Number(form.get("line_items[0][price_data][unit_amount]"));
        const session: FakeSession = {
          id,
          url: `${checkoutBase}/${id}`,
          status: "open",
          payment_status: "unpaid",
          payment_intent: null,
          amount_total: quantity * unitAmount,
          currency: form.get("line_items[0][price_data][currency]") ?? "",
          customer_email: customer.email,
          description: form.get("line_items[0][price_data][product_data][name]") ?? "",
          success_url: form.get("success_url") ?? "",
          cancel_url: form.get("cancel_url") ?? "",
          metadata: nested(form, "metadata"),
          expires_at: Math.floor(Date.now() / 1000) + 86_400,
          mode: "subscription",
          customer: customer.id,
          subscription: null,
          buys: {
            quantity,
            unitAmount,
            currency: form.get("line_items[0][price_data][currency]") ?? "",
            interval: form.get("line_items[0][price_data][recurring][interval]") === "year" ? "year" : "month",
            trialEnd,
            metadata: nested(form, "subscription_data[metadata]"),
          },
        };
        sessions.set(id, session);
        return session;
      });
    }
    if (method === "GET" && path === "/v1/checkout/sessions") {
      const data = [...sessions.values()].filter((s) => s.customer === query.get("customer") && (!query.has("status") || s.status === query.get("status")));
      return reply(200, { object: "list", data: data.toReversed(), has_more: false });
    }
    if (method === "GET" && path === "/v1/subscriptions") {
      const status = query.get("status");
      const data = [...subscriptions.values()].filter((s) => s.customer === query.get("customer") && (status === "all" || s.status !== "canceled"));
      return reply(200, { object: "list", data: data.toReversed(), has_more: false });
    }
    const subscriptionPath = /^\/v1\/subscriptions\/([^/]+)$/.exec(path);
    if (subscriptionPath && method === "GET") {
      const subscription = subscriptions.get(subscriptionPath[1]);
      return subscription ? reply(200, subscription) : missing("subscription");
    }
    const itemPath = /^\/v1\/subscription_items\/([^/]+)$/.exec(path);
    if (itemPath && method === "POST") {
      const item = [...subscriptions.values()].flatMap((s) => s.items.data).find((i) => i.id === itemPath[1]);
      if (!item) return missing("subscription_item");
      item.quantity = Number(form.get("quantity"));
      return reply(200, item);
    }
    if (path === "/v1/billing_portal/sessions" && method === "POST") {
      const customer = form.get("customer") ?? "";
      if (!customers.has(customer)) return reply(400, { error: { message: "No such customer" } });
      portals.push({ customer, return_url: form.get("return_url") ?? "" });
      return reply(200, { id: `bps_${portals.length}`, url: `${portalBase}/${portals.length}` });
    }
    return null;
  }

  /** A subscription as Stripe would have it, without the Checkout that bought it. */
  function subscribe(customer: string, over: { status?: string; quantity?: number; unitAmount?: number; currency?: string; interval?: "month" | "year"; periodEnd?: number; metadata?: Record<string, string>; created?: number } = {}): FakeSubscription {
    const id = `sub_${idPrefix}${++n}`;
    const interval = over.interval ?? "month";
    const subscription: FakeSubscription = {
      id,
      object: "subscription",
      status: over.status ?? "active",
      customer,
      metadata: over.metadata ?? {},
      created: over.created ?? Math.floor(Date.now() / 1000),
      cancel_at_period_end: false,
      cancel_at: null,
      ended_at: null,
      discounts: [],
      items: {
        data: [
          {
            id: `si_${idPrefix}${++n}`,
            quantity: over.quantity ?? 1,
            current_period_end: over.periodEnd ?? Math.floor(Date.now() / 1000) + (interval === "year" ? 365 : 30) * 86_400,
            price: { unit_amount: over.unitAmount ?? 1000, currency: over.currency ?? "usd", recurring: { interval } },
          },
        ],
      },
    };
    subscriptions.set(id, subscription);
    return subscription;
  }

  async function handle(url: string, init?: RequestInit): Promise<Response> {
    if (!/^Bearer (sk|rk)_test_/.test(new Headers(init?.headers).get("authorization") ?? "")) {
      return reply(401, { error: { message: "Invalid API Key provided" } });
    }
    if (failNext) {
      const f = failNext;
      failNext = null;
      return reply(f.status, { error: { message: f.message } });
    }
    const { pathname: path, searchParams } = new URL(url);
    const form = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
    const idempotencyKey = new Headers(init?.headers).get("idempotency-key");
    if (init?.method === "POST") lastForm = form;
    const billing = handleBilling(init?.method ?? "GET", path, searchParams, form, idempotencyKey);
    if (billing) return billing;
    if (path === "/v1/checkout/sessions" && init?.method === "POST") {
      if (idempotencyKey && byKey.has(idempotencyKey)) return reply(200, sessions.get(byKey.get(idempotencyKey)!));
      const id = `cs_test_${idPrefix}${++n}`;
      const session: FakeSession = {
        id,
        url: `${checkoutBase}/${id}`,
        status: "open",
        payment_status: "unpaid",
        payment_intent: null,
        amount_total: Number(form.get("line_items[0][price_data][unit_amount]")),
        currency: form.get("line_items[0][price_data][currency]") ?? "",
        customer_email: form.get("customer_email") ?? "",
        description: form.get("line_items[0][price_data][product_data][name]") ?? "",
        success_url: form.get("success_url") ?? "",
        cancel_url: form.get("cancel_url") ?? "",
        metadata: { bookingUid: form.get("metadata[bookingUid]") ?? "", paymentId: form.get("metadata[paymentId]") ?? "" },
        expires_at: Number(form.get("expires_at")),
        mode: "payment",
        customer: null,
        subscription: null,
      };
      sessions.set(id, session);
      if (idempotencyKey) byKey.set(idempotencyKey, id);
      return reply(200, session);
    }
    const get = /^\/v1\/checkout\/sessions\/([^/]+)$/.exec(path);
    if (get) {
      const session = sessions.get(decodeURIComponent(get[1]));
      return session ? reply(200, session) : reply(404, { error: { message: "No such checkout.session" } });
    }
    const expire = /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/.exec(path);
    if (expire) {
      const session = sessions.get(decodeURIComponent(expire[1]));
      if (!session) return reply(404, { error: { message: "No such checkout.session" } });
      if (session.status !== "open") return reply(400, { error: { message: 'Only Checkout Sessions with a status in ["open"] can be expired.' } });
      session.status = "expired";
      return reply(200, session);
    }
    if (path === "/v1/refunds" && init?.method === "POST") {
      if (idempotencyKey && refunds.some((r) => r.idempotencyKey === idempotencyKey)) return reply(200, { id: "re_dup", status: "succeeded" });
      refunds.push({ payment_intent: form.get("payment_intent") ?? "", amount: Number(form.get("amount")), idempotencyKey });
      return reply(200, { id: `re_${refunds.length}`, status: "succeeded" });
    }
    return reply(404, { error: { message: `Unrecognized request URL (${path})` } });
  }

  /** Builds the signed webhook request body and headers for an event about a session. */
  function webhook(type: string, object: unknown, now = Date.now(), signWith = secret) {
    const body = JSON.stringify({ id: `evt_${++n}`, object: "event", type, data: { object } });
    return { body, headers: new Headers({ "stripe-signature": signStripePayload(body, signWith, now), "content-type": "application/json" }) };
  }

  return {
    secret,
    sessions,
    refunds,
    customers,
    subscriptions,
    /** The portal sessions opened so far. */
    portals,
    subscribe,
    fetch: (url: string, init?: RequestInit) => handle(url, init),
    /** The form of the last POST, to check what was sent. */
    get lastForm() {
      return lastForm;
    },
    /** The next API call answers with this error. */
    failNext(status: number, message = "Something went wrong") {
      failNext = { status, message };
    },
    /** The booker completes the checkout; returns the `checkout.session.completed` webhook. */
    pay(sessionId: string, now = Date.now()) {
      const session = sessions.get(sessionId);
      if (!session) throw new Error(`no session ${sessionId}`);
      session.status = "complete";
      session.payment_status = "paid";
      if (session.buys) {
        const { trialEnd, ...bought } = session.buys;
        session.subscription = subscribe(session.customer!, { ...bought, status: trialEnd ? "trialing" : "active", periodEnd: trialEnd ?? undefined, created: Math.floor(now / 1000) }).id;
        return webhook("checkout.session.completed", session, now, billingSecret);
      }
      session.payment_intent = `pi_${sessionId}`;
      return webhook("checkout.session.completed", session, now);
    },
    /** Stripe expired the session; returns the `checkout.session.expired` webhook. */
    expire(sessionId: string, now = Date.now()) {
      const session = sessions.get(sessionId)!;
      session.status = "expired";
      return webhook("checkout.session.expired", session, now);
    },
    /** Stripe ended the subscription; returns the `customer.subscription.deleted` webhook. */
    end(subscriptionId: string, now = Date.now()) {
      const subscription = subscriptions.get(subscriptionId)!;
      Object.assign(subscription, { status: "canceled", ended_at: Math.floor(now / 1000) });
      return webhook("customer.subscription.deleted", subscription, now, billingSecret);
    },
    /** Cancelled in the portal: it runs until the period ends. Returns the `customer.subscription.updated` webhook. */
    cancel(subscriptionId: string, now = Date.now()) {
      const subscription = subscriptions.get(subscriptionId)!;
      subscription.cancel_at_period_end = true;
      return webhook("customer.subscription.updated", subscription, now, billingSecret);
    },
    webhook,
  };
}

export type FakeStripe = ReturnType<typeof createFakeStripe>;
