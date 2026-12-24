import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database, Tx } from "@/db/client";
import { hostedAccount, type HostedAccountRow, organization } from "@/db/schema";
import { recordAudit } from "@/features/audit/server/record";
import { forgetHosted } from "@/features/hosted/server/account";
import { recordFunnel } from "@/features/hosted/server/funnel";
import { isPaying } from "@/features/hosted/state";
import { paymentFetch } from "@/features/payments/server/config";
import { usedSeats } from "@/lib/entitlements";
import { getEnv } from "@/lib/env";
import type { Billing } from "@/lib/env-hosted";
import type { FetchLike } from "@/lib/integrations/types";
import { errorSummary, logger } from "@/lib/logger";
import { stripe } from "@/lib/payments/stripe";
import {
  type BillingInterval,
  createCustomer,
  createPortalSession,
  createSubscriptionCheckout,
  customerHasDiscount,
  getCheckoutSession,
  getSubscription,
  listOpenCheckouts,
  listSubscriptions,
  type Subscription,
} from "@/lib/payments/stripe-billing";
import { type PaymentContext, PaymentProviderError } from "@/lib/payments/types";
import { billableSeats, isCollectable, PLAN_PRODUCT_NAME } from "../plan";

/**
 * What a self-serve organization pays MeetPad (ADR-0024). Stripe holds the truth; `hosted_account`
 * keeps the subscription as last read from it. Nothing here is ever written from an event or a
 * form: every path (the webhook, the return from Checkout, the seats job, a second start) asks
 * Stripe and stores the answer, so a path that is missed, repeated or late changes nothing.
 *
 * No database lock is held while Stripe is asked. What two requests at once need from each other is
 * settled by counters in the row: `checkout_attempt` for Checkouts, the row's version for syncs.
 *
 * `db` is the app's connection working as the organization, or the owner's.
 */

export type BillingErrorCode =
  /** Nothing can be bought here: no keys, or the organization did not sign itself up. */
  | "off"
  /** A subscription exists already; it is changed in the portal. */
  | "subscribed"
  /** Stripe refused, failed or took too long: worth another try. */
  | "unavailable";

export class BillingError extends Error {
  constructor(
    readonly code: BillingErrorCode,
    options?: ErrorOptions,
  ) {
    super(`Billing: ${code}`, options);
    this.name = "BillingError";
  }
}

export type BillingDeps = {
  billing: Billing;
  /** Must have a time limit (`paymentFetch`). */
  fetch: FetchLike;
  now: () => number;
  /** Replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
};

export const billingDeps = (env: { billing: Billing } = getEnv()): BillingDeps => ({ billing: env.billing, fetch: paymentFetch, now: Date.now });

const pause = (deps: BillingDeps, ms: number) => (deps.sleep ? deps.sleep(ms) : new Promise<void>((resolve) => setTimeout(resolve, ms)));

function contextOf(deps: BillingDeps): PaymentContext & Pick<BillingDeps, "sleep"> {
  if (!deps.billing.stripe) throw new BillingError("off");
  return { secretKey: deps.billing.stripe.secretKey, apiBase: deps.billing.stripe.apiBase, fetch: deps.fetch, sleep: deps.sleep };
}

/** Runs `work` for a person: whatever goes wrong at Stripe is `unavailable`, and logged. */
async function asked<T>(organizationId: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof PaymentProviderError)) throw error;
    logger.warn("billing.stripe_failed", { organizationId, status: error.status, message: error.message });
    throw new BillingError("unavailable", { cause: error });
  }
}

/** Sets the transaction's organization, so the audit log and column defaults belong to it on the owner's connection too. */
const actAs = (tx: Tx, organizationId: string) => tx.execute(sql`SELECT set_config('app.organization_id', ${organizationId}, true)`);

/** The row and its version: PostgreSQL's id of the transaction that last wrote it. */
async function readAccount(db: Database, organizationId: string): Promise<{ account: HostedAccountRow; version: string }> {
  const [row] = await db
    .select({ account: hostedAccount, version: sql<string>`${hostedAccount}.xmin::text` })
    .from(hostedAccount)
    .where(eq(hostedAccount.organizationId, organizationId));
  if (!row) throw new BillingError("off");
  return row;
}

/* Checkout */

/** How long a start waits for a newer one to open its Checkout (about 10 seconds). */
const JOIN_TRIES = 40;
const JOIN_WAIT_MS = 250;

/**
 * Opens a Checkout for the organization's subscription and returns its address. At most one can be
 * paid at any time:
 *
 * 1. The customer, once per organization (`createCustomer`'s idempotency key).
 * 2. The start takes the next number. The newest start is the one that counts.
 * 3. Every open Checkout of an older start is closed. From here on only a newer start can open one.
 * 4. Only then are the subscriptions read: a Checkout paid until step 3 shows up here, also when its
 *    webhook never came. It is stored, and this start is refused.
 * 5. The new Checkout is opened and stored, if no newer start has taken a number since.
 *
 * Two at once: the older one's step 5 finds the newer number. Its address was never handed out; it
 * closes its own Checkout and returns the newer one's. Step 3 spares newer Checkouts by their number.
 *
 * Dying in between: after 1, the same key returns the same customer (Stripe keeps keys for a day; a
 * customer left behind after that is empty and never charged). After 2, a number is skipped. After 5 but
 * before it is stored, an open Checkout is left whose address nobody has; the next start closes it, as
 * step 3 asks Stripe for them rather than the row. Running twice closes the first Checkout and opens another.
 */
export function startCheckout(
  db: Database,
  organizationId: string,
  input: { interval: BillingInterval; email: string; returnUrl: string },
  deps: BillingDeps,
): Promise<{ url: string }> {
  return asked(organizationId, async () => {
    const ctx = contextOf(deps);
    const { account } = await readAccount(db, organizationId);
    const customerId = account.customerId ?? (await addCustomer(db, ctx, organizationId, input.email));
    const attempt = await takeNumber(db, organizationId, input.interval);
    for (const session of await listOpenCheckouts(ctx, customerId)) {
      // Refused when it was paid or expired by now; the subscriptions tell which.
      if (session.attempt < attempt) await stripe.expireCheckout(ctx, session.id);
    }
    if ((await listSubscriptions(ctx, customerId)).some((s) => isCollectable(s.status))) {
      await syncAccount(db, organizationId, deps);
      throw new BillingError("subscribed");
    }
    const session = await createSubscriptionCheckout(ctx, {
      organizationId,
      attempt,
      customerId,
      productName: PLAN_PRODUCT_NAME,
      productId: deps.billing.stripe?.productId,
      currency: deps.billing.currency,
      seats: billableSeats(await usedSeats(db, organizationId), deps.billing.minSeats),
      interval: input.interval,
      monthlyPrice: deps.billing.monthlyPrice,
      yearlyPrice: deps.billing.yearlyPrice,
      trialEndsAt: account.trialEndsAt.getTime(),
      returnUrl: input.returnUrl,
      now: deps.now(),
    });
    const stored = await db
      .update(hostedAccount)
      .set({ checkoutSessionId: session.id })
      .where(and(eq(hostedAccount.organizationId, organizationId), eq(hostedAccount.checkoutAttempt, attempt)))
      .returning({ id: hostedAccount.id });
    if (stored.length > 0) return { url: session.url };
    await stripe.expireCheckout(ctx, session.id);
    return joinNewer(db, ctx, organizationId, deps);
  });
}

async function addCustomer(db: Database, ctx: ReturnType<typeof contextOf>, organizationId: string, email: string): Promise<string> {
  const [org] = await db.select({ name: organization.name }).from(organization).where(eq(organization.id, organizationId));
  const customerId = await createCustomer(ctx, { organizationId, name: org?.name ?? organizationId, email });
  await db
    .update(hostedAccount)
    .set({ customerId })
    .where(and(eq(hostedAccount.organizationId, organizationId), isNull(hostedAccount.customerId)));
  // Another start's, if it stored one first.
  return (await readAccount(db, organizationId)).account.customerId ?? customerId;
}

/** Counts this start, with the interval it asks for: the page offers it again if nothing is paid. */
async function takeNumber(db: Database, organizationId: string, interval: BillingInterval): Promise<number> {
  const [row] = await db
    .update(hostedAccount)
    .set({ checkoutAttempt: sql`${hostedAccount.checkoutAttempt} + 1`, checkoutSessionId: null, interval })
    .where(eq(hostedAccount.organizationId, organizationId))
    .returning({ attempt: hostedAccount.checkoutAttempt });
  if (!row) throw new BillingError("off");
  return row.attempt;
}

/** The Checkout of the newest start, once it is open. */
async function joinNewer(db: Database, ctx: PaymentContext, organizationId: string, deps: BillingDeps): Promise<{ url: string }> {
  for (let i = 0; i < JOIN_TRIES; i++) {
    const { account } = await readAccount(db, organizationId);
    if (isCollectable(account.subscriptionStatus)) throw new BillingError("subscribed");
    if (account.checkoutSessionId) {
      const session = await getCheckoutSession(ctx, account.checkoutSessionId);
      if (session.status === "open" && session.url) return { url: session.url };
    }
    await pause(deps, JOIN_WAIT_MS);
  }
  throw new BillingError("unavailable");
}

/** Stripe's page for the card, the invoices and cancelling. */
export function openPortal(db: Database, organizationId: string, input: { returnUrl: string }, deps: BillingDeps): Promise<{ url: string }> {
  return asked(organizationId, async () => {
    const ctx = contextOf(deps);
    const { account } = await readAccount(db, organizationId);
    if (!account.customerId) throw new BillingError("off");
    return { url: await createPortalSession(ctx, { customerId: account.customerId, returnUrl: input.returnUrl }) };
  });
}

/* What Stripe says */

/** 0 pays, 1 could pay again, 2 is over. */
const rank = (s: Subscription) => (isPaying(s.status) ? 0 : isCollectable(s.status) ? 1 : 2);

/**
 * The subscription that counts among all the customer ever had: a live one before one that is over,
 * the stored one before another like it, then the latest. Null when none was ever paid for.
 */
function current(subscriptions: Subscription[], storedId: string | null): Subscription | null {
  const order = (s: Subscription) => [rank(s), rank(s) < 2 && s.id === storedId ? 0 : 1, -(s.endedAt ?? s.createdAt)];
  const [first] = subscriptions
    .filter((s) => s.status !== "incomplete" && s.status !== "incomplete_expired")
    .map((s) => ({ s, key: order(s) }))
    .toSorted((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2]);
  return first?.s ?? null;
}

const SYNC_TRIES = 5;

/**
 * Reads the organization's subscriptions from Stripe and stores the one that counts. The order in
 * which events arrive, and which of them do, makes no difference.
 *
 * Two at once: each remembers the row's version from before it asked Stripe, and stores its answer only
 * on that version. The one that comes second asks again, so an old answer never overwrites a newer one.
 * That is why the row is written even when nothing changed. Dying in between stores nothing; the event is
 * sent again, and the seats job asks within 15 minutes.
 */
export async function syncAccount(db: Database, organizationId: string, deps: BillingDeps): Promise<HostedAccountRow> {
  return (await sync(db, organizationId, deps)).account;
}

async function sync(db: Database, organizationId: string, deps: BillingDeps): Promise<{ account: HostedAccountRow; subscriptions: Subscription[] }> {
  const ctx = contextOf(deps);
  for (let i = 0; i < SYNC_TRIES; i++) {
    const { account, version } = await readAccount(db, organizationId);
    if (!account.customerId) return { account, subscriptions: [] };
    const subscriptions = await listSubscriptions(ctx, account.customerId);
    if (subscriptions.filter((s) => isPaying(s.status)).length > 1) logger.error("billing.two_subscriptions", { organizationId, customerId: account.customerId });
    const subscription = current(subscriptions, account.subscriptionId);
    if (!subscription) return { account, subscriptions };
    const unitPrice = await priceWithoutDiscount(ctx, organizationId, account.customerId, subscription);
    const stored = await store(db, account, version, { ...subscription, unitPrice }, deps.now());
    if (stored) {
      forgetHosted(organizationId);
      return { account: stored, subscriptions };
    }
  }
  logger.warn("billing.sync_contended", { organizationId });
  throw new BillingError("unavailable");
}

/**
 * The subscription's price a seat, unless a discount of the customer's own takes something off it.
 * Not known when Stripe can't say: the rest of the sync goes on without it.
 */
async function priceWithoutDiscount(ctx: PaymentContext, organizationId: string, customerId: string, subscription: Subscription): Promise<Subscription["unitPrice"]> {
  if (!subscription.unitPrice) return null;
  try {
    return (await customerHasDiscount(ctx, customerId)) ? null : subscription.unitPrice;
  } catch (error) {
    logger.warn("billing.customer_unread", { organizationId, customerId, ...errorSummary(error) });
    return null;
  }
}

/** The lifecycle emails a new subscription makes due again, should it end too. */
const AFTER_THE_END = ["ended", "deletion"];

async function store(db: Database, was: HostedAccountRow, version: string, subscription: Subscription, now: number): Promise<HostedAccountRow | null> {
  const organizationId = was.organizationId;
  const pays = isPaying(subscription.status);
  const sameAsBefore = was.subscriptionId === subscription.id;
  const endedAt = pays ? null : subscription.endedAt !== null ? new Date(subscription.endedAt) : ((sameAsBefore ? was.endedAt : null) ?? new Date(now));
  return db.transaction(async (tx) => {
    await actAs(tx, organizationId);
    const [row] = await tx
      .update(hostedAccount)
      .set({
        subscriptionId: subscription.id,
        subscriptionStatus: subscription.status,
        subscriptionItemId: subscription.itemId,
        seats: subscription.seats,
        // What a seat costs as bought, which the screens that add an account say (`paidSeatPrice`).
        seatAmount: subscription.unitPrice?.amount ?? null,
        seatCurrency: subscription.unitPrice?.currency ?? null,
        seatInterval: subscription.unitPrice ? subscription.interval : null,
        currentPeriodEnd: subscription.currentPeriodEnd === null ? null : new Date(subscription.currentPeriodEnd),
        cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
        endedAt,
        ...(pays && {
          interval: subscription.interval ?? was.interval,
          sentStages: was.sentStages.filter((stage) => !AFTER_THE_END.includes(stage)),
          deletionNoticeAt: null,
          pausedNoticeAt: null,
        }),
      })
      .where(and(eq(hostedAccount.organizationId, organizationId), sql`${hostedAccount}.xmin::text = ${version}`))
      .returning();
    if (!row) return null;
    const action = whatChanged(was, row);
    if (action) {
      const { subscriptionStatus: status, seats, interval, cancelAtPeriodEnd } = row;
      await recordAudit(tx, { action, actor: null, target: { type: "subscription", id: subscription.id }, data: { status, seats, interval, cancelAtPeriodEnd } });
    }
    if (action === "billing.started") await recordFunnel(tx, organizationId, "billing_added", new Date(now));
    return row;
  });
}

/** What the audit log says about it; a renewal alone is nothing new. */
function whatChanged(was: HostedAccountRow, is: HostedAccountRow) {
  const [paid, pays] = [isPaying(was.subscriptionStatus), isPaying(is.subscriptionStatus)];
  if (pays && !paid) return "billing.started" as const;
  if (!pays && (paid || was.subscriptionId !== is.subscriptionId)) return "billing.ended" as const;
  const same = was.subscriptionStatus === is.subscriptionStatus && was.seats === is.seats && was.interval === is.interval && was.cancelAtPeriodEnd === is.cancelAtPeriodEnd;
  return same ? null : ("billing.changed" as const);
}

/**
 * `syncAccount` after an event about one subscription. Fails when the subscription isn't the
 * organization's, or when Stripe doesn't list it yet (the event is then sent again).
 */
export async function syncSubscription(db: Database, organizationId: string, subscriptionId: string, deps: BillingDeps): Promise<HostedAccountRow> {
  const { account } = await readAccount(db, organizationId);
  if (!account.customerId) {
    // The row lost its customer (a restored backup): the subscription itself says whose it is.
    const subscription = await getSubscription(contextOf(deps), subscriptionId);
    if (subscription.organizationId !== organizationId) throw new Error(`Subscription ${subscriptionId} is not ${organizationId}'s`);
    await db
      .update(hostedAccount)
      .set({ customerId: subscription.customerId })
      .where(and(eq(hostedAccount.organizationId, organizationId), isNull(hostedAccount.customerId)));
  }
  const synced = await sync(db, organizationId, deps);
  if (!synced.subscriptions.some((s) => s.id === subscriptionId)) throw new Error(`Stripe lists no subscription ${subscriptionId} for ${organizationId}`);
  return synced.account;
}

/**
 * Whether Stripe may still charge this customer: for a subscription, or for a Checkout somebody has
 * open and may pay this minute. Asked before an organization is deleted, so it throws when there is
 * no certain answer: Stripe can't be reached, or billing is off. The open Checkouts are asked for
 * first: one that is paid in between is then among the subscriptions.
 */
export async function hasLiveSubscription(customerId: string, deps: BillingDeps): Promise<boolean> {
  const ctx = contextOf(deps);
  if ((await listOpenCheckouts(ctx, customerId)).length > 0) return true;
  return (await listSubscriptions(ctx, customerId)).some((s) => isCollectable(s.status));
}
