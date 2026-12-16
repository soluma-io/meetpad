import { and, asc, eq, sql } from "drizzle-orm";
import { fromDrizzle } from "pg-boss";
import { z } from "zod";
import type { Database, Tx } from "@/db/client";
import { attendee } from "@/db/schema";
import { BookingFailure } from "@/features/bookings/server/core";
import { setNoShow } from "@/features/bookings/server/decisions";
import { requestReschedule, rescheduleRequestEmail } from "@/features/bookings/server/reschedule-request";
import { type ReassignErrorCode, reassignBooking } from "@/features/bookings/server/reassign";
import { cancelByHost } from "@/features/bookings/server/service";
import type { Cipher } from "@/lib/crypto/encryption";
import type { BookingProcessPayload, EmailJobPayload } from "@/lib/jobs/queues";
import { sealEmail } from "@/lib/jobs/queues";
import type { TeamActor } from "@/features/teams/server/access";

/**
 * What a host does to a booking through the REST API beyond accept and reject (API-009): cancel
 * it, ask the invitee to pick a new time (BKG-010) and mark no-shows (BKG-013). The same services
 * as the dashboard's Server Actions, with the same follow-up jobs. Not a "use server" module: the
 * host id comes from the caller's key and these must never become Server Actions.
 */

export const reasonInput = z.object({ reason: z.string().trim().max(500).optional() }).strict();
export const messageInput = z.object({ message: z.string().trim().max(500).optional() }).strict();
export const noShowInput = z
  .object({
    /** "host", or the email address of one attendee of the booking. Default: the booker. */
    who: z.union([z.literal("host"), z.email().max(254)]).optional(),
    noShow: z.boolean().default(true),
  })
  .strict();

/** The follow-up work, injected so tests run without a queue. */
export type BookingActionJobs = {
  /** Queues the booking job inside the transaction (calendar cleanup, the room, emails, webhooks). */
  bookingProcess(tx: Tx, payload: BookingProcessPayload): Promise<void>;
  emailSend(payload: EmailJobPayload): Promise<void>;
  noShowChanged(bookingId: string): Promise<void>;
};

/** For jobs that take pg-boss's transaction handle. */
export const inTransaction = (tx: Tx) => ({ db: fromDrizzle(tx, sql) });

export const BOOKING_ACTION_MESSAGES: Partial<Record<BookingFailure["code"], string>> = {
  NOT_FOUND: "No such booking of yours.",
  ALREADY_CANCELLED: "This booking is already cancelled or was declined.",
  IN_PAST: "This booking is over, cancelled or declined already.",
  NOT_ALLOWED: "No-shows can only be marked once the meeting has started.",
  RESCHEDULE_NOT_ALLOWED: "The invitee can't move this booking online (recurring, seated, or rescheduling is turned off). Write to them, or cancel it.",
  REASON_REQUIRED: "This event type requires a reason to cancel. Send one in reason.",
};

/** Host cancels (BKG-010): the time is released, the invitee is told, calendars and the room are cleaned up. */
export async function cancelApiBooking(db: Database, jobs: BookingActionJobs, input: { bookingId: string; hostId: string; reason?: string; now: number }): Promise<void> {
  await cancelByHost(db, {
    hostId: input.hostId,
    bookingId: input.bookingId,
    reason: input.reason,
    now: input.now,
    onCommit: (tx, cancelled) => jobs.bookingProcess(tx, { bookingId: cancelled.id, event: "cancelled" }),
  });
}

/** What a failed reassignment says, for the API and the dashboard dialog (TEAM-011). */
export const REASSIGN_MESSAGES: Record<ReassignErrorCode, string> = {
  NOT_FOUND: "No such booking of yours.",
  FORBIDDEN: "Only the organizer or a team admin can reassign this booking.",
  NOT_ROUND_ROBIN: "Only round-robin bookings can be reassigned.",
  IN_PAST: "This booking has already started or is over.",
  NOT_A_HOST: "That person isn't another host of this event type.",
  HOST_BUSY: "That host is busy at this time.",
  NO_FREE_HOST: "No other host is free at this time.",
  AWAITING_PAYMENT: "This booking is waiting for its payment and stays with its host.",
};

export const reassignInput = z.object({ toUserId: z.string().trim().min(1).max(64).optional(), reason: z.string().trim().max(500).optional() }).strict();

/** Moves a round-robin booking to another host (TEAM-011). The emails, calendar move and webhook follow from the job queued in the same transaction. */
export async function reassignApiBooking(
  db: Database,
  jobs: BookingActionJobs,
  input: { actorId: TeamActor; bookingId: string; toUserId?: string; reason?: string; now: number },
): Promise<{ toUserId: string }> {
  const out = await reassignBooking(db, input, {
    onReassigned: (tx, row, fromUserId) => jobs.bookingProcess(tx, { bookingId: row.id, event: "reassigned", previousOrganizerId: fromUserId }),
  });
  return { toUserId: out.toUserId };
}

/**
 * Host asks the invitee to pick a new time (BKG-010). The booking keeps its time until they do;
 * they get an email with their own reschedule link. Asking again sends the email again.
 */
export async function askNewTime(
  db: Database,
  cipher: Cipher,
  jobs: BookingActionJobs,
  input: { bookingId: string; hostId: string; message?: string; now: number; appUrl: string },
): Promise<{ emailedTo: string }> {
  const result = await requestReschedule(db, cipher, input);
  if (!result.ok) throw new BookingFailure(({ NOT_FOUND: "IN_PAST", NOT_MOVABLE: "RESCHEDULE_NOT_ALLOWED", PAUSED: "PAUSED" } as const)[result.reason]);
  const email = rescheduleRequestEmail(result);
  if (!email) throw new BookingFailure("RESCHEDULE_NOT_ALLOWED");
  await jobs.emailSend(sealEmail(cipher, email));
  return { emailedTo: email.props.attendeeName };
}

/** Marks (or clears) a no-show for the host or one attendee, by email address (BKG-013). */
export async function markNoShow(db: Database, jobs: BookingActionJobs, input: { bookingId: string; hostId: string; who?: string; noShow: boolean; now: number }): Promise<void> {
  let target: "host" | { attendeeId: string } = "host";
  if (input.who !== "host") {
    const people = await db.select({ id: attendee.id, email: attendee.email, isGuest: attendee.isGuest }).from(attendee).where(and(eq(attendee.bookingId, input.bookingId))).orderBy(asc(attendee.createdAt));
    const wanted = input.who?.toLowerCase();
    const found = wanted ? people.find((p) => p.email.toLowerCase() === wanted) : (people.find((p) => !p.isGuest) ?? people[0]);
    if (!found) throw new BookingFailure("NOT_FOUND");
    target = { attendeeId: found.id };
  }
  await setNoShow(db, { bookingId: input.bookingId, hostId: input.hostId, target, noShow: input.noShow, now: input.now });
  await jobs.noShowChanged(input.bookingId);
}
