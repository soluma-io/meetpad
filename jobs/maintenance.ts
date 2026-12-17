import { and, isNotNull, lt, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { booking, ipRateLimit, payment, rateLimit, signup } from "@/db/schema";
import { pruneAppRequests } from "@/features/apps/server/service";
import { pruneExpiredHolds } from "@/features/bookings/server/service";
import { pruneBookerCodes } from "@/features/bookings/server/verify-email";
import { pruneBusyCache } from "@/features/calendars/server/busy";
import { pruneIdempotency } from "@/lib/api/idempotency";
import { pruneLoginAttempts } from "@/lib/auth/lockout";
import { logger } from "@/lib/logger";
import { pruneCaptchaSolutions } from "@/lib/security/captcha";

// Longest rate-limit window in use is 15 minutes; a day of margin keeps pruning obviously safe.
export const RATE_LIMIT_RETENTION_MS = 24 * 60 * 60 * 1000;
/** Workflow steps run up to 30 days after a booking ends; after that its sealed token goes. */
export const SEALED_TOKEN_RETENTION_MS = 31 * 24 * 60 * 60 * 1000;

/**
 * A Stripe checkout lives at most 24 hours and Stripe retries its webhook for 3 days: after that no
 * payment can still come in, so the refund notice kept for it (the booker's address) goes. A
 * notice a booking job keeps until it has emailed counts from its refund decision.
 */
export const REFUND_NOTICE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** Scheduled every 15 minutes: bounds the growth of auth and booking-hold bookkeeping tables. */
export function createMaintenanceHandler(deps: { db: Database; now?: () => Date }) {
  return async (): Promise<void> => {
    const now = deps.now?.() ?? new Date();
    await pruneLoginAttempts(deps.db, now);
    await pruneExpiredHolds(deps.db, now.getTime());
    await pruneBusyCache(deps.db, now.getTime());
    await pruneCaptchaSolutions(deps.db, now.getTime());
    await pruneBookerCodes(deps.db, now.getTime());
    await pruneIdempotency(deps.db, now.getTime());
    await pruneAppRequests(deps.db, now.getTime());
    await deps.db.delete(rateLimit).where(lt(rateLimit.lastRequest, now.getTime() - RATE_LIMIT_RETENTION_MS));
    await deps.db.delete(ipRateLimit).where(lt(ipRateLimit.lastRequest, now.getTime() - RATE_LIMIT_RETENTION_MS));
    // People who stopped part-way through signing up (ADR-0024).
    await deps.db.delete(signup).where(lt(signup.expiresAt, now));
    await deps.db
      .update(booking)
      .set({ manageTokenSealed: null })
      .where(and(isNotNull(booking.manageTokenSealed), lt(booking.endAt, new Date(now.getTime() - SEALED_TOKEN_RETENTION_MS))));
    await deps.db
      .update(payment)
      .set({ refundNoticeSealed: null })
      // A refund decided by a booking job keeps its notice from the decision (`refunded_at`), not the payment.
      .where(and(isNotNull(payment.refundNoticeSealed), lt(sql`coalesce(${payment.refundedAt}, ${payment.createdAt})`, new Date(now.getTime() - REFUND_NOTICE_RETENTION_MS))));
    logger.info("maintenance.pruned");
  };
}
