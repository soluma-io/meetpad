import { and, asc, eq, isNull, lt, or } from "drizzle-orm";
import type { DbOrTx, Tx } from "@/db/client";
import { attendee, booking, payment, user } from "@/db/schema";
import type { Cipher } from "@/lib/crypto/encryption";
import { prefers12Hour } from "@/lib/format";
import { stableJobId } from "@/lib/jobs/job-id";
import { type EmailRequest, emailContent, sealEmail } from "@/lib/jobs/queues";
import { errorSummary, logger } from "@/lib/logger";
import { mailWording, reasonFor, titleFor } from "@/features/bookings/server/wording";
import type { TxEnqueue } from "./service";

/**
 * The booker's email when a payment that came in after its booking ended goes back in full
 * (PAY-003/004): a released hold, a booking cancelled before it was paid, or one cancelled with
 * its host's account. It is the cancellation email with the refund line, to the booker only:
 * they never had an invitation, so it carries no calendar cancellation, and the host and guests
 * were never told about the payment.
 */

type Refund = { amount: number; refunded: number; currency: string };

/** Builds the notice from the booking as it is now; null when the booking or its booker is gone. */
export async function buildRefundNotice(db: DbOrTx, bookingId: string, refund: Refund): Promise<EmailRequest | null> {
  const [row] = await db
    .select({ booking, hostName: user.name })
    .from(booking)
    .innerJoin(user, eq(user.id, booking.organizerId))
    .where(eq(booking.id, bookingId));
  if (!row) return null;
  const [booker] = await db
    .select()
    .from(attendee)
    .where(and(eq(attendee.bookingId, bookingId), eq(attendee.isGuest, false)))
    .orderBy(asc(attendee.createdAt))
    .limit(1);
  if (!booker) return null;
  const b = row.booking;
  // The app's own title and reason in the booker's language, and `wording` for the worker's own.
  // A declined booking's reason is the host's own words.
  const wording = mailWording(b, { reason: b.status !== "rejected" });
  const view = {
    audience: "attendee" as const,
    title: titleFor(b, booker.locale),
    start: b.startAt.getTime(),
    end: b.endAt.getTime(),
    timeZone: booker.timeZone,
    locale: booker.locale,
    hour12: prefers12Hour(booker.locale),
    hostName: row.hostName,
    attendeeName: booker.name,
    attendeeEmail: booker.email,
    bookingUid: b.uid,
    ...(b.locationValue && { location: b.locationValue }),
    ...(wording && { wording }),
  };
  // A declined booking is told so, as the booking job would have (PAY-004: declined means refunded in full).
  if (b.status === "rejected") {
    return { to: booker.email, template: "booking-rejected", props: { ...view, ...(b.rejectionReason && { reason: b.rejectionReason }), refund } };
  }
  return {
    to: booker.email,
    template: "booking-cancelled",
    props: {
      ...view,
      cancelledBy: b.cancelledBy ?? "system",
      ...(b.cancellationReason && { reason: reasonFor(b, booker.locale)! }),
      refund,
    },
  };
}

/**
 * Records, under the payment row's lock, that the booker is now told of `refunded` in total, and
 * says whether they still had to be: false when they were told of as much already (by the
 * booking's job, a deletion or a late payment's notice, however long ago). The caller queues the
 * email in the same transaction, so marker and email commit together. A refund raised later (a
 * more generous policy) is told again; the same one never is.
 */
export async function markRefundTold(tx: Tx, paymentId: string, refunded: number): Promise<boolean> {
  const marked = await tx
    .update(payment)
    .set({ refundToldAmount: refunded, refundNoticeSealed: null })
    .where(and(eq(payment.id, paymentId), or(isNull(payment.refundToldAmount), lt(payment.refundToldAmount, refunded))))
    .returning({ id: payment.id });
  return marked.length > 0;
}

/** Whether the booker was told of `refunded` (or more) already. */
export async function refundToldAlready(tx: DbOrTx, paymentId: string, refunded: number): Promise<boolean> {
  const [row] = await tx.select({ told: payment.refundToldAmount }).from(payment).where(eq(payment.id, paymentId));
  return row?.told != null && row.told >= refunded;
}

/**
 * The id of the booker's email about a decided refund. The booking's job and a deletion that
 * lands while it emails both use it, so the queue keeps one of the two.
 */
export const refundDecidedJobId = (paymentId: string, refunded: number) => stableJobId(`payment-refund-decided:${paymentId}:${refunded}`);

/**
 * A refund decided while the booking is being deleted (with its host's account, its event type or
 * its team) instead of by the booking's own job, which would have told the booker but now finds
 * the booking gone. Queued in the deciding transaction, while the booking still exists.
 */
export async function queueDecidedRefundNotice(
  tx: Tx,
  deps: { cipher: Cipher; enqueue: TxEnqueue },
  paymentId: string,
  bookingId: string,
  refund: Refund,
): Promise<void> {
  const email = await buildRefundNotice(tx, bookingId, refund);
  if (!email) {
    logger.warn("payment.refund_notice_missing", { paymentId });
    return;
  }
  if (!(await markRefundTold(tx, paymentId, refund.refunded))) return;
  await deps.enqueue(tx, "emailSend", sealEmail(deps.cipher, email), { id: refundDecidedJobId(paymentId, refund.refunded) });
  logger.info("payment.refund_notice_queued", { paymentId });
}

/**
 * Kept on each open payment of a booking about to be deleted (with its host's account, its event
 * type or its team): if the booker still pays, the booking is gone, and this is what tells them.
 * The caller holds the payment rows' lock (taken before the bookings', as `confirmPaid` does) and
 * the bookings still exist.
 */
export async function keepRefundNotices(tx: Tx, cipher: Cipher, open: readonly { id: string; bookingId: string | null }[]): Promise<void> {
  for (const p of open) {
    if (!p.bookingId) continue;
    const [row] = await tx.select({ amount: payment.amount, currency: payment.currency }).from(payment).where(eq(payment.id, p.id));
    if (!row) continue;
    const notice = await buildRefundNotice(tx, p.bookingId, { amount: row.amount, refunded: row.amount, currency: row.currency });
    if (!notice) continue;
    await tx.update(payment).set({ refundNoticeSealed: cipher.encrypt(JSON.stringify(notice), p.id) }).where(eq(payment.id, p.id));
  }
}

function openNotice(cipher: Cipher, paymentId: string, sealed: string): EmailRequest {
  const { to, ...content } = JSON.parse(cipher.decrypt(sealed, paymentId)) as { to: string };
  return { to, ...emailContent.parse(content) };
}

/**
 * Queues the notice in the transaction that records the refund, so the booker is told exactly
 * once (the job id is the payment's). Uses the booking when it still exists, else the notice kept
 * when it was deleted. A notice that can't be built is logged; it never holds up the refund.
 */
export async function queueRefundNotice(
  tx: Tx,
  deps: { cipher: Cipher; enqueue: TxEnqueue },
  p: { id: string; bookingId: string | null; refundNoticeSealed: string | null },
  refund: Refund,
): Promise<void> {
  let job: ReturnType<typeof sealEmail> | null = null;
  try {
    // In a savepoint: a failed query here must not leave the refund's transaction unusable.
    let email = p.bookingId ? await tx.transaction((sp) => buildRefundNotice(sp, p.bookingId!, refund)) : null;
    if (!email && p.refundNoticeSealed) email = openNotice(deps.cipher, p.id, p.refundNoticeSealed);
    if (email?.template === "booking-cancelled" || email?.template === "booking-rejected") email = { ...email, props: { ...email.props, refund } } as EmailRequest;
    job = email ? sealEmail(deps.cipher, email) : null;
  } catch (error) {
    logger.error("payment.refund_notice_unreadable", { paymentId: p.id, ...errorSummary(error) });
  }
  if (p.refundNoticeSealed) await tx.update(payment).set({ refundNoticeSealed: null }).where(eq(payment.id, p.id));
  if (!job) {
    logger.warn("payment.refund_notice_missing", { paymentId: p.id });
    return;
  }
  if (!(await markRefundTold(tx, p.id, refund.refunded))) return;
  await deps.enqueue(tx, "emailSend", job, { id: stableJobId(`payment-refund-notice:${p.id}`) });
  logger.info("payment.refund_notice_queued", { paymentId: p.id });
}
