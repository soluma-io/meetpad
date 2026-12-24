import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/db/client";
import { slotReservation } from "@/db/schema";
import { BookingFailure, HOLD_TTL_MS } from "@/features/bookings/server/core";
import { explainDay } from "@/features/bookings/server/explain";
import type { BookingTarget } from "@/features/bookings/server/targets";
import { getAvailableSlots, getTeamSlots, holdSlot } from "@/features/bookings/server/service";
import { cachedExternalBusyFor, externalBusyFor } from "@/features/calendars/server/runtime";
import { bookingPaused } from "@/features/hosted/server/account";
import { HOST_PAUSED } from "@/features/hosted/server/pause";
import { mayTeam } from "@/features/teams/server/actor";
import type { ApiCaller } from "@/lib/api/auth";
import { fail } from "@/lib/api/respond";
import { addDays, formatDate, isValidTimeZone, localDateOf } from "@/lib/availability/tz";
import type { ExclusionReason } from "@/lib/availability/types";
import { hashToken, randomToken } from "@/lib/ids";
import { ApiWriteError, apiBookingTarget } from "./booking-create";
import { actorOf } from "./route-kit";

/** Slots and slot reservations through the REST API (API-009). */

const DAY = 86_400_000;
export const MAX_WINDOW_DAYS = 45;

export const slotsQuery = z
  .object({
    eventTypeId: z.string().min(1).max(64),
    start: z.iso.datetime({ offset: true }),
    end: z.iso.datetime({ offset: true }),
    duration: z.coerce.number().int().positive().optional(),
    timeZone: z.string().refine(isValidTimeZone, "Unknown time zone").default("UTC"),
    explain: z.enum(["true", "false"]).default("false"),
  })
  .refine((q) => Date.parse(q.end) > Date.parse(q.start) && Date.parse(q.end) - Date.parse(q.start) <= MAX_WINDOW_DAYS * DAY, {
    message: `The window must end after it starts and be at most ${MAX_WINDOW_DAYS} days`,
    path: ["end"],
  });

export type SlotsQuery = z.infer<typeof slotsQuery>;

export const reserveInput = z.object({ eventTypeId: z.string().min(1).max(64), start: z.iso.datetime({ offset: true }), duration: z.number().int().positive().optional() }).strict();
export type ReserveInput = z.infer<typeof reserveInput>;

export type ApiSlots = { slots: { start: string; end: string; seats?: number }[]; excluded?: { start: string; reason: ExclusionReason }[] };

const iso = (ms: number) => new Date(ms).toISOString();

function refusal(error: unknown): never {
  if (!(error instanceof BookingFailure)) throw error;
  if (error.code === "SLOT_UNAVAILABLE") throw new ApiWriteError("slot_unavailable", "That time is no longer available.");
  if (error.code === "INVALID_DURATION") throw new ApiWriteError("validation_failed", "That duration isn't offered by this event type.");
  if (error.code === "IN_PAST") throw new ApiWriteError("validation_failed", "That time is in the past.");
  if (error.code === "NO_SCHEDULE") throw new ApiWriteError("validation_failed", "The host has no availability set up.");
  if (error.code === "PAUSED") throw new ApiWriteError("booking_paused", HOST_PAUSED);
  throw new ApiWriteError("conflict", "That time can't be reserved.");
}

export type TargetSlot = { start: number; end: number; seatsRemaining?: number };

/**
 * The free times of a booking target in a window: the API's slots and the Bookings sheet's "+ Booking" read
 * them here, after their own access check. A team target asks every host; calendars are read from the cache.
 */
export async function slotsOfTarget(db: Database, target: BookingTarget, q: { durationMin: number; start: number; end: number; now: number }): Promise<TargetSlot[]> {
  const { eventType, host, hosts } = target;
  const request = { eventType, durationMin: q.durationMin, window: { start: q.start, end: q.end }, now: q.now };
  return hosts
    ? getTeamSlots(db, { ...request, hosts, externalBusyFor: (hostId) => cachedExternalBusyFor(hosts.find((h) => h.host.id === hostId)!.host, eventType.id) })
    : getAvailableSlots(db, { ...request, host, externalBusy: cachedExternalBusyFor(host, eventType.id) });
}

/** Slots of an event type the caller may book; with `explain`, why each other time is not offered. */
export async function listApiSlots(db: Database, caller: ApiCaller, query: SlotsQuery, now: number): Promise<ApiSlots> {
  const target = await apiBookingTarget(db, actorOf(caller), query.eventTypeId);
  if (!target) throw new ApiWriteError("not_found", "No such event type of yours.");
  if (await bookingPaused(db, now)) throw new ApiWriteError("booking_paused", HOST_PAUSED);
  const { eventType, host, hosts } = target;
  const wantsReasons = query.explain === "true";
  if (wantsReasons) {
    // Reasons name the hosts' own calendars, so only the owner or the team's managers see them (AVL-008).
    if (eventType.teamId && !(await mayTeam(db, actorOf(caller), eventType.teamId, "manage"))) throw new ApiWriteError("forbidden", "Your role in this team doesn't allow that.");
  }
  const start = Date.parse(query.start);
  const end = Date.parse(query.end);
  const durationMin = query.duration ?? eventType.durationMinutes;
  let found: TargetSlot[];
  try {
    found = await slotsOfTarget(db, target, { durationMin, start, end, now });
  } catch (error) {
    refusal(error);
  }
  const slots = found.map((s) => ({ start: iso(s.start), end: iso(s.end), ...(s.seatsRemaining !== undefined && { seats: s.seatsRemaining }) }));
  if (!wantsReasons) return { slots };

  // ceiling: one explainDay per host and day (at most 47 days); a team's common schedule (TEAM-016)
  // is not read here, each host's own schedule explains. Upgrade path: an explain mode in the engine.
  const offered = new Set(found.map((s) => s.start));
  const reasons = new Map<number, ExclusionReason>();
  const plans = hosts ?? [{ host, scheduleId: undefined as string | null | undefined }];
  for (const plan of plans) {
    for (let day = localDateOf(start - DAY, query.timeZone); formatDate(day) <= formatDate(localDateOf(end + DAY, query.timeZone)); day = addDays(day, 1)) {
      const explained = await explainDay(db, {
        host: plan.host,
        eventType,
        date: formatDate(day),
        now,
        externalBusy: cachedExternalBusyFor(plan.host, eventType.id),
        ...(hosts && { scheduleId: plan.scheduleId, revealSources: false }),
      });
      for (const s of explained.slots) {
        if (s.status !== "available" && s.start >= start && s.start < end && !offered.has(s.start) && !reasons.has(s.start)) reasons.set(s.start, s.status);
      }
    }
  }
  const excluded = [...reasons].toSorted(([a], [b]) => a - b).map(([at, reason]) => ({ start: iso(at), reason }));
  return { slots, excluded };
}

/** Holds a slot of a personal event type so nobody else can book it while the caller fills in a form. */
export async function reserveApiSlot(db: Database, caller: ApiCaller, input: ReserveInput, now: number): Promise<{ reservationUid: string; expiresAt: string }> {
  const target = await apiBookingTarget(db, actorOf(caller), input.eventTypeId);
  if (!target) throw new ApiWriteError("not_found", "No such event type of yours.");
  // `holdSlot` holds one host only; a team slot's host is chosen at booking time.
  if (target.hosts || target.eventType.teamId) throw new ApiWriteError("validation_failed", "Team event types can't be reserved");
  const token = randomToken(32);
  try {
    await holdSlot(db, {
      host: target.host,
      eventType: target.eventType,
      start: Date.parse(input.start),
      durationMin: input.duration ?? target.eventType.durationMinutes,
      token,
      now,
      externalBusy: externalBusyFor(target.host, target.eventType.id),
    });
  } catch (error) {
    refusal(error);
  }
  return { reservationUid: token, expiresAt: iso(now + HOLD_TTL_MS) };
}

/** Frees a reservation held for an event type the caller may book; anything else is `not_found`. */
export async function releaseApiSlot(db: Database, caller: ApiCaller, reservationUid: string): Promise<void> {
  const hash = hashToken(reservationUid);
  const [row] = await db.select().from(slotReservation).where(eq(slotReservation.sessionTokenHash, hash));
  const target = row ? await apiBookingTarget(db, actorOf(caller), row.eventTypeId) : null;
  const holds = target && (target.host.id === row.userId || target.hosts?.some((h) => h.host.id === row.userId));
  if (!row || !holds) throw new ApiWriteError("not_found", "No such reservation.");
  await db.delete(slotReservation).where(and(eq(slotReservation.sessionTokenHash, hash), eq(slotReservation.userId, row.userId)));
}

/** Runs a handler and answers an `ApiWriteError` in the envelope; anything else goes to `withCaller`. */
export async function answering(request: Request, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ApiWriteError) return fail(request, error.code, error.message, { details: error.details });
    throw error;
  }
}
