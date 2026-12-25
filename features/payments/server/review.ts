import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Database, Tx } from "@/db/client";
import { booking, payment, type PaymentRow, user } from "@/db/schema";
import type { BookingWording } from "@/db/schema/scheduling";
import { type AuditActor, recordAudit } from "@/features/audit/server/record";
import { isHostOf } from "@/features/bookings/server/core";
import { logger } from "@/lib/logger";

/**
 * Payments the provider charged at another amount or currency than the price (a price changed in
 * Stripe, a coupon, a currency conversion). The booking is confirmed as usual, since the money
 * arrived; the row then holds what was charged, so refunds match the money that moved, and the
 * price in `expected_amount`/`expected_currency`. The host and administrators see it marked until
 * one of them checks it in Stripe and marks it as checked (ADR-0016).
 */

/** Postgres `integer`. */
const INT_MAX = 2_147_483_647;

type Charge = { amount: number; currency: string };

/**
 * Whether the charge can become the row's amount: a positive whole amount in an ISO currency, no
 * less than anything already refunded or told. Otherwise the price stays and only the mismatch is
 * recorded (the checks `payment_amount_positive` and `payment_*_range` would refuse it).
 */
export function chargeFits(p: Pick<PaymentRow, "refundedAmount" | "providerRefundedAmount" | "refundToldAmount">, charged: Charge): boolean {
  const floor = Math.max(1, p.refundedAmount, p.providerRefundedAmount, p.refundToldAmount ?? 0);
  return Number.isInteger(charged.amount) && charged.amount >= floor && charged.amount <= INT_MAX && /^[A-Z]{3}$/.test(charged.currency);
}

/**
 * Called by `confirmPaid` under the payment row's lock, before the row is marked paid: returns the
 * fields to set with it (the charge and the price). Null when the charge matches the price.
 */
export function mismatchFields(p: PaymentRow, charged: Charge): Partial<PaymentRow> | null {
  if (charged.amount === p.amount && charged.currency === p.currency) return null;
  logger.warn("payment.amount_mismatch", { paymentId: p.id, expected: p.amount, got: charged.amount, expectedCurrency: p.currency, gotCurrency: charged.currency });
  const fits = chargeFits(p, charged);
  return { expectedAmount: p.amount, expectedCurrency: p.currency, reviewedAt: null, ...(fits && { amount: charged.amount, currency: charged.currency }) };
}

/** The audit row of a mismatch, in `confirmPaid`'s transaction. `p` is the row before the update. */
export async function recordAmountMismatch(tx: Tx, p: PaymentRow, charged: Charge & { externalPaymentId: string | null }, bookingUid: string | null): Promise<void> {
  const kept = !chargeFits(p, charged);
  await recordAudit(tx, {
    action: "payment.amount_mismatch",
    actor: null,
    target: { type: "payment", id: p.id, label: charged.externalPaymentId ?? p.externalId },
    data: {
      amount: charged.amount,
      currency: charged.currency,
      expectedAmount: p.amount,
      expectedCurrency: p.currency,
      ...(kept && { kept: true }),
      ...(bookingUid && { booking: bookingUid }),
      ...(p.externalId && { checkout: p.externalId }),
      ...(charged.externalPaymentId && { paymentIntent: charged.externalPaymentId }),
    },
  });
}

/**
 * "Mark as checked": a host of the booking or an administrator says the payment was looked at.
 * False when the payment isn't one to check or isn't theirs; true when it is checked (now or
 * before, in which case nothing more is recorded).
 */
export async function markPaymentReviewed(
  db: Database,
  input: { paymentId: string; userId: string; admin: boolean; actor: AuditActor; now: number },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [p] = await tx.select().from(payment).where(eq(payment.id, input.paymentId)).for("update");
    if (!p || p.expectedAmount === null) return false;
    const [hosted] = p.bookingId
      ? await tx.select({ uid: booking.uid, host: sql<boolean>`${isHostOf(input.userId)}` }).from(booking).where(eq(booking.id, p.bookingId))
      : [];
    const host = Boolean(hosted?.host);
    if (!host && !input.admin) return false;
    if (p.reviewedAt) return true;
    await tx.update(payment).set({ reviewedAt: new Date(input.now) }).where(eq(payment.id, p.id));
    await recordAudit(tx, {
      action: "payment.reviewed",
      actor: input.actor,
      target: { type: "payment", id: p.id, label: p.externalPaymentId ?? p.externalId },
      data: {
        amount: p.amount,
        currency: p.currency,
        expectedAmount: p.expectedAmount,
        expectedCurrency: p.expectedCurrency,
        as: host ? "host" : "admin",
        ...(hosted && { booking: hosted.uid }),
        ...(p.externalPaymentId && { paymentIntent: p.externalPaymentId }),
      },
    });
    logger.info("payment.reviewed", { paymentId: p.id, actorId: input.actor.id });
    return true;
  });
}

export type PaymentToReview = {
  id: string;
  amount: number;
  currency: string;
  expectedAmount: number;
  expectedCurrency: string;
  /** What to look up in the Stripe Dashboard: the payment, else the checkout. */
  stripeId: string | null;
  paidAt: Date | null;
  /** Null once the booking is gone (with its host's account or its event type). `wording`: the default title's parts, for the reader's language. */
  booking: { uid: string; title: string; wording: BookingWording | null; startAt: Date; hostName: string } | null;
};

/** Charged at another amount than the price, and nobody marked it as checked. */
const toReview = and(isNotNull(payment.expectedAmount), isNull(payment.reviewedAt));

/** One of a host's own payments to check, as Home lists it. `bookerName`: null once the booker's data is gone. */
export type HostPaymentToReview = {
  id: string;
  amount: number;
  currency: string;
  expectedAmount: number;
  expectedCurrency: string;
  bookingUid: string;
  bookerName: string | null;
};
export type HostPaymentsToReview = { items: HostPaymentToReview[]; total: number };

/**
 * Home's payments to check: those of the bookings `userId` hosts, newest first, at most `limit`, with
 * how many there are in all. Nobody else's, whoever asks: an administrator's way to the rest is
 * Settings > Payments.
 */
export async function hostPaymentsToReview(db: Database, userId: string, limit = 5): Promise<HostPaymentsToReview> {
  const rows = await db
    .select({
      id: payment.id,
      amount: payment.amount,
      currency: payment.currency,
      expectedAmount: payment.expectedAmount,
      expectedCurrency: payment.expectedCurrency,
      bookingUid: booking.uid,
      bookerName: sql<string | null>`(SELECT a.name FROM attendee a WHERE a.booking_id = ${booking.id} AND NOT a.is_guest ORDER BY a.created_at, a.id LIMIT 1)`,
      total: sql<number>`count(*) OVER ()`.mapWith(Number),
    })
    .from(payment)
    .innerJoin(booking, eq(booking.id, payment.bookingId))
    .where(and(isHostOf(userId), toReview))
    .orderBy(desc(payment.createdAt), desc(payment.id))
    .limit(limit);
  return {
    total: rows[0]?.total ?? 0,
    items: rows.map(({ total: _total, ...r }) => ({ ...r, expectedAmount: r.expectedAmount!, expectedCurrency: r.expectedCurrency ?? r.currency })),
  };
}

/** How many payments the organization has to check, for its administrators. */
export async function countPaymentsToReview(db: Database): Promise<number> {
  return db.$count(payment, toReview);
}

/** Settings > Payments' "To review": mismatched payments nobody marked as checked, newest first. */
export async function paymentsToReview(db: Database, limit = 100): Promise<PaymentToReview[]> {
  const rows = await db
    .select({
      id: payment.id,
      amount: payment.amount,
      currency: payment.currency,
      expectedAmount: payment.expectedAmount,
      expectedCurrency: payment.expectedCurrency,
      externalPaymentId: payment.externalPaymentId,
      externalId: payment.externalId,
      paidAt: payment.paidAt,
      uid: booking.uid,
      title: booking.title,
      wording: booking.wording,
      startAt: booking.startAt,
      hostName: user.name,
    })
    .from(payment)
    .leftJoin(booking, eq(booking.id, payment.bookingId))
    .leftJoin(user, eq(user.id, booking.organizerId))
    .where(toReview)
    .orderBy(desc(payment.createdAt))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    amount: r.amount,
    currency: r.currency,
    expectedAmount: r.expectedAmount!,
    // Set together with the amount; the fallback only guards a row written by hand.
    expectedCurrency: r.expectedCurrency ?? r.currency,
    stripeId: r.externalPaymentId ?? r.externalId,
    paidAt: r.paidAt,
    booking: r.uid && r.title && r.startAt ? { uid: r.uid, title: r.title, wording: r.wording, startAt: r.startAt, hostName: r.hostName ?? "" } : null,
  }));
}
