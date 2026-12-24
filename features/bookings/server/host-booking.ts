import { and, eq } from "drizzle-orm";
import type { Database } from "@/db/client";
import { booking, bookingHost, eventType } from "@/db/schema";
import { apiBookingTarget } from "@/features/api/server/booking-create";
import { externalBusyFor } from "@/features/calendars/server/runtime";
import { slotsOfTarget } from "@/features/api/server/slots";
import { bookingPaused } from "@/features/hosted/server/account";
import { HOST_PAUSED } from "@/features/hosted/server/pause";
import type { Cipher } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { hashToken } from "@/lib/ids";
import { overLimit, overLocalLimit } from "@/lib/security/public-limits";
import type { enqueue } from "@/lib/jobs/enqueue";
import { LocationChoiceError, resolveLocation } from "../location";
import { answersSchema } from "../responses";
import { queueCreatedEffects } from "./after-create";
import { BookingFailure } from "./core";
import { type BookerInput, createBooking } from "./create";
import { sessionActor } from "@/features/teams/server/actor";

export type HostBookingInput = {
  eventTypeId: string;
  start: number;
  durationMin: number;
  attendee: BookerInput;
  guests: string[];
  notes?: string;
  locationIndex?: number;
  phone?: string;
  responses: Record<string, unknown>;
  anyTime: boolean;
  /** One per open "+ Booking" sheet: a second send of the same sheet answers with the booking it made. */
  idempotencyKey?: string;
};

/** `href`: where the new booking opens, the person's own list or, for a team booking they don't host, the team's. */
export type HostBookingResult = { ok: true; uid: string; href: string } | { ok: false; message: string; fieldErrors?: Record<string, string> };

const NOT_FOUND = "No such event type of yours.";

const RATE_EMAIL = "Too many bookings for this email address. Try again later.";
const RATE_GUEST = "Too many bookings list this guest. Try again later.";
const RATE_SLOTS = "Too many requests for times. Try again in a minute.";

const BLOCKED_GUEST = "A guest's email address can't be used to book here.";

const MESSAGES: Partial<Record<BookingFailure["code"], string>> = {
  SLOT_UNAVAILABLE: "That time is not available.",
  BOOKER_LIMIT: "This attendee already holds the most upcoming bookings this event type allows.",
  EMAIL_DOMAIN: "Bookings from this email address are not accepted for this event.",
  // ADM-015: the server's blocklist applies to hosts too; the wording does not name it.
  BLOCKED: "This email address can't be used to book here.",
  INVALID_DURATION: "That duration isn't offered by this event type.",
  TOO_MANY_GUESTS: "Too many guests for this event type.",
  NO_SCHEDULE: "The host has no availability set up.",
  DUPLICATE: "This booking was already submitted.",
  NOT_FOUND,
  PAUSED: HOST_PAUSED,
};

/**
 * A host books a meeting for an attendee from the dashboard (BKG-017): their own event type, or a
 * team type they host or administer. With `anyTime` the booking may fall outside their availability.
 * The attendee gets the usual confirmation and manage link.
 */
export async function hostCreateBooking(
  db: Database,
  actor: { id: string; role?: string | null },
  input: HostBookingInput,
  deps: { cipher: Cipher; enqueue: typeof enqueue; now: number },
): Promise<HostBookingResult> {
  const key = input.idempotencyKey ? hashToken(`${actor.id}:host:${input.idempotencyKey}`) : undefined;
  // The same sheet sent again (a retry after a lost answer, or a second send while the first ran): the booking
  // its key made, while the type is still theirs to book. Looked up before the limits, so a retry is not
  // counted twice. The key is hashed with the person's id: nobody else's booking answers it.
  const replay = async (): Promise<HostBookingResult | null> => {
    if (!key) return null;
    const [made] = await db.select({ uid: booking.uid }).from(booking).where(and(eq(booking.eventTypeId, input.eventTypeId), eq(booking.idempotencyKey, key)));
    if (!made || !(await apiBookingTarget(db, sessionActor(actor), input.eventTypeId))) return null;
    return { ok: true, uid: made.uid, href: await openingHref(db, made.uid, actor.id) };
  };
  const replayed = await replay();
  if (replayed) return replayed;
  // Limits first, as the booking page and the API do: the same counters, so a session is no way around them.
  if (await overLimit("bookPerEmail", input.attendee.email)) return { ok: false, message: RATE_EMAIL };
  for (const guest of new Set(input.guests)) {
    if (await overLimit("bookAsGuest", guest)) return { ok: false, message: RATE_GUEST };
  }
  const target = await apiBookingTarget(db, sessionActor(actor), input.eventTypeId);
  if (!target) return { ok: false, message: NOT_FOUND };
  const { eventType: et, host, hosts } = target;
  const answers = answersSchema(et.questions).safeParse(input.responses);
  if (!answers.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of answers.error.issues) fieldErrors[`responses.${issue.path.join(".")}`] ??= issue.message;
    return { ok: false, message: "Please check the form.", fieldErrors };
  }
  let booker = input.attendee;
  if (et.splitName) {
    if (!booker.firstName || !booker.lastName) return { ok: false, message: "Please check the form.", fieldErrors: { attendee: "First and last name are required" } };
    booker = { ...booker, name: `${booker.firstName} ${booker.lastName}` };
  }
  let location;
  try {
    location = resolveLocation(et.locations, { index: input.locationIndex, phone: input.phone }, { jitsiBaseUrl: getEnv().JITSI_BASE_URL, eventSlug: et.slug });
  } catch (error) {
    if (!(error instanceof LocationChoiceError)) throw error;
    return { ok: false, message: error.field === "phone" ? "A phone number is required for this location." : "Please choose a location." };
  }
  try {
    const created = await createBooking(db, {
      host,
      eventType: et,
      start: input.start,
      durationMin: input.durationMin,
      booker: { ...booker, phone: location?.kind === "phone_attendee" ? input.phone : undefined },
      guests: input.guests.filter((g) => g !== booker.email),
      notes: input.notes,
      location,
      now: deps.now,
      externalBusy: externalBusyFor(host, et.id),
      ...(hosts && {
        hosts,
        hostsLabel: target.displayName,
        externalBusyFor: (hostId: string) => externalBusyFor(hosts.find((h) => h.host.id === hostId)!.host, et.id),
      }),
      responses: answers.data,
      source: "web",
      actor: { userId: actor.id },
      idempotencyKey: key,
      ...(input.anyTime && { anyTime: { actor: sessionActor(actor) } }),
      onCommit: (tx, result) => queueCreatedEffects(tx, result, { cipher: deps.cipher, enqueue: deps.enqueue }),
    });
    return { ok: true, uid: created.booking.uid, href: await openingHref(db, created.booking.uid, actor.id) };
  } catch (error) {
    if (!(error instanceof BookingFailure)) throw error;
    // Refused while the same key's first send committed (DUPLICATE, or the slot it just took): that booking,
    // never another one that refused this (a seated attendee already in the slot answers DUPLICATE too).
    const again = await replay();
    if (again) return again;
    const message = error.code === "BLOCKED" && error.detail === "guest" ? BLOCKED_GUEST : MESSAGES[error.code];
    return { ok: false, message: message ?? "This booking could not be created." };
  }
}

/** The Bookings address that lists the booking for `viewerId`: theirs when they host it, else its team's view. */
async function openingHref(db: Database, uid: string, viewerId: string): Promise<string> {
  const [row] = await db
    .select({ id: booking.id, organizerId: booking.organizerId, teamId: eventType.teamId })
    .from(booking)
    .innerJoin(eventType, eq(eventType.id, booking.eventTypeId))
    .where(eq(booking.uid, uid));
  const own = `/bookings?booking=${encodeURIComponent(uid)}`;
  if (!row?.teamId || row.organizerId === viewerId) return own;
  const [hosting] = await db
    .select({ userId: bookingHost.userId })
    .from(bookingHost)
    .where(and(eq(bookingHost.bookingId, row.id), eq(bookingHost.userId, viewerId)));
  return hosting ? own : `/bookings?team=${encodeURIComponent(row.teamId)}&booking=${encodeURIComponent(uid)}`;
}

/** The free times of a type the person may book for someone; see `hostSlotsAction`. */
export async function hostSlots(
  db: Database,
  actor: { id: string; role?: string | null },
  q: { eventTypeId: string; durationMin: number; start: number; end: number },
  now: number,
): Promise<{ ok: true; slots: { start: number; end: number; seats?: number }[] } | { ok: false; message: string }> {
  // Per person, in the process, before any read: the times are a read, as on the public slots route.
  if (overLocalLimit("hostSlots", `user:${actor.id}`, now)) return { ok: false, message: RATE_SLOTS };
  const target = await apiBookingTarget(db, sessionActor(actor), q.eventTypeId);
  if (!target) return { ok: false, message: NOT_FOUND };
  if (await bookingPaused(db, now)) return { ok: false, message: HOST_PAUSED };
  try {
    const found = await slotsOfTarget(db, target, { durationMin: q.durationMin, start: q.start, end: q.end, now });
    return { ok: true, slots: found.map((s) => ({ start: s.start, end: s.end, ...(s.seatsRemaining !== undefined && { seats: s.seatsRemaining }) })) };
  } catch (error) {
    if (!(error instanceof BookingFailure)) throw error;
    return { ok: false, message: MESSAGES[error.code] ?? "This booking could not be created." };
  }
}
