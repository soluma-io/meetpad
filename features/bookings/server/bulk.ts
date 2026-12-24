import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { attendee, booking } from "@/db/schema";
import { type BookingActionJobs, askNewTime } from "@/features/api/server/booking-actions";
import { mayTeam, type TeamActor } from "@/features/teams/server/actor";
import type { Cipher } from "@/lib/crypto/encryption";
import { BookingFailure, isHostOf } from "./core";
import { setNoShow } from "./decisions";
import { cancelByHost, cancelByTeamAdmin } from "./service";

/**
 * Bulk booking actions (BKG-015). Each id runs through the same service as the single action, in
 * its own transaction: one failure never undoes the others, and each item queues its own jobs.
 */

export { MAX_BULK } from "../bulk-limit";
import { MAX_BULK } from "../bulk-limit";

export type BulkItemResult =
  | { bookingId: string; ok: true }
  | { bookingId: string; ok: false; code: BookingFailure["code"] | "FORBIDDEN" };

/** Drops repeated ids and refuses an oversized request before anything runs. */
function distinctIds(ids: readonly string[]): string[] {
  const unique = [...new Set(ids)];
  if (unique.length > MAX_BULK) throw new RangeError(`At most ${MAX_BULK} bookings at a time.`);
  return unique;
}

/** One item at a time, in order; a typed booking failure becomes that item's result. */
async function eachItem(ids: string[], run: (bookingId: string) => Promise<void>): Promise<BulkItemResult[]> {
  const out: BulkItemResult[] = [];
  for (const bookingId of ids) {
    try {
      await run(bookingId);
      out.push({ bookingId, ok: true });
    } catch (error) {
      if (!(error instanceof BookingFailure)) throw error;
      out.push({ bookingId, ok: false, code: error.code });
    }
  }
  return out;
}

/** The ids the actor hosts. */
async function hostedBy(db: Database, actorId: string, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await db.select({ id: booking.id }).from(booking).where(and(inArray(booking.id, ids), isHostOf(actorId)));
  return new Set(rows.map((r) => r.id));
}

/** The team an event type's bookings belong to: its own, or its managed template's. */
async function teamOf(db: Database, bookingId: string): Promise<string | null> {
  const res = await db.execute<{ team_id: string | null }>(sql`
    SELECT COALESCE(et.team_id, p.team_id) AS team_id
    FROM booking b
    JOIN event_type et ON et.id = b.event_type_id
    LEFT JOIN event_type p ON p.id = et.parent_id
    WHERE b.id = ${bookingId}`);
  return res.rows[0]?.team_id ?? null;
}

export async function bulkCancel(
  db: Database,
  jobs: BookingActionJobs,
  input: { actorId: TeamActor; bookingIds: string[]; reason?: string; now: number },
): Promise<BulkItemResult[]> {
  const ids = distinctIds(input.bookingIds);
  const hosted = await hostedBy(db, input.actorId.id, ids);
  const onCommit = (tx: Parameters<BookingActionJobs["bookingProcess"]>[0], cancelled: { id: string }) => jobs.bookingProcess(tx, { bookingId: cancelled.id, event: "cancelled" });
  return eachItem(ids, async (bookingId) => {
    if (hosted.has(bookingId)) {
      await cancelByHost(db, { hostId: input.actorId.id, bookingId, reason: input.reason, now: input.now, onCommit });
      return;
    }
    const teamId = await teamOf(db, bookingId);
    if (!teamId || !(await mayTeam(db, input.actorId, teamId, "manage"))) throw new BookingFailure("NOT_FOUND");
    await cancelByTeamAdmin(db, { actorId: input.actorId, teamId, bookingId, reason: input.reason, now: input.now, onCommit });
  });
}

export async function bulkRequestReschedule(
  db: Database,
  cipher: Cipher,
  jobs: BookingActionJobs,
  input: { actorId: string; bookingIds: string[]; message?: string; now: number; appUrl: string },
): Promise<BulkItemResult[]> {
  const ids = distinctIds(input.bookingIds);
  const hosted = await hostedBy(db, input.actorId, ids);
  return eachItem(ids, async (bookingId) => {
    if (!hosted.has(bookingId)) throw new BookingFailure("NOT_FOUND");
    await askNewTime(db, cipher, jobs, { bookingId, hostId: input.actorId, message: input.message, now: input.now, appUrl: input.appUrl });
  });
}

export async function bulkNoShow(
  db: Database,
  jobs: BookingActionJobs,
  input: { actorId: string; bookingIds: string[]; who: "host" | "attendees"; noShow: boolean; now: number },
): Promise<BulkItemResult[]> {
  const ids = distinctIds(input.bookingIds);
  const hosted = await hostedBy(db, input.actorId, ids);
  return eachItem(ids, async (bookingId) => {
    if (!hosted.has(bookingId)) throw new BookingFailure("NOT_FOUND");
    const base = { bookingId, hostId: input.actorId, noShow: input.noShow, now: input.now };
    if (input.who === "host") {
      await setNoShow(db, { ...base, target: "host" });
    } else {
      const people = await db.select({ id: attendee.id }).from(attendee).where(and(eq(attendee.bookingId, bookingId), eq(attendee.isGuest, false)));
      if (!people.length) throw new BookingFailure("NOT_FOUND");
      for (const person of people) await setNoShow(db, { ...base, target: { attendeeId: person.id } });
    }
    await jobs.noShowChanged(bookingId);
  });
}
