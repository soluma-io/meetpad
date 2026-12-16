import { and, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { Database, Tx } from "@/db/client";
import { attendee, booking, bookingHost, privateLink, slotReservation } from "@/db/schema";
import { hashToken, newId, randomToken } from "@/lib/ids";
import { durationsOf, type EventTypeView, type PublicHost } from "@/features/event-types/server/service";
import { bookingTitle } from "../event-name";
import { occurrenceStarts } from "../recurrence";
import {
  ACTIVE,
  type AttendeeRow,
  assertPlausibleStart,
  BlockedFailure,
  BookingFailure,
  type BookingRow,
  deactivate,
  type ExternalBusyFn,
  lockHosts,
  MIN,
  needsConfirmation,
  pgCode,
} from "./core";
import { mayBookAnyTime } from "./any-time";
import { emailAllowed } from "../email-domains";
import { findBlockedEmail, recordBlocked } from "@/features/blocklist/server/check";
import { bookingPaused } from "@/features/hosted/server/account";
import { stickyHosts } from "../sticky";
import { type Assignment, assign, loadPlans, type Occurrence } from "./assign";
import { loadReschedulable } from "./reschedule";
import { refreshDisplay } from "./host-data";
import type { TeamActor } from "@/features/teams/server/access";
import { carryPayment } from "@/features/payments/server/service";

export type BookerInput = { name: string; firstName?: string; lastName?: string; email: string; timeZone: string; locale: string; phone?: string };

/** The location the booker chose, already resolved (e.g. a generated Jitsi room). */
export type ChosenLocation = { kind: NonNullable<BookingRow["locationKind"]>; value: string | null };

export type Responses = BookingRow["responses"];

/**
 * A host of a team booking (TEAM-004…007). Fixed hosts always attend; among the others (the
 * round-robin pool) one free host is picked.
 */
export type HostPlan = { host: PublicHost; fixed: boolean; weight: number; priority: number; scheduleId: string | null; groupId: string | null };

export type CreateBookingInput = {
  /** Personal event types: the host. Team targets: the first host (see `hosts`). */
  host: PublicHost;
  /** Team and dynamic-group targets; personal event types leave it out. */
  hosts?: HostPlan[];
  /** Replaces `{host}` in collective titles, e.g. the team's name. */
  hostsLabel?: string;
  /** External busy times per host for team targets (`externalBusy` is the single-host form). */
  externalBusyFor?: (hostId: string) => ExternalBusyFn | undefined;
  /** RTE-004 */
  routingFormResponseId?: string | null;
  eventType: EventTypeView;
  start: number;
  durationMin: number;
  booker: BookerInput;
  guests: string[];
  notes?: string;
  idempotencyKey?: string;
  holdToken?: string;
  /** The booker moves it with the manage token; a host (the REST API) by their user id. */
  reschedule?: { uid: string; token: string } | { uid: string; byHostId: string };
  /** Why a host moved the booking; kept as the replaced booking's cancellation reason. */
  rescheduleReason?: string;
  location?: ChosenLocation | null;
  now: number;
  externalBusy?: ExternalBusyFn;
  /** Answers to the event type's questions, already validated (EVT-009). */
  responses?: Responses;
  /** utm_* parameters of the booking page (BKG-014). */
  utm?: Record<string, string> | null;
  source?: "web" | "embed" | "api";
  /** A trusted caller (the REST API), who already manages the event type: skips the private-link check. */
  actor?: { userId: string };
  /** BKG-017: a host books outside their availability. The actor must be the owner, a host, a manager of the team or an admin. */
  anyTime?: { actor: TeamActor };
  /** Single-use link token (EVT-015). */
  privateLinkToken?: string;
  /** Recurring event types: how many occurrences to book (EVT-013). */
  recurringCount?: number;
  /** Runs inside the booking transaction, e.g. to enqueue side effects atomically. */
  onCommit?: (tx: Tx, created: CreatedBooking) => Promise<void>;
};

export type CreatedBooking = {
  booking: BookingRow;
  attendees: AttendeeRow[];
  token: string;
  previous?: BookingRow;
  /** Seated events: the seat that was added… */
  seat?: AttendeeRow;
  /** …to a booking that already existed (true) or that this seat created. */
  joined?: boolean;
  /** Recurring bookings: every occurrence, first one = `booking`. */
  series?: BookingRow[];
};

/** Marks a single-use link as used (EVT-015); the row lock makes concurrent use impossible. */
/**
 * Booker active-booking limit: one email holds at most `maxActiveBookingsPerBooker` active future
 * bookings (seats included) of the event type. The booking being rescheduled does not count.
 */
async function assertBookerLimit(tx: Tx, input: CreateBookingInput, previous: BookingRow | undefined) {
  const limit = input.eventType.maxActiveBookingsPerBooker;
  if (!limit) return;
  const held = await tx
    .selectDistinct({ id: booking.id, uid: booking.uid })
    .from(booking)
    .innerJoin(attendee, eq(attendee.bookingId, booking.id))
    .where(
      and(
        eq(booking.eventTypeId, input.eventType.id),
        inArray(booking.status, [...ACTIVE]),
        gt(booking.startAt, new Date(input.now)),
        eq(attendee.isGuest, false),
        eq(sql`lower(${attendee.email})`, input.booker.email.toLowerCase()),
        previous ? ne(booking.id, previous.id) : undefined,
      ),
    );
  if (held.length >= limit) throw new BookingFailure("BOOKER_LIMIT", held[0].uid);
}

/**
 * ADM-015: the server's blocklist, for the booker and the guests the request names (on a
 * reschedule, guests carried over from the old booking were accepted then and are not checked
 * again). Applies to every caller, hosts booking for someone included.
 */
async function assertNotBlocked(tx: Tx, input: CreateBookingInput) {
  const match = await findBlockedEmail(tx, [
    { email: input.booker.email, role: "booker" },
    ...input.guests.map((email) => ({ email, role: "guest" as const })),
  ]);
  if (match) throw new BlockedFailure(match);
}

async function consumeLink(tx: Tx, input: CreateBookingInput): Promise<string | null> {
  if (!input.privateLinkToken) {
    if (input.eventType.linkOnly && !input.reschedule && !input.actor) throw new BookingFailure("LINK_INVALID");
    return null;
  }
  const [link] = await tx
    .select({ id: privateLink.id })
    .from(privateLink)
    .where(
      and(
        eq(privateLink.tokenHash, hashToken(input.privateLinkToken)),
        eq(privateLink.eventTypeId, input.eventType.id),
        isNull(privateLink.usedAt),
        or(isNull(privateLink.expiresAt), gt(privateLink.expiresAt, new Date(input.now))),
      ),
    )
    .for("update");
  if (!link) throw new BookingFailure("LINK_INVALID");
  return link.id;
}


function planOccurrences(input: CreateBookingInput, timeZone: string): Occurrence[] {
  const et = input.eventType;
  const duration = input.durationMin * MIN;
  const count = input.recurringCount ?? 1;
  if (count === 1) return [{ start: input.start, end: input.start + duration }];
  if (!et.recurringFrequency || !et.recurringMaxCount || count < 2 || count > et.recurringMaxCount || input.reschedule || input.hosts) {
    throw new BookingFailure("INVALID_RECURRENCE");
  }
  return occurrenceStarts(input.start, count, et.recurringFrequency, timeZone).map((start) => ({ start, end: start + duration }));
}

/** Seated events (EVT-012): join the open booking at this exact slot, if there is one. */
async function joinSeat(tx: Tx, input: CreateBookingInput, slot: Occurrence, token: string): Promise<CreatedBooking | null> {
  const et = input.eventType;
  const [open] = await tx
    .select()
    .from(booking)
    .where(
      and(
        eq(booking.eventTypeId, et.id),
        eq(booking.startAt, new Date(slot.start)),
        eq(booking.endAt, new Date(slot.end)),
        inArray(booking.status, [...ACTIVE]),
      ),
    )
    .for("update");
  if (!open) return null;
  const seats = await tx.select({ email: attendee.email }).from(attendee).where(and(eq(attendee.bookingId, open.id), eq(attendee.isGuest, false)));
  if (seats.length >= (et.seatsPerSlot ?? 0)) throw new BookingFailure("SLOT_UNAVAILABLE", "seats_full");
  if (seats.some((s) => s.email === input.booker.email.toLowerCase())) throw new BookingFailure("DUPLICATE", open.uid);
  const [seat] = await tx
    .insert(attendee)
    .values({
      id: newId(),
      bookingId: open.id,
      ...input.booker,
      email: input.booker.email.toLowerCase(),
      phone: input.booker.phone ?? null,
      isGuest: false,
      seatTokenHash: hashToken(token),
      responses: input.responses ?? {},
      notes: input.notes || null,
    })
    .returning();
  return { booking: open, attendees: [seat], token, seat, joined: true };
}

/**
 * Creates (or reschedules into) a booking with three layers of double-booking protection
 * (docs/03-architecture/data-model.md): per-host advisory locks, re-validation with the pure
 * engine inside the transaction, and the booking_host exclusion constraint. Also handles the M3
 * variants (seats, recurring series, pending confirmation, single-use links) and team hosts (M4).
 */
export async function createBooking(db: Database, input: CreateBookingInput): Promise<CreatedBooking> {
  const { eventType: et } = input;
  // Every booking is made here, so none gets past a pause (ADR-0024), whichever way it came in.
  if (await bookingPaused(db, input.now)) throw new BookingFailure("PAUSED");
  if (!durationsOf(et).includes(input.durationMin)) throw new BookingFailure("INVALID_DURATION");
  const guestsAllowed = et.seatsPerSlot ? 0 : et.maxGuests; // seats: one person per seat
  if (input.guests.length > guestsAllowed) throw new BookingFailure("TOO_MANY_GUESTS");
  if (input.idempotencyKey) {
    const [dup] = await db
      .select({ uid: booking.uid })
      .from(booking)
      .where(and(eq(booking.eventTypeId, et.id), eq(booking.idempotencyKey, input.idempotencyKey)));
    if (dup) throw new BookingFailure("DUPLICATE", dup.uid);
  }
  if (!emailAllowed(et.emailDomainRule, input.booker.email)) throw new BookingFailure("EMAIL_DOMAIN");
  assertPlausibleStart(input.start, input.now);
  if (input.anyTime && !(await mayBookAnyTime(db, et, input.anyTime.actor))) throw new BookingFailure("NOT_FOUND");
  const plans = input.hosts ?? [{ host: input.host, fixed: true, weight: 100, priority: 2, scheduleId: et.scheduleId, groupId: null }];
  const { loaded, occurrences } = await loadPlans(db, input, plans, (tz) => planOccurrences(input, tz));
  const token = randomToken();

  try {
    return await refreshDisplay(db.transaction(async (tx) => {
      await lockHosts(tx, loaded.map((h) => h.plan.host.id));
      await assertNotBlocked(tx, input);
      const linkId = await consumeLink(tx, input);
      const previous = input.reschedule ? await loadReschedulable(tx, input) : undefined;
      await assertBookerLimit(tx, input, previous);
      // TEAM-012: stay with the previous hosts, one per group (fixed hosts always stay).
      const previousHostIds = previous && et.rescheduleWithSameHost && input.hosts
        ? (await tx.select({ userId: bookingHost.userId }).from(bookingHost).where(and(eq(bookingHost.bookingId, previous.id), eq(bookingHost.active, true)))).map((r) => r.userId)
        : [];
      const keep = previous && et.rescheduleWithSameHost && input.hosts
        ? new Set(stickyHosts(loaded.map((l) => l.plan), [previous.organizerId, ...previousHostIds]).map((p) => p.host.id))
        : null;
      const assignment = await assign(tx, input, keep ? loaded.filter((l) => keep.has(l.plan.host.id)) : loaded, occurrences, previous?.uid);

      if (et.seatsPerSlot && !previous && !input.hosts) {
        const joined = await joinSeat(tx, input, occurrences[0], token);
        if (joined) {
          await markLinkUsed(tx, linkId, joined.booking.id, input.now);
          await input.onCommit?.(tx, joined);
          return joined;
        }
      }
      if (previous) {
        // Free the old slot first so the new range may overlap it (BKG-009).
        await deactivate(tx, previous.id);
        await tx
          .update(booking)
          .set({ status: "cancelled", manageTokenSealed: null, rescheduled: true, cancelledBy: "byHostId" in input.reschedule! ? "host" : "attendee", cancelledAt: new Date(input.now), cancellationReason: input.rescheduleReason ?? null })
          .where(eq(booking.id, previous.id));
      }
      // PAY-003: a new booking of a paid event type waits for payment; a host booking for someone
      // (REST API, any-time booking) and a reschedule (which keeps its payment) do not.
      const awaitingPayment = Boolean(et.priceAmount) && !previous && !input.actor && !input.anyTime;
      const result = await insertBookings(tx, input, occurrences, token, assignment, previous, awaitingPayment);
      if (previous) await carryPayment(tx, previous.id, result.booking.id);
      await markLinkUsed(tx, linkId, result.booking.id, input.now);
      if (input.holdToken) await tx.delete(slotReservation).where(eq(slotReservation.sessionTokenHash, hashToken(input.holdToken)));
      await input.onCommit?.(tx, result);
      return result;
    }));
  } catch (error) {
    // Recorded once the transaction has rolled back, so the refusal is in the audit log.
    if (error instanceof BlockedFailure) await recordBlocked(db, error.match, { now: input.now, eventTypeId: et.id });
    if (pgCode(error) === "23P01") throw new BookingFailure("SLOT_UNAVAILABLE", "booking_conflict");
    if (pgCode(error) === "23505" && input.idempotencyKey) throw new BookingFailure("DUPLICATE");
    throw error;
  }
}

async function markLinkUsed(tx: Tx, linkId: string | null, bookingId: string, now: number) {
  if (linkId) await tx.update(privateLink).set({ usedAt: new Date(now), bookingId }).where(eq(privateLink.id, linkId));
}

async function insertBookings(
  tx: Tx,
  input: CreateBookingInput,
  occurrences: Occurrence[],
  token: string,
  assignment: Assignment,
  previous?: BookingRow,
  awaitingPayment = false,
): Promise<CreatedBooking> {
  const { eventType: et } = input;
  const host = assignment.organizer;
  // Guests: the booker's list, or on reschedule the previous booking's guests (BKG-009).
  const previousGuests = previous
    ? (await tx.select().from(attendee).where(eq(attendee.bookingId, previous.id))).filter((a) => a.isGuest).map((a) => a.email)
    : [];
  const guests = [...new Set((input.guests.length ? input.guests : previousGuests).map((g) => g.toLowerCase()))].filter(
    (g) => g !== input.booker.email.toLowerCase(),
  );
  const seated = Boolean(et.seatsPerSlot);
  const status = awaitingPayment ? "awaiting_payment" : needsConfirmation(et, occurrences[0].start, input.now) ? "pending" : "accepted";
  const seriesId = occurrences.length > 1 ? newId() : null;
  // Seated bookings have no booker-level manage token: each seat gets its own (EVT-012).
  const manageTokenHash = hashToken(seated ? randomToken() : token);
  // Seats share one booking: its title must never name one attendee (EVT-012).
  const template = seated ? (et.eventNameTemplate?.includes("{attendee}") ? null : et.eventNameTemplate) ?? "{event} with {host}" : et.eventNameTemplate;
  // Collective bookings name the group (e.g. the team); round robin names the picked host.
  const hostLabel = assignment.hostIds.length > 1 && input.hostsLabel && !assignment.reason ? input.hostsLabel : host.name;
  const title = bookingTitle(template, { event: et.title, host: hostLabel, attendee: input.booker.name, location: input.location?.value ?? null });

  const rows: BookingRow[] = [];
  const allAttendees: AttendeeRow[] = [];
  for (const o of occurrences) {
    const id = newId();
    const [created] = await tx
      .insert(booking)
      .values({
        id,
        uid: randomToken(16),
        manageTokenHash,
        icalUid: previous?.icalUid ?? randomToken(16),
        sequence: previous ? previous.sequence + 1 : 0,
        eventTypeId: et.id,
        organizerId: host.id,
        status,
        title,
        startAt: new Date(o.start),
        endAt: new Date(o.end),
        bufferBeforeMinutes: et.bufferBeforeMinutes,
        bufferAfterMinutes: et.bufferAfterMinutes,
        timeZone: input.booker.timeZone,
        locationKind: input.location?.kind ?? null,
        locationValue: input.location?.value ?? null,
        // Seated bookings are shared: notes and answers live on each seat instead.
        notes: seated ? null : input.notes || null,
        rescheduledFromId: previous?.id ?? null,
        idempotencyKey: rows.length === 0 ? (input.idempotencyKey ?? null) : null,
        source: previous ? "reschedule" : (input.source ?? "web"),
        responses: seated ? {} : (input.responses ?? previous?.responses ?? {}),
        utm: input.utm ?? previous?.utm ?? null,
        recurringSeriesId: seriesId,
        assignmentReason: assignment.reason,
        routingFormResponseId: input.routingFormResponseId ?? previous?.routingFormResponseId ?? null,
      })
      .returning();
    const attendees = await tx
      .insert(attendee)
      .values([
        {
          id: newId(),
          bookingId: id,
          ...input.booker,
          email: input.booker.email.toLowerCase(),
          phone: input.booker.phone ?? null,
          isGuest: false,
          seatTokenHash: seated ? hashToken(token) : null,
          responses: seated ? (input.responses ?? {}) : null,
          notes: seated ? input.notes || null : null,
        },
        ...guests.map((email) => ({ id: newId(), bookingId: id, name: email, email, timeZone: input.booker.timeZone, locale: input.booker.locale, isGuest: true })),
      ])
      .returning();
    await tx.insert(bookingHost).values(
      [...new Set(assignment.hostIds)].map((userId) => ({
        bookingId: id,
        userId,
        blockedStart: new Date(o.start - et.bufferBeforeMinutes * MIN),
        blockedEnd: new Date(o.end + et.bufferAfterMinutes * MIN),
        active: true,
      })),
    );
    rows.push(created);
    allAttendees.push(...attendees);
  }
  const first = rows[0];
  return {
    booking: first,
    attendees: allAttendees.filter((a) => a.bookingId === first.id),
    token,
    previous,
    ...(seated && { seat: allAttendees.find((a) => a.bookingId === first.id && !a.isGuest) }),
    ...(seriesId && { series: rows }),
  };
}
