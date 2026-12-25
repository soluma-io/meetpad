import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { Database, Tx } from "@/db/client";
import { booking, eventType, membership, payment, routingForm, user, webhook, workflow } from "@/db/schema";
import { buildBookingEmails } from "@/features/bookings/server/notifications";
import { BookingFailure, bookingDetails, cancelBySystem, listFutureActiveBookingIds, lockHost } from "@/features/bookings/server/service";
import { type DeletionPayments, settleBeforeDelete } from "@/features/payments/server/deletion";
import { markRefundTold, refundDecidedJobId } from "@/features/payments/server/refund-notice";
import { closeUnpaidCheckout, decideRefundIn, PAID_STATES, type TxEnqueue } from "@/features/payments/server/service";
import { lockTeamTypesOf } from "@/features/teams/server/event-types";
import { ADMIN_ROLE_LOCK } from "@/lib/auth/admin";
import type { Cipher } from "@/lib/crypto/encryption";
import { stableJobId } from "@/lib/jobs/job-id";
import { sealEmail } from "@/lib/jobs/queues";
import { errorSummary, logger } from "@/lib/logger";
import { SYSTEM_REASONS } from "@/features/bookings/event-name";

/** Stored in English; each reader gets it in their language (features/bookings/event-name.ts). */
export const DELETION_REASON = SYSTEM_REASONS.account_deleted;

/**
 * Deletes an account (ADM-006): cancels the user's upcoming bookings first so attendees can be
 * notified, then hard-deletes the user. Sessions, OAuth accounts, schedules, event types,
 * bookings and attendee records cascade with it; integrations (M2) will cascade too.
 * Returns how many bookings it cancelled. Their attendees' cancellation emails are queued in the
 * transaction that cancels each booking, so a process that stops at any point after that commit
 * loses none of them, and a deletion tried again (the booking is cancelled already) sends none twice.
 *
 * External events are removed inline (a few at a time), because the credentials needed to do so
 * are deleted with the user; a queued job would find them gone. Failures are logged and don't
 * block the deletion — the user asked for their data to go.
 *
 * Money (PAY-003/004): the deletion cancels as the host, so every paid booking it cancels is
 * refunded in full; a booking the booker cancelled earlier is refunded by its event type's
 * policy. Nothing is deleted until the money is settled with the provider:
 * 1. Payments switched off while there is money to settle: refused before anything changes
 *    (`AccountDeletionStopped`, `payments_off`).
 * 2. Each cancellation, in its own transaction, decides the refund of a paid booking (queued as
 *    `payment.refund` too, as a backstop) and queues the attendees' cancellation emails, the
 *    booker's telling them of the refund (recorded as told in the same commit); an unpaid booking
 *    gets its checkout's close queued and no email (it was never confirmed to anyone).
 * 3. `settleBeforeDelete` decides what is left (bookings cancelled or declined earlier whose job
 *    had not decided the refund, paid requests never confirmed), so step 4 sends it. A booking
 *    someone else cancelled or declined is told by its own job, which may not have run yet (its
 *    email carries the calendar cancellation): the deletion tells it only in step 5, when the
 *    booking goes and that job can no longer, and a fallback job tells it if neither happens.
 * 4. Every open checkout is closed and every refund due is sent, now, and the deletion waits for
 *    the provider's answers. A payment found during a close is refunded and sent too. If the
 *    provider refuses or can't be reached, the deletion stops (`provider_failed`): the account is
 *    left as it was (enabled again unless it was disabled before), its upcoming bookings stay
 *    cancelled (their attendees' emails are queued already); deleting again picks up where this
 *    left off.
 * 5. The final transaction settles again (nothing should be left), then deletes. Payment rows
 *    outlive the account (`payment.booking_id` is set to null), as the record of the money.
 */
const CLEANUP_CONCURRENCY = 4;

const UNPAID_STATES = ["pending", "expired", "failed"] as const;

export type { DeletionPayments };

/**
 * The deletion stopped before anything was deleted. `last_admin`: the account is the only active
 * administrator; refused up front, nothing changed. Otherwise the money of the account's bookings
 * could not be settled. `payments_off`: refused up front, nothing changed. `provider_failed`: the
 * provider refused or could not be reached; `cancelled` bookings were cancelled for good, and
 * their attendees' emails were queued as each was cancelled.
 */
export class AccountDeletionStopped extends Error {
  constructor(
    readonly reason: "payments_off" | "provider_failed" | "last_admin",
    readonly unsettled: { checkouts: number; refunds: number } = { checkouts: 0, refunds: 0 },
    readonly cancelled: number = 0,
  ) {
    super(`account deletion stopped: ${reason} (${unsettled.checkouts} checkouts, ${unsettled.refunds} refunds)`);
    this.name = "AccountDeletionStopped";
  }
}

/** What the deletion needs to queue the attendees' cancellation emails inside its transactions. */
export type DeletionEmails = { appUrl: string; cipher: Cipher; enqueue: TxEnqueue };

export type DeleteAccountOptions = {
  payments: DeletionPayments;
  emails: DeletionEmails;
  cleanupExternal?: (bookingId: string) => Promise<unknown>;
};

/**
 * Queues the cancellation emails of a booking the deletion just cancelled, in the cancelling
 * transaction (attendees only: the host account is going). A booking never paid was never
 * confirmed to anyone, so nobody is emailed about it. `refund`: decided in this transaction; the
 * booker's email carries it, and as it is queued the refund is recorded as told, under the refund
 * email's id, as the booking job's would be. An email that can't be built is logged; it never holds
 * up the cancellation (a refund it would have told stays untold, for the deletion's last step).
 */
async function queueCancelledEmails(
  tx: Tx,
  emails: DeletionEmails,
  row: typeof booking.$inferSelect,
  refund: { paymentId: string; refunded: number } | null,
  now: number,
): Promise<void> {
  const details = await bookingDetails(tx, row);
  if (details.payment && (UNPAID_STATES as readonly string[]).includes(details.payment.status)) return;
  let built;
  try {
    built = buildBookingEmails({ kind: "cancelled", details, skipHost: true }, emails.appUrl, now);
  } catch (error) {
    logger.error("booking.email_build_failed", { bookingId: row.id, ...errorSummary(error) });
    return;
  }
  for (const [i, email] of built.entries()) {
    let job;
    try {
      job = sealEmail(emails.cipher, email);
    } catch (error) {
      // One bad recipient (an invalid address, say) must not silence the others.
      logger.error("booking.email_enqueue_failed", { bookingId: row.id, template: email.template, ...errorSummary(error) });
      continue;
    }
    const props = email.props as { audience?: string; refund?: unknown };
    const tellsRefund = refund && props.audience === "attendee" && props.refund && (await markRefundTold(tx, refund.paymentId, refund.refunded));
    const id = tellsRefund ? refundDecidedJobId(refund.paymentId, refund.refunded) : stableJobId(`${row.id}:deleted:${email.template}:${email.to}:${i}`);
    await emails.enqueue(tx, "emailSend", job, { id });
  }
}

/** Cancels one upcoming booking; false when it was cancelled concurrently or just ended. */
async function cancelOne(db: Database, bookingId: string, now: number, options: DeleteAccountOptions): Promise<boolean> {
  try {
    await cancelBySystem(db, {
      bookingId,
      reason: "account_deleted",
      now,
      onCommit: async (tx, row) => {
        // Paid: the full refund commits with the cancellation. Unpaid: its checkout is closed even
        // if this process stops before the inline close below.
        const [paid] = await tx
          .select({ id: payment.id })
          .from(payment)
          .where(and(eq(payment.bookingId, row.id), inArray(payment.status, [...PAID_STATES])))
          .orderBy(desc(payment.createdAt))
          .limit(1);
        let refund: { paymentId: string; refunded: number } | null = null;
        if (!paid) {
          await closeUnpaidCheckout(tx, options.payments.enqueue, row.id);
        } else {
          const decision = await decideRefundIn(tx, options.payments.enqueue, row.id, now);
          if (decision) refund = { paymentId: paid.id, refunded: decision.refunded };
        }
        await queueCancelledEmails(tx, options.emails, row, refund, now);
      },
    });
  } catch (error) {
    // Cancelled concurrently or just ended: nothing to notify, keep deleting.
    if (error instanceof BookingFailure) return false;
    throw error;
  }
  try {
    await options.cleanupExternal?.(bookingId);
  } catch (error) {
    logger.warn("account.external_cleanup_failed", { bookingId, ...errorSummary(error) });
  }
  return true;
}

const UPCOMING_STATES = ["accepted", "pending"] as const;

/**
 * What of the host's bookings needs the provider before they go: open checkouts, and paid
 * payments with a refund to send or to decide (an upcoming booking, a request never confirmed, a
 * booking cancelled or declined whose booker was not told yet).
 */
async function moneyToSettle(db: Database, userId: string, now: number) {
  const rows = await db
    .select({ id: payment.id, status: payment.status })
    .from(payment)
    .innerJoin(booking, eq(booking.id, payment.bookingId))
    .where(
      and(
        eq(booking.organizerId, userId),
        or(
          eq(payment.status, "pending"),
          and(
            inArray(payment.status, [...PAID_STATES]),
            or(
              gt(payment.refundedAmount, payment.providerRefundedAmount),
              eq(booking.status, "pending"),
              and(inArray(booking.status, [...UPCOMING_STATES]), gte(booking.endAt, new Date(now))),
              and(inArray(booking.status, ["cancelled", "rejected"]), isNull(payment.refundToldAmount), lt(payment.refundedAmount, payment.amount)),
            ),
          ),
        ),
      ),
    );
  return { checkouts: rows.filter((r) => r.status === "pending").length, refunds: rows.filter((r) => r.status !== "pending").length };
}

async function inBatches<T>(items: T[], run: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += CLEANUP_CONCURRENCY) await Promise.all(items.slice(i, i + CLEANUP_CONCURRENCY).map(run));
}

/**
 * Step 4: closes every checkout still open on the host's bookings, then sends every refund due,
 * and waits for the provider. Returns what is still unsettled afterwards.
 */
async function settleWithProvider(db: Database, userId: string, payments: DeletionPayments): Promise<{ checkouts: number; refunds: number }> {
  const ofHost = (where: ReturnType<typeof and>) =>
    db.select({ id: payment.id }).from(payment).innerJoin(booking, eq(booking.id, payment.bookingId)).where(and(eq(booking.organizerId, userId), where));
  const open = await ofHost(eq(payment.status, "pending"));
  if (payments.closeCheckout) {
    const close = payments.closeCheckout;
    await inBatches(open, async ({ id }) => {
      try {
        await close(id);
      } catch (error) {
        logger.warn("account.checkout_close_failed", { paymentId: id, ...errorSummary(error) });
      }
    });
  }
  // After the closes: a payment one of them found is refunded in full, and that refund is due too.
  const due = await ofHost(and(inArray(payment.status, [...PAID_STATES]), gt(payment.refundedAmount, payment.providerRefundedAmount)));
  if (payments.sendRefund) {
    const send = payments.sendRefund;
    await inBatches(due, async ({ id }) => {
      try {
        await send(id);
      } catch (error) {
        logger.warn("account.refund_failed", { paymentId: id, ...errorSummary(error) });
      }
    });
  }
  // What the provider confirmed is recorded on the rows: read them again rather than trust the calls.
  const [stillOpen, stillDue] = await Promise.all([
    ofHost(eq(payment.status, "pending")),
    ofHost(and(inArray(payment.status, [...PAID_STATES]), gt(payment.refundedAmount, payment.providerRefundedAmount))),
  ]);
  return { checkouts: stillOpen.length, refunds: stillDue.length };
}

/**
 * Team resources record who created them in `owner_user_id`, which cascades on delete. What the
 * person made for a team (event types, workflows, routing forms, webhooks) or for the whole server
 * (instance-wide webhooks) is recorded against another account first, an active admin when there
 * is one, so it stays. Nothing changes hands inside the team: no one is promoted.
 */
async function keepTeamResources(tx: Tx, userId: string): Promise<void> {
  const [heir] = await tx
    .select({ id: user.id })
    .from(user)
    .where(ne(user.id, userId))
    .orderBy(asc(sql`case when ${user.role} = 'admin' and ${user.disabledAt} is null then 0 else 1 end`), asc(user.createdAt))
    .limit(1);
  if (!heir) return;
  const to = { ownerUserId: heir.id };
  const teamTypes = tx.select({ id: eventType.id }).from(eventType).where(isNotNull(eventType.teamId));
  const teamForms = tx.select({ id: routingForm.id }).from(routingForm).where(isNotNull(routingForm.teamId));
  await tx.update(eventType).set(to).where(and(eq(eventType.ownerUserId, userId), isNotNull(eventType.teamId)));
  await tx.update(routingForm).set(to).where(and(eq(routingForm.ownerUserId, userId), isNotNull(routingForm.teamId)));
  await tx
    .update(workflow)
    .set(to)
    .where(and(eq(workflow.ownerUserId, userId), or(isNotNull(workflow.teamId), inArray(workflow.routingFormId, teamForms))));
  await tx
    .update(webhook)
    .set(to)
    .where(and(eq(webhook.ownerUserId, userId), or(isNotNull(webhook.teamId), eq(webhook.instanceWide, true), inArray(webhook.eventTypeId, teamTypes))));
  // Personal workflows on a team's event types are left to the cascade: they go with the person.
}

/**
 * Step 1 on its own: throws `AccountDeletionStopped("payments_off")` when payments are switched off
 * and the account has money to settle. A caller that changes the account before deleting it (an
 * administrator's deletion demotes and disables it first) calls this before that change.
 */
export async function assertCanSettle(db: Database, userId: string, now: number, payments: DeletionPayments): Promise<void> {
  if (payments.closeCheckout && payments.sendRefund) return;
  const unsettled = await moneyToSettle(db, userId, now);
  if (unsettled.checkouts || unsettled.refunds) throw new AccountDeletionStopped("payments_off", unsettled);
}

/** Active administrators other than this account. */
const otherActiveAdmins = async (db: Database | Tx, userId: string): Promise<number> =>
  (await db.select({ others: count() }).from(user).where(and(eq(user.role, "admin"), isNull(user.disabledAt), ne(user.id, userId))))[0].others;

/** Whether this account is the organization's only active administrator, who can't delete it (Profile says so). */
export async function isOnlyActiveAdmin(db: Database, userId: string): Promise<boolean> {
  const [row] = await db.select({ role: user.role, disabledAt: user.disabledAt }).from(user).where(eq(user.id, userId));
  return row?.role === "admin" && row.disabledAt === null && (await otherActiveAdmins(db, userId)) === 0;
}

/**
 * The deletion's first write, under the lock that changes to who administers take (ADM-009): an
 * administrator with no other active one beside them is refused (`last_admin`) with nothing changed,
 * so an organization never ends up with nobody to administer it. Anyone else is disabled, and from
 * then on no longer counts as an active administrator: of two administrators deleting themselves at
 * once, the second finds itself the last. The deletion's last step checks again (`deleteAccount`).
 * Returns what a deletion that stops later puts back. An administrator here is deleting their own
 * account (one that an administrator deletes was demoted first, `prepareUserDeletion`), so they were
 * active when they asked, whatever a second request of theirs has made of the row meanwhile.
 */
async function disableUnlessLastAdmin(db: Database, userId: string, now: number): Promise<{ disabledAt: Date | null }> {
  return db.transaction(async (tx) => {
    await tx.execute(ADMIN_ROLE_LOCK);
    const [before] = await tx.select({ role: user.role, disabledAt: user.disabledAt }).from(user).where(eq(user.id, userId));
    const isAdmin = before?.role === "admin";
    if (isAdmin && (await otherActiveAdmins(tx, userId)) === 0) throw new AccountDeletionStopped("last_admin");
    await tx.update(user).set({ disabledAt: new Date(now) }).where(eq(user.id, userId));
    return { disabledAt: isAdmin ? null : (before?.disabledAt ?? null) };
  });
}

export async function deleteAccount(db: Database, userId: string, now: number, options: DeleteAccountOptions): Promise<{ cancelled: number }> {
  const { payments } = options;
  const canSettle = Boolean(payments.closeCheckout && payments.sendRefund);
  await assertCanSettle(db, userId, now, payments);
  // Disable first: the public page and booking endpoints stop accepting new bookings, so no
  // booking can slip in between the cancellation pass and the delete.
  const before = await disableUnlessLastAdmin(db, userId, now);
  // Wait out bookings already inside their transaction; later ones see disabledAt and fail.
  await db.transaction((tx) => lockHost(tx, userId));
  const ids = await listFutureActiveBookingIds(db, userId, now);
  let cancelled = 0;
  for (let i = 0; i < ids.length; i += CLEANUP_CONCURRENCY) {
    const batch = await Promise.all(ids.slice(i, i + CLEANUP_CONCURRENCY).map((id) => cancelOne(db, id, now, options)));
    cancelled += batch.filter(Boolean).length;
  }
  const host = eq(booking.organizerId, userId);
  // Step 3: refunds of bookings cancelled or declined earlier, decided now so step 4 sends them.
  // Their bookers are told by the bookings' own jobs, or in step 5 when the bookings go.
  await db.transaction((tx) => settleBeforeDelete(tx, () => Promise.resolve(payments), host, now, { deferTelling: true }));
  const unsettled = canSettle ? await settleWithProvider(db, userId, payments) : await moneyToSettle(db, userId, now);
  if (unsettled.checkouts || unsettled.refunds) {
    // Nothing is deleted: the account is left as it was, and deleting again carries on from here.
    await db.update(user).set({ disabledAt: before.disabledAt }).where(eq(user.id, userId));
    logger.warn("account.deletion_stopped", { ...unsettled, cancelledBookings: cancelled });
    throw new AccountDeletionStopped("provider_failed", unsettled, cancelled);
  }
  const lastAdmin = await db.transaction(async (tx) => {
    // The lock of every team the person is in (lockTeamTypes) before any other, as on every way out of a team: a save,
    // a join or an attribute change that would hand them a copy or a host row runs wholly before this or after it.
    await lockTeamTypesOf(tx, userId);
    // Then the administrators' lock, and the first step's check again: since then this account may
    // have been switched back on and the other administrator gone. Then it stays, as it was.
    await tx.execute(ADMIN_ROLE_LOCK);
    const [row] = await tx.select({ role: user.role }).from(user).where(eq(user.id, userId));
    if (row?.role === "admin" && (await otherActiveAdmins(tx, userId)) === 0) {
      await tx.update(user).set({ disabledAt: before.disabledAt }).where(eq(user.id, userId));
      return true;
    }
    // Under the payment rows' and then the bookings' locks (the order a webhook's confirmPaid
    // takes them in, so the two can't deadlock), right before the cascade: anything that changed
    // since step 3 is settled too, every booker still to be told of a refund is told (their
    // booking's job will find it gone), and every payment not paid keeps its booker's refund notice.
    await settleBeforeDelete(tx, () => Promise.resolve(payments), host, now);
    await keepTeamResources(tx, userId);
    await tx.delete(membership).where(eq(membership.userId, userId));
    await tx.delete(user).where(eq(user.id, userId));
    return false;
  });
  if (lastAdmin) {
    logger.warn("account.deletion_stopped", { reason: "last_admin", cancelledBookings: cancelled });
    throw new AccountDeletionStopped("last_admin", undefined, cancelled);
  }
  return { cancelled };
}
