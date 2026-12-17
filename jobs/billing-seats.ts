import type { Database } from "@/db/client";
import { reconcileBilling } from "@/features/billing/server/seats";
import type { BillingDeps } from "@/features/billing/server/service";
import { logger } from "@/lib/logger";

/**
 * Cron, every 15 minutes (ADR-0024): the seats MeetPad bills follow the accounts in use, and a
 * subscription's state is read again in case a webhook was missed. `db` is the owner's connection.
 */
export function createBillingSeatsHandler(deps: { db: Database; billing: BillingDeps }) {
  return async (): Promise<void> => {
    const { checked, changed, failed } = await reconcileBilling(deps.db, deps.billing);
    if (changed > 0 || failed > 0) logger.info("billing.seats_checked", { checked, changed, failed });
  };
}
