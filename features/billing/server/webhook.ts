import { and, eq, isNull, type SQL } from "drizzle-orm";
import type { Database } from "@/db/client";
import { hostedAccount } from "@/db/schema";
import { runAsTenant } from "@/db/tenant";
import { errorSummary, logger } from "@/lib/logger";
import { verifyStripeSignature } from "@/lib/payments/stripe";
import { WebhookSignatureError } from "@/lib/payments/types";
import { type BillingDeps, syncSubscription } from "./service";

type WebhookResult = { status: number; body: Record<string, unknown> };
const IGNORED: WebhookResult = { status: 200, body: { received: true, ignored: true } };

type Ref = string | { id: string } | null | undefined;
type Event = {
  type?: string;
  data?: { object?: { id?: string; customer?: Ref; subscription?: Ref; metadata?: Record<string, string> | null } };
};
const idOf = (ref: Ref): string | null => (typeof ref === "string" ? ref : (ref?.id ?? null));

/** The subscription an event is about: a finished Checkout's, or the event's own; null for every other event. */
function subscriptionOf(event: Event): string | null {
  const object = event.data?.object;
  if (event.type === "checkout.session.completed") return idOf(object?.subscription);
  return event.type?.startsWith("customer.subscription.") ? (object?.id ?? null) : null;
}

/**
 * Stripe's notifications about MeetPad's own subscriptions (ADR-0024). An event is only a hint that
 * something changed: it names the organization, and what is stored is read from Stripe. So an event
 * sent twice, late or out of order is harmless. The answer is 200 once that is done or when the
 * event concerns nobody here, and 500 when Stripe couldn't be asked, so that it sends the event again.
 *
 * `db` is the owner's connection: which organization an event is for is known only once it is found.
 */
export async function handleBillingWebhook(db: Database, deps: BillingDeps, rawBody: string, headers: Headers): Promise<WebhookResult> {
  const keys = deps.billing.stripe;
  if (!keys) return { status: 404, body: { error: "Billing is not configured" } };
  let event: Event;
  try {
    verifyStripeSignature(rawBody, headers.get("stripe-signature"), keys.webhookSecret, deps.now());
    event = JSON.parse(rawBody) as Event;
  } catch (error) {
    if (!(error instanceof WebhookSignatureError) && !(error instanceof SyntaxError)) throw error;
    logger.warn("billing.webhook_rejected", { reason: error.message });
    return { status: 400, body: { error: "Invalid signature" } };
  }
  const subscriptionId = subscriptionOf(event);
  const organizationId = subscriptionId && (await organizationOf(db, event));
  if (!subscriptionId || !organizationId) return IGNORED;
  try {
    const { subscriptionStatus } = await runAsTenant(organizationId, () => syncSubscription(db, organizationId, subscriptionId, deps));
    logger.info("billing.webhook_synced", { organizationId, event: event.type, status: subscriptionStatus });
    return { status: 200, body: { received: true } };
  } catch (error) {
    logger.error("billing.webhook_failed", { organizationId, event: event.type, ...errorSummary(error) });
    return { status: 500, body: { error: "Try again later" } };
  }
}

/**
 * The self-serve organization an event is about: the one with its customer, else the one its
 * metadata names, if that one has no customer yet. A customer that isn't the named organization's is
 * ignored: only the stored customer's subscriptions count.
 */
async function organizationOf(db: Database, event: Event): Promise<string | null> {
  const customerId = idOf(event.data?.object?.customer);
  const named = event.data?.object?.metadata?.organizationId;
  if (!customerId) return null;
  const find = async (where: SQL | undefined) => (await db.select({ id: hostedAccount.organizationId }).from(hostedAccount).where(where))[0]?.id ?? null;
  return (
    (await find(eq(hostedAccount.customerId, customerId))) ??
    (named ? await find(and(eq(hostedAccount.organizationId, named), isNull(hostedAccount.customerId))) : null)
  );
}
