import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/db/client";
import { attendee, booking, eventType, eventTypeHost, team, user } from "@/db/schema";
import { queueCreatedEffects } from "@/features/bookings/server/after-create";
import { BookingFailure } from "@/features/bookings/server/core";
import { type BookerInput, type ChosenLocation, type CreateBookingInput, createBooking } from "@/features/bookings/server/create";
import { resolveBookingTarget, type BookingTarget } from "@/features/bookings/server/targets";
import { LocationChoiceError, resolveLocation } from "@/features/bookings/location";
import { answersSchema } from "@/features/bookings/responses";
import { externalBusyFor } from "@/features/calendars/server/runtime";
import { loadEventTypeViews } from "@/features/event-types/server/service";
import { HOST_PAUSED } from "@/features/hosted/server/pause";
import { requireMembership, TeamError, type TeamActor } from "@/features/teams/server/access";
import { mayTeam } from "@/features/teams/server/actor";
import type { ApiCaller } from "@/lib/api/auth";
import type { ApiErrorCode } from "@/lib/api/respond";
import { fail, issues, ok } from "@/lib/api/respond";
import type { Cipher } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { hashToken } from "@/lib/ids";
import type { enqueue } from "@/lib/jobs/enqueue";
import { isValidTimeZone } from "@/lib/availability/tz";
import { overLimit } from "@/lib/security/public-limits";
import { type ApiBooking, getApiBooking } from "./bookings";
import { actorOf, apiContext } from "./route-kit";

/** Create and reschedule bookings through the REST API (API-009, API-011). */

const email = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const apiCreateInput = z
  .object({
    eventTypeId: z.string().max(64),
    start: z.iso.datetime({ offset: true }),
    duration: z.number().int().positive().optional(),
    attendee: z.object({
      name: z.string().trim().min(1).max(100),
      email,
      timeZone: z.string().refine(isValidTimeZone, "Unknown time zone"),
      locale: z.string().max(35).optional(),
      firstName: z.string().trim().min(1).max(60).optional(),
      lastName: z.string().trim().min(1).max(60).optional(),
    }),
    guests: z.array(email).max(10).default([]),
    notes: z.string().max(2000).optional(),
    responses: z.record(z.string().max(40), z.unknown()).default({}),
    locationIndex: z.number().int().min(0).max(10).optional(),
    phone: z
      .string()
      .trim()
      .transform((v) => v.replace(/[\s()-]/g, ""))
      .pipe(z.string().regex(/^\+[1-9]\d{6,14}$/, "Enter the number in international format, e.g. +14155550100"))
      .optional(),
    reservationUid: z.string().max(128).optional(),
    anyTime: z.boolean().default(false).describe("Book outside the host's availability (working hours, overrides, out of office, minimum notice, horizon and booking limits). Other bookings, buffers, holds and calendar conflicts still block."),
  })
  .strict();

export const apiRescheduleInput = z.object({ start: z.iso.datetime({ offset: true }), reason: z.string().trim().max(500).optional() }).strict();

export type ApiCreateInput = z.infer<typeof apiCreateInput>;
export type ApiRescheduleInput = z.infer<typeof apiRescheduleInput>;

/** A refusal that maps onto the API envelope; routes turn it into the answer. */
export class ApiWriteError extends Error {
  constructor(
    public readonly code: ApiErrorCode,
    message: string,
    public readonly details?: { path: string; issue: string }[],
  ) {
    super(message);
    this.name = "ApiWriteError";
  }
}

export type ApiWriteDeps = { cipher: Cipher; enqueue: typeof enqueue; now: number };
type Idem = { key: string; hash: string } | null;
export type ApiWriteResult = { booking: ApiBooking; replayed: boolean };

/** ADM-015: a guest on the server's blocklist; like the booker's message, it does not name the blocklist. */
export const BLOCKED_GUEST = "A guest's email address can't be used to book here.";

const FAILURE: Partial<Record<BookingFailure["code"], [ApiErrorCode, string]>> = {
  SLOT_UNAVAILABLE: ["slot_unavailable", "That time is no longer available."],
  BOOKER_LIMIT: ["slot_unavailable", "This attendee already holds the most upcoming bookings this event type allows."],
  EMAIL_DOMAIN: ["validation_failed", "Bookings from this email address are not accepted for this event."],
  BLOCKED: ["validation_failed", "This email address can't be used to book here."],
  INVALID_DURATION: ["validation_failed", "That duration isn't offered by this event type."],
  TOO_MANY_GUESTS: ["validation_failed", "Too many guests for this event type."],
  IN_PAST: ["validation_failed", "That time is in the past."],
  NO_SCHEDULE: ["validation_failed", "The host has no availability set up."],
  INVALID_RECURRENCE: ["validation_failed", "That number of occurrences isn't available."],
  RESCHEDULE_NOT_ALLOWED: ["conflict", "This booking can't be moved (it has started, is recurring, seated or cancelled)."],
  NOT_ALLOWED: ["conflict", "This booking can't be changed that way."],
  ALREADY_CANCELLED: ["conflict", "This booking is already cancelled."],
  NOT_FOUND: ["not_found", "No such booking or event type."],
  LINK_INVALID: ["not_found", "No such booking or event type."],
  PAUSED: ["booking_paused", HOST_PAUSED],
};

/** Whether `userId` is in the team. */
async function inTeam(db: Database, userId: string, teamId: string): Promise<boolean> {
  try {
    await requireMembership(db, userId, teamId);
    return true;
  } catch (error) {
    if (error instanceof TeamError) return false;
    throw error;
  }
}

/**
 * The event type the caller may book, as the booking page would resolve it: their own personal
 * event type, a team event type of a team they may manage (an admin any team, unless through an
 * app), or one they host in a team they are in. Disabled ones give null.
 */
export async function apiBookingTarget(db: Database, actor: TeamActor, eventTypeId: string): Promise<BookingTarget | null> {
  const callerId = actor.id;
  if (!eventTypeId || eventTypeId.length > 64) return null;
  const [row] = await db.select().from(eventType).where(and(eq(eventType.id, eventTypeId), eq(eventType.enabled, true)));
  if (!row) return null;
  if (!row.teamId) {
    if (row.ownerUserId !== callerId) return null;
    const [host] = await db.select().from(user).where(and(eq(user.id, callerId), eq(user.emailVerified, true), isNull(user.disabledAt)));
    if (!host) return null;
    const [view] = await loadEventTypeViews(db, [row]);
    return {
      kind: "user",
      eventType: view,
      host: { id: host.id, name: host.name, email: host.email, username: host.username ?? "", timeZone: host.timeZone, locale: host.locale, timeFormat: host.timeFormat, image: host.image },
      displayName: host.name,
      basePath: `/${host.username ?? ""}`,
    };
  }
  if (!(await mayTeam(db, actor, row.teamId, "manage"))) {
    if (!(await inTeam(db, callerId, row.teamId))) return null;
    const [hosts] = await db
      .select({ id: eventTypeHost.userId })
      .from(eventTypeHost)
      .where(and(eq(eventTypeHost.eventTypeId, row.id), eq(eventTypeHost.userId, callerId)));
    if (!hosts) return null;
  }
  const [owner] = await db.select({ slug: team.slug }).from(team).where(eq(team.id, row.teamId));
  return owner ? resolveBookingTarget(db, { team: owner.slug, slug: row.slug }) : null;
}

/** The booking view for a uid, whoever is its host (the caller may be a team manager who isn't). */
async function viewByUid(db: Database, caller: ApiCaller, uid: string, now: number): Promise<ApiBooking> {
  const [row] = await db.select({ organizerId: booking.organizerId }).from(booking).where(eq(booking.uid, uid));
  const found = row ? await getApiBooking(db, row.organizerId, uid, { ...(await apiContext(caller)), now }) : null;
  if (!found) throw new ApiWriteError("internal", "The booking could not be read back.");
  return found.view;
}

const chosen = (kind: ChosenLocation["kind"] | null, value: string | null): ChosenLocation | null => (kind ? { kind, value } : null);

/** Common tail of create and reschedule: runs `createBooking` and maps what it refuses. */
async function book(
  db: Database,
  caller: ApiCaller,
  target: BookingTarget,
  start: number,
  duration: number,
  booker: BookerInput,
  extra: Partial<CreateBookingInput>,
  idempotencyKey: string | undefined,
  deps: ApiWriteDeps,
): Promise<ApiWriteResult> {
  const { eventType: et, host, hosts } = target;
  try {
    const created = await createBooking(db, {
      host,
      eventType: et,
      start,
      durationMin: duration,
      booker,
      guests: [],
      now: deps.now,
      externalBusy: externalBusyFor(host, et.id),
      ...(hosts && {
        hosts,
        hostsLabel: target.displayName,
        externalBusyFor: (hostId: string) => externalBusyFor(hosts.find((h) => h.host.id === hostId)!.host, et.id),
      }),
      source: "api",
      actor: { userId: caller.user.id },
      idempotencyKey,
      onCommit: (tx, result) => queueCreatedEffects(tx, result, { cipher: deps.cipher, enqueue: deps.enqueue }),
      ...extra,
    });
    return { booking: await viewByUid(db, caller, created.booking.uid, deps.now), replayed: false };
  } catch (error) {
    if (!(error instanceof BookingFailure)) throw error;
    if (error.code === "DUPLICATE") {
      // A retry whose idempotency claim was reclaimed after a crash: answer with the booking it made.
      const uid = error.detail ?? (idempotencyKey ? await uidForKey(db, et.id, idempotencyKey) : undefined);
      if (idempotencyKey && uid) return { booking: await viewByUid(db, caller, uid, deps.now), replayed: true };
      throw new ApiWriteError("conflict", "This attendee already has a booking at that time.");
    }
    if (error.code === "BLOCKED" && error.detail === "guest") throw new ApiWriteError("validation_failed", BLOCKED_GUEST, [{ path: "guests", issue: "not accepted" }]);
    const mapped = FAILURE[error.code];
    throw new ApiWriteError(mapped?.[0] ?? "conflict", mapped?.[1] ?? "This booking can't be changed that way.");
  }
}

async function uidForKey(db: Database, eventTypeId: string, key: string): Promise<string | undefined> {
  const [row] = await db.select({ uid: booking.uid }).from(booking).where(and(eq(booking.eventTypeId, eventTypeId), eq(booking.idempotencyKey, key)));
  return row?.uid;
}

export async function createApiBooking(db: Database, caller: ApiCaller, input: ApiCreateInput, idem: Idem, deps: ApiWriteDeps): Promise<ApiWriteResult> {
  // Limits first, as the booking page does: the same counters, so the API is no way around them.
  if (await overLimit("bookPerEmail", input.attendee.email)) throw new ApiWriteError("rate_limited", "Too many bookings for this email address. Try again later.");
  for (const guest of new Set(input.guests)) {
    if (await overLimit("bookAsGuest", guest)) throw new ApiWriteError("rate_limited", "Too many bookings list this guest. Try again later.");
  }
  const target = await apiBookingTarget(db, actorOf(caller), input.eventTypeId);
  if (!target) throw new ApiWriteError("not_found", "No such event type of yours.");
  const et = target.eventType;

  const answers = answersSchema(et.questions).safeParse(input.responses);
  if (!answers.success) {
    throw new ApiWriteError("validation_failed", "Invalid answers.", issues(answers.error).map((i) => ({ path: `responses.${i.path}`, issue: i.issue })));
  }
  let name = input.attendee.name;
  if (et.splitName) {
    const { firstName, lastName } = input.attendee;
    if (!firstName || !lastName) throw new ApiWriteError("validation_failed", "This event type asks for firstName and lastName.", [{ path: "attendee", issue: "firstName and lastName are required" }]);
    name = `${firstName} ${lastName}`;
  }
  let location: ChosenLocation | null;
  try {
    location = resolveLocation(et.locations, { index: input.locationIndex, phone: input.phone }, { jitsiBaseUrl: getEnv().JITSI_BASE_URL, eventSlug: et.slug });
  } catch (error) {
    if (error instanceof LocationChoiceError) throw new ApiWriteError("validation_failed", error.field === "phone" ? "A phone number is required for this location." : "Unknown location.", [{ path: error.field === "phone" ? "phone" : "locationIndex", issue: "invalid" }]);
    throw error;
  }
  const a = input.attendee;
  const booker: BookerInput = { name, firstName: a.firstName, lastName: a.lastName, email: a.email, timeZone: a.timeZone, locale: a.locale ?? "en", phone: location?.kind === "phone_attendee" ? input.phone : undefined };
  return book(
    db,
    caller,
    target,
    Date.parse(input.start),
    input.duration ?? et.durationMinutes,
    booker,
    {
      guests: input.guests.filter((g) => g !== a.email),
      notes: input.notes,
      responses: answers.data,
      location,
      holdToken: input.reservationUid,
      ...(input.anyTime && { anyTime: { actor: actorOf(caller) } }),
    },
    idem ? hashToken(`${caller.user.id}:${idem.key}:${idem.hash}`) : undefined,
    deps,
  );
}

export async function rescheduleApiBooking(db: Database, caller: ApiCaller, uid: string, input: ApiRescheduleInput, idem: Idem, deps: ApiWriteDeps): Promise<ApiWriteResult> {
  const found = await getApiBooking(db, caller.user.id, uid, { ...(await apiContext(caller)), now: deps.now });
  if (!found) throw new ApiWriteError("not_found", "No such booking of yours.");
  const [old] = await db.select().from(booking).where(eq(booking.id, found.id));
  const people = await db.select().from(attendee).where(eq(attendee.bookingId, found.id));
  const booker = people.find((p) => !p.isGuest);
  const target = await apiBookingTarget(db, actorOf(caller), old.eventTypeId);
  if (!booker || !target) throw new ApiWriteError("not_found", "No such booking of yours.");
  const start = Date.parse(input.start);
  return book(
    db,
    caller,
    target,
    start,
    Math.round((old.endAt.getTime() - old.startAt.getTime()) / 60_000),
    { name: booker.name, firstName: booker.firstName ?? undefined, lastName: booker.lastName ?? undefined, email: booker.email, timeZone: booker.timeZone, locale: booker.locale, phone: booker.phone ?? undefined },
    {
      notes: old.notes ?? undefined,
      responses: old.responses ?? {},
      location: chosen(old.locationKind, old.locationValue),
      reschedule: { uid, byHostId: caller.user.id },
      rescheduleReason: input.reason,
    },
    idem ? hashToken(`${caller.user.id}:reschedule:${uid}:${idem.key}:${idem.hash}`) : undefined,
    deps,
  );
}

/** Runs a write and answers in the envelope: 201 with the booking, or the refusal. */
export async function writeResponse(request: Request, run: () => Promise<ApiWriteResult>): Promise<Response> {
  try {
    const { booking: view, replayed } = await run();
    return ok(request, view, { status: 201, headers: replayed ? { "Idempotent-Replayed": "true" } : undefined });
  } catch (error) {
    if (error instanceof ApiWriteError) return fail(request, error.code, error.message, { details: error.details });
    throw error;
  }
}
