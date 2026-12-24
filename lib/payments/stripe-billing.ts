import { call } from "./stripe";
import { type PaymentContext, PaymentProviderError } from "./types";

/**
 * The Stripe calls behind MeetPad's own subscriptions (ADR-0024): a customer per organization, a
 * subscription Checkout, the customer portal and the seats. Apart from the booking payments in
 * stripe.ts, which run on an organization's own Stripe account; only the HTTP call is shared.
 */

export type BillingInterval = "monthly" | "yearly";

/** A subscription as MeetPad reads it. Times are epoch ms. */
export type Subscription = {
  id: string;
  /** Stripe's word: active, trialing, past_due, unpaid, canceled, incomplete, incomplete_expired, paused. */
  status: string;
  customerId: string;
  /** Who it was bought for, from the metadata Checkout puts on it. */
  organizationId: string | null;
  itemId: string | null;
  seats: number | null;
  interval: BillingInterval | null;
  /**
   * What a seat costs each `interval` (minor units, currency in capitals), as the subscription's item
   * bills it. Null where that isn't what is paid or isn't known: a discount on the subscription or the
   * item, a price without a whole unit amount (tiered, fractions of a cent), or a period other than
   * one month or one year.
   */
  unitPrice: { amount: number; currency: string } | null;
  /** When the next payment is due, or the plan ends when `cancelAtPeriodEnd`. */
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
  endedAt: number | null;
  createdAt: number;
};

export type CheckoutSession = { id: string; url: string | null; status: "open" | "complete" | "expired"; /** Which start opened it. */ attempt: number };

type Ref = string | { id: string };
type RawSession = { id: string; url?: string | null; status?: CheckoutSession["status"] | null; metadata?: Record<string, string> | null };
type RawSubscription = {
  id: string;
  status: string;
  customer: Ref;
  metadata?: Record<string, string> | null;
  created: number;
  cancel_at_period_end?: boolean;
  cancel_at?: number | null;
  ended_at?: number | null;
  current_period_end?: number | null;
  /** Older API versions name one discount, newer ones list them (ids, or objects when expanded). */
  discount?: unknown;
  discounts?: unknown[] | null;
  items: { data: RawItem[] };
};
type RawItem = {
  id: string;
  quantity?: number;
  current_period_end?: number | null;
  discounts?: unknown[] | null;
  price?: { unit_amount?: number | null; currency?: string | null; recurring?: { interval?: string; interval_count?: number | null } | null };
};
type List<T> = { data: T[]; has_more?: boolean };

const ms = (seconds: number | null | undefined): number | null => (typeof seconds === "number" ? seconds * 1000 : null);
const idOf = (ref: Ref): string => (typeof ref === "string" ? ref : ref.id);
const INTERVALS: Record<string, BillingInterval> = { month: "monthly", year: "yearly" };

/** What a seat costs each period, where the price alone says what is paid. */
function unitPriceOf(raw: RawSubscription, item: RawItem | undefined): Subscription["unitPrice"] {
  const discounted = (raw.discount !== undefined && raw.discount !== null) || (raw.discounts?.length ?? 0) > 0 || (item?.discounts?.length ?? 0) > 0;
  const price = item?.price;
  const amount = price?.unit_amount;
  const everyOne = (price?.recurring?.interval_count ?? 1) === 1 && INTERVALS[price?.recurring?.interval ?? ""] !== undefined;
  if (discounted || !everyOne || typeof amount !== "number" || !Number.isInteger(amount) || amount < 0 || !price?.currency) return null;
  return { amount, currency: price.currency.toUpperCase() };
}

function readSubscription(raw: RawSubscription): Subscription {
  const item = raw.items.data[0];
  const cancelAt = ms(raw.cancel_at);
  return {
    id: raw.id,
    status: raw.status,
    customerId: idOf(raw.customer),
    organizationId: raw.metadata?.organizationId ?? null,
    itemId: item?.id ?? null,
    seats: item?.quantity ?? null,
    interval: INTERVALS[item?.price?.recurring?.interval ?? ""] ?? null,
    unitPrice: unitPriceOf(raw, item),
    // Newer API versions have the period on the item, older ones on the subscription: the account's
    // version decides. A cancellation set for a date of its own ends there.
    currentPeriodEnd: cancelAt ?? ms(item?.current_period_end ?? raw.current_period_end),
    cancelAtPeriodEnd: Boolean(raw.cancel_at_period_end) || cancelAt !== null,
    endedAt: ms(raw.ended_at),
    createdAt: raw.created * 1000,
  };
}

const readSession = (raw: RawSession): CheckoutSession => ({
  id: raw.id,
  url: raw.url ?? null,
  status: raw.status ?? "open",
  attempt: Number(raw.metadata?.attempt) || 0,
});

/** Every row of a Stripe list, page by page. */
async function listAll<T extends { id: string }>(ctx: PaymentContext, path: string): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const last = rows.at(-1);
    const page = await call<List<T>>(ctx, "GET", last ? `${path}&starting_after=${encodeURIComponent(last.id)}` : path);
    rows.push(...page.data);
    if (!page.has_more || page.data.length === 0) return rows;
  }
}

const CONFLICT_RETRIES = 4;
const wait = (delay: number) => new Promise<void>((resolve) => setTimeout(resolve, delay));

/**
 * The organization's customer, with its name and address. The idempotency key makes two requests at
 * once (or one after a crash) get the same customer. It goes with the same parameters every time,
 * because Stripe refuses a key that comes back with others, so the name and address follow in a
 * second call. While the first of two requests still runs, Stripe answers the second with 409.
 */
export async function createCustomer(
  ctx: PaymentContext & { sleep?: (ms: number) => Promise<void> },
  input: { organizationId: string; name: string; email: string },
): Promise<string> {
  let id: string | undefined;
  for (let attempt = 1; id === undefined; attempt++) {
    try {
      id = (await call<{ id: string }>(ctx, "POST", "/v1/customers", { "metadata[organizationId]": input.organizationId }, `billing-customer:${input.organizationId}`)).id;
    } catch (error) {
      if (!(error instanceof PaymentProviderError) || error.status !== 409 || attempt > CONFLICT_RETRIES) throw error;
      await (ctx.sleep ?? wait)(250 * attempt);
    }
  }
  await call(ctx, "POST", `/v1/customers/${encodeURIComponent(id)}`, { name: input.name, email: input.email });
  return id;
}

export type SubscriptionCheckoutInput = {
  organizationId: string;
  /** Counts the starts; with the organization it is the idempotency key. */
  attempt: number;
  customerId: string;
  productName: string;
  /** The server's own product (BILLING_STRIPE_PRODUCT), whose statement text cards show; unset, one is made inline with `productName`. */
  productId?: string;
  currency: string;
  seats: number;
  interval: BillingInterval;
  /** Minor units per seat per month; `yearlyPrice` is charged twelve months at once. */
  monthlyPrice: number;
  yearlyPrice: number;
  trialEndsAt: number;
  /** Where Back leads; a finished Checkout returns there with `?checkout=done`. */
  returnUrl: string;
  now: number;
};

/** Stripe takes a trial end only more than 48 hours ahead; the minute is for the request's own way there. */
const MIN_TRIAL_LEFT_MS = 48 * 3_600_000 + 60_000;

/** Whether a Checkout opened now charges only when the trial ends; otherwise it charges at once. */
export const keepsTrial = (trialEndsAt: number, now: number): boolean => trialEndsAt - now > MIN_TRIAL_LEFT_MS;

export async function createSubscriptionCheckout(ctx: PaymentContext, input: SubscriptionCheckoutInput): Promise<CheckoutSession & { url: string }> {
  const yearly = input.interval === "yearly";
  const session = readSession(
    await call<RawSession>(
      ctx,
      "POST",
      "/v1/checkout/sessions",
      {
        mode: "subscription",
        customer: input.customerId,
        client_reference_id: input.organizationId,
        "line_items[0][quantity]": input.seats,
        "line_items[0][price_data][currency]": input.currency.toLowerCase(),
        "line_items[0][price_data][unit_amount]": yearly ? input.yearlyPrice * 12 : input.monthlyPrice,
        "line_items[0][price_data][recurring][interval]": yearly ? "year" : "month",
        ...(input.productId
          ? { "line_items[0][price_data][product]": input.productId }
          : { "line_items[0][price_data][product_data][name]": input.productName }),
        "metadata[organizationId]": input.organizationId,
        "metadata[attempt]": input.attempt,
        "subscription_data[metadata][organizationId]": input.organizationId,
        "subscription_data[trial_end]": keepsTrial(input.trialEndsAt, input.now) ? Math.floor(input.trialEndsAt / 1000) : undefined,
        // An invoice needs the address, and a business its tax number. Both are kept on the customer, with
        // the business name: Stripe takes no tax number for an existing customer without that.
        billing_address_collection: "required",
        "tax_id_collection[enabled]": "true",
        "customer_update[name]": "auto",
        "customer_update[address]": "auto",
        // Stripe would otherwise offer the customer's own currency, with a fee on top of the price shown here.
        "adaptive_pricing[enabled]": "false",
        success_url: `${input.returnUrl}?checkout=done`,
        cancel_url: input.returnUrl,
      },
      `billing-checkout:${input.organizationId}:${input.attempt}`,
    ),
  );
  if (!session.url) throw new PaymentProviderError("Stripe: the checkout session has no URL", false);
  return { ...session, url: session.url };
}

export async function getCheckoutSession(ctx: PaymentContext, sessionId: string): Promise<CheckoutSession> {
  return readSession(await call<RawSession>(ctx, "GET", `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`));
}

/** The customer's Checkouts that can still be paid. */
export async function listOpenCheckouts(ctx: PaymentContext, customerId: string): Promise<CheckoutSession[]> {
  return (await listAll<RawSession>(ctx, `/v1/checkout/sessions?customer=${encodeURIComponent(customerId)}&status=open&limit=100`)).map(readSession);
}

export async function getSubscription(ctx: PaymentContext, subscriptionId: string): Promise<Subscription> {
  return readSubscription(await call<RawSubscription>(ctx, "GET", `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`));
}

/** Every subscription the customer ever had, cancelled ones included. */
export async function listSubscriptions(ctx: PaymentContext, customerId: string): Promise<Subscription[]> {
  return (await listAll<RawSubscription>(ctx, `/v1/subscriptions?customer=${encodeURIComponent(customerId)}&status=all&limit=100`)).map(readSubscription);
}

/**
 * Whether the customer has a discount of its own, which Stripe takes off every invoice of theirs and
 * the subscription doesn't show: then no subscription's price says what is paid.
 */
export async function customerHasDiscount(ctx: PaymentContext, customerId: string): Promise<boolean> {
  const customer = await call<{ discount?: unknown; discounts?: unknown[] | null }>(ctx, "GET", `/v1/customers/${encodeURIComponent(customerId)}`);
  return (customer.discount !== undefined && customer.discount !== null) || (customer.discounts?.length ?? 0) > 0;
}

/** Sets how many seats are billed: a total, so sending it twice changes nothing. */
export async function setSubscriptionSeats(ctx: PaymentContext, itemId: string, seats: number): Promise<void> {
  await call(ctx, "POST", `/v1/subscription_items/${encodeURIComponent(itemId)}`, { quantity: seats });
}

/** Stripe's own page for cards, invoices and cancelling. */
export async function createPortalSession(ctx: PaymentContext, input: { customerId: string; returnUrl: string }): Promise<string> {
  const session = await call<{ url?: string | null }>(ctx, "POST", "/v1/billing_portal/sessions", { customer: input.customerId, return_url: input.returnUrl });
  if (!session.url) throw new PaymentProviderError("Stripe: the portal session has no URL", false);
  return session.url;
}
