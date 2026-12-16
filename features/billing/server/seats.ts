import { asc, isNotNull } from "drizzle-orm";
import type { Database } from "@/db/client";
import { hostedAccount } from "@/db/schema";
import { runAsTenant } from "@/db/tenant";
import { isPaying } from "@/features/hosted/state";
import { usedSeats } from "@/lib/entitlements";
import { errorSummary, logger } from "@/lib/logger";
import { setSubscriptionSeats } from "@/lib/payments/stripe-billing";
import { PaymentProviderError } from "@/lib/payments/types";
import { billableSeats } from "../plan";
import { type BillingDeps, syncAccount } from "./service";

/** After this many organizations in a row that Stripe didn't answer for, the run ends: the next one is minutes away. */
const GIVE_UP_AFTER = 5;

/**
 * Brings every organization that ever opened a Checkout in line with Stripe (ADR-0024): first what
 * Stripe says about the subscription, which heals a webhook that never came, then the seats billed,
 * which follow the accounts in use. Seats that haven't changed make no call beyond the one that reads.
 *
 * The seats are sent as a total, so two runs at once, or a run that died after sending them, set the
 * same number again and bill nothing twice. `db` is the owner's connection.
 */
export async function reconcileBilling(db: Database, deps: BillingDeps): Promise<{ checked: number; changed: number; failed: number }> {
  const result = { checked: 0, changed: 0, failed: 0 };
  if (!deps.billing.stripe) return result;
  const organizations = await db
    .select({ id: hostedAccount.organizationId })
    .from(hostedAccount)
    .where(isNotNull(hostedAccount.customerId))
    .orderBy(asc(hostedAccount.organizationId));
  let unanswered = 0;
  for (const { id } of organizations) {
    try {
      if (await runAsTenant(id, () => reconcileOne(db, id, deps))) result.changed++;
      result.checked++;
      unanswered = 0;
    } catch (error) {
      result.failed++;
      logger.error("billing.seats_failed", { organizationId: id, ...errorSummary(error) });
      unanswered = error instanceof PaymentProviderError && error.retryable ? unanswered + 1 : 0;
      if (unanswered >= GIVE_UP_AFTER) break;
    }
  }
  return result;
}

/** True when the seats changed. */
async function reconcileOne(db: Database, organizationId: string, deps: BillingDeps): Promise<boolean> {
  const account = await syncAccount(db, organizationId, deps);
  if (!isPaying(account.subscriptionStatus) || !account.subscriptionItemId) return false;
  const seats = billableSeats(await usedSeats(db, organizationId), deps.billing.minSeats);
  if (seats === account.seats) return false;
  const { secretKey, apiBase } = deps.billing.stripe!;
  await setSubscriptionSeats({ secretKey, apiBase, fetch: deps.fetch }, account.subscriptionItemId, seats);
  await syncAccount(db, organizationId, deps);
  logger.info("billing.seats_changed", { organizationId, from: account.seats, to: seats });
  return true;
}
