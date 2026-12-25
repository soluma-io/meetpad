import { and, type SQL, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { booking } from "@/db/schema";
import { SYSTEM_REASONS, type SystemReason } from "@/features/bookings/event-name";
import { isHostOf } from "@/features/bookings/server/core";
import { teamBookingWhere } from "@/features/bookings/server/team-list";
import { reasonFor } from "@/features/bookings/server/wording";
import type { InsightsRange } from "../range";
import type { InsightsScope } from "./scope";

/**
 * Insights are live SQL aggregates over `booking` (ADR-0012). Every query counts bookings that start in
 * `[range.start, range.end)`. "Booked" means status `accepted`; a booking cancelled by a reschedule
 * (`rescheduled`) is a move, not a cancellation, so it shows only in the rescheduled figure.
 */

/** `now` (epoch ms) splits finished from upcoming bookings; it defaults to the end of the range. */
export type QueryRange = InsightsRange & { now?: number };

export type Kpis = { created: number; completed: number; cancelled: number; rescheduled: number; noShowHost: number; noShowAttendee: number; reassigned: number };

const at = (ms: number) => sql`to_timestamp(${ms / 1000})`;

function scopeWhere(scope: InsightsScope): SQL {
  if (scope.kind === "self") return isHostOf(scope.userId);
  return and(teamBookingWhere(scope.teamId), scope.memberId ? isHostOf(scope.memberId) : undefined) as SQL;
}

/** The `booking` rows a request covers: the time range, the scope and an optional event type. */
export function bookingFilter(scope: InsightsScope, range: QueryRange, eventTypeId: string | null): SQL {
  return and(
    sql`${booking.startAt} >= ${at(range.start)} AND ${booking.startAt} < ${at(range.end)}`,
    scopeWhere(scope),
    eventTypeId ? sql`${booking.eventTypeId} = ${eventTypeId}` : undefined,
  ) as SQL;
}

const booked = sql`${booking.status} = 'accepted'`;
const cancelledOutright = sql`${booking.status} = 'cancelled' AND NOT ${booking.rescheduled}`;

/** The KPI statement, exported so a test can ask Postgres for its plan. */
export function kpisSql(scope: InsightsScope, range: QueryRange, eventTypeId: string | null): SQL {
  const now = at(range.now ?? range.end);
  return sql`
    SELECT
      count(*)::int AS "created",
      (count(*) FILTER (WHERE ${booked} AND ${booking.endAt} <= ${now}))::int AS "completed",
      (count(*) FILTER (WHERE ${cancelledOutright}))::int AS "cancelled",
      (count(*) FILTER (WHERE ${booking.rescheduled}))::int AS "rescheduled",
      (count(*) FILTER (WHERE ${booking.hostNoShow}))::int AS "noShowHost",
      (count(*) FILTER (WHERE EXISTS (SELECT 1 FROM attendee a WHERE a.booking_id = ${booking.id} AND a.no_show)))::int AS "noShowAttendee",
      (count(*) FILTER (WHERE EXISTS (SELECT 1 FROM booking_reassignment r WHERE r.booking_id = ${booking.id})))::int AS "reassigned"
    FROM booking
    WHERE ${bookingFilter(scope, range, eventTypeId)}`;
}

export async function kpis(db: Database, scope: InsightsScope, range: QueryRange, eventTypeId: string | null): Promise<Kpis> {
  const result = await db.execute<Record<keyof Kpis, number>>(kpisSql(scope, range, eventTypeId));
  const row = result.rows[0];
  return {
    created: Number(row?.created ?? 0),
    completed: Number(row?.completed ?? 0),
    cancelled: Number(row?.cancelled ?? 0),
    rescheduled: Number(row?.rescheduled ?? 0),
    noShowHost: Number(row?.noShowHost ?? 0),
    noShowAttendee: Number(row?.noShowAttendee ?? 0),
    reassigned: Number(row?.reassigned ?? 0),
  };
}

/** Buckets that hold no bookings are left out; the caller fills the gaps it wants to draw. */
export async function bookingsOverTime(
  db: Database,
  scope: InsightsScope,
  range: QueryRange,
  eventTypeId: string | null,
  bucket: "day" | "week" | "month",
): Promise<{ bucket: string; accepted: number; cancelled: number }[]> {
  const local = sql`date_trunc(${bucket}::text, ${booking.startAt} AT TIME ZONE ${range.tz}::text)`;
  const result = await db.execute<{ bucket: string; accepted: number; cancelled: number }>(sql`
    SELECT to_char(${local}, 'YYYY-MM-DD') AS "bucket",
      (count(*) FILTER (WHERE ${booked}))::int AS "accepted",
      (count(*) FILTER (WHERE ${cancelledOutright}))::int AS "cancelled"
    FROM booking
    WHERE ${bookingFilter(scope, range, eventTypeId)}
    GROUP BY 1 ORDER BY 1`);
  return result.rows.map((r) => ({ bucket: r.bucket, accepted: Number(r.accepted), cancelled: Number(r.cancelled) }));
}

/**
 * Booked bookings per host, most first. A collective booking counts for every host on it. Team scope
 * lists every member, including those with none, so the least-booked are visible. `weight` is the
 * member's round-robin weight on the filtered event type, or null when no event type is filtered.
 */
export async function byMember(
  db: Database,
  scope: InsightsScope,
  range: QueryRange,
  eventTypeId: string | null,
): Promise<{ userId: string; name: string; bookings: number; weight: number | null; sharePct: number; noShows: number }[]> {
  const members =
    scope.kind === "self"
      ? sql`SELECT ${scope.userId}::text AS user_id`
      : sql`SELECT user_id FROM membership WHERE team_id = ${scope.teamId}${scope.memberId ? sql` AND user_id = ${scope.memberId}` : sql``}`;
  // A team report names weights on the team's own event types only: a member's weight on another team's is that
  // team's business. A person's own report may show their own weight anywhere.
  const weightOn =
    scope.kind === "team" ? sql` AND EXISTS (SELECT 1 FROM event_type et LEFT JOIN event_type p ON p.id = et.parent_id WHERE et.id = h.event_type_id AND COALESCE(et.team_id, p.team_id) = ${scope.teamId})` : sql``;
  const weight = eventTypeId
    ? sql`(SELECT h.weight FROM event_type_host h WHERE h.event_type_id = ${eventTypeId} AND h.user_id = u.id${weightOn})`
    : sql`NULL::int`;
  const result = await db.execute<{ userId: string; name: string; bookings: number; weight: number | null; noShows: number }>(sql`
    SELECT u.id AS "userId", u.name AS "name", count(x.id)::int AS "bookings", ${weight} AS "weight",
      (count(x.id) FILTER (WHERE x.host_no_show))::int AS "noShows"
    FROM (${members}) m
    JOIN "user" u ON u.id = m.user_id
    LEFT JOIN (
      SELECT bh.user_id, booking.id, booking.host_no_show
      FROM booking JOIN booking_host bh ON bh.booking_id = booking.id
      WHERE ${bookingFilter(scope, range, eventTypeId)} AND ${booked}
    ) x ON x.user_id = u.id
    GROUP BY u.id, u.name
    ORDER BY 3 DESC, u.name, u.id`);
  const total = result.rows.reduce((sum, r) => sum + Number(r.bookings), 0);
  return result.rows.map((r) => ({
    userId: r.userId,
    name: r.name,
    bookings: Number(r.bookings),
    weight: r.weight === null ? null : Number(r.weight),
    sharePct: total === 0 ? 0 : Math.round((Number(r.bookings) / total) * 1000) / 10,
    noShows: Number(r.noShows),
  }));
}

/** The 20 most booked event types. */
export async function byEventType(
  db: Database,
  scope: InsightsScope,
  range: QueryRange,
  eventTypeId: string | null,
): Promise<{ eventTypeId: string; title: string; bookings: number }[]> {
  const result = await db.execute<{ eventTypeId: string; title: string; bookings: number }>(sql`
    SELECT et.id AS "eventTypeId", et.title AS "title", count(*)::int AS "bookings"
    FROM booking JOIN event_type et ON et.id = booking.event_type_id
    WHERE ${bookingFilter(scope, range, eventTypeId)} AND ${booked}
    GROUP BY et.id, et.title
    ORDER BY 3 DESC, et.title, et.id
    LIMIT 20`);
  return result.rows.map((r) => ({ eventTypeId: r.eventTypeId, title: r.title, bookings: Number(r.bookings) }));
}

/** Booked bookings by local weekday (0 = Sunday) and start hour in the viewer's zone. */
export async function busiest(
  db: Database,
  scope: InsightsScope,
  range: QueryRange,
  eventTypeId: string | null,
): Promise<{ weekday: number; hour: number; bookings: number }[]> {
  const local = sql`${booking.startAt} AT TIME ZONE ${range.tz}::text`;
  const result = await db.execute<{ weekday: number; hour: number; bookings: number }>(sql`
    SELECT extract(dow FROM ${local})::int AS "weekday", extract(hour FROM ${local})::int AS "hour", count(*)::int AS "bookings"
    FROM booking
    WHERE ${bookingFilter(scope, range, eventTypeId)} AND ${booked}
    GROUP BY 1, 2
    ORDER BY 3 DESC, 1, 2`);
  return result.rows.map((r) => ({ weekday: Number(r.weekday), hour: Number(r.hour), bookings: Number(r.bookings) }));
}

const SYSTEM_KEYS = Object.keys(SYSTEM_REASONS) as SystemReason[];

/**
 * The app's own reason for a cancel, by its key (`systemReason` in SQL): the key kept in `wording`, or
 * the account-deletion words of a system cancel from before it was kept. Null for a person's reason.
 */
const systemReasonSql = sql<SystemReason | null>`
  CASE
    WHEN ${booking.wording}->>'reason' IN (${sql.join(SYSTEM_KEYS.map((k) => sql`${k}`), sql`, `)}) THEN ${booking.wording}->>'reason'
    WHEN ${booking.cancelledBy} = 'system' AND ${booking.cancellationReason} = ${SYSTEM_REASONS.account_deleted} THEN 'account_deleted'
  END`;

/**
 * The 10 most common cancellation reasons. A person's are trimmed and lower-cased so "Sick" and "sick "
 * group; the app's own group by their key and read in `locale`, the reader's language.
 */
export async function cancellationReasons(
  db: Database,
  scope: InsightsScope,
  range: QueryRange,
  eventTypeId: string | null,
  locale = "en",
): Promise<{ reason: string; count: number }[]> {
  const result = await db.execute<{ system: SystemReason | null; reason: string | null; count: number }>(sql`
    SELECT "system", CASE WHEN "system" IS NULL THEN "typed" END AS "reason", count(*)::int AS "count"
    FROM (
      SELECT ${systemReasonSql} AS "system", lower(btrim(${booking.cancellationReason})) AS "typed"
      FROM booking
      WHERE ${bookingFilter(scope, range, eventTypeId)} AND ${cancelledOutright}
    ) r
    WHERE "system" IS NOT NULL OR "typed" <> ''
    GROUP BY 1, 2
    ORDER BY 3 DESC, 1 NULLS LAST, 2
    LIMIT 10`);
  return result.rows.map((r) => ({
    reason: r.system ? (reasonFor({ wording: { reason: r.system }, cancellationReason: null, cancelledBy: null }, locale) ?? r.system) : (r.reason ?? ""),
    count: Number(r.count),
  }));
}
