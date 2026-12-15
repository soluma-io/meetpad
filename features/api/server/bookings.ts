import { and, asc, eq, gt, gte, inArray, lt, or } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/db/client";
import { attendee, booking, eventType, eventTypeQuestion, team } from "@/db/schema";
import { hostBookingUrl } from "@/features/bookings/booking-link";
import { canRequestReschedule } from "@/features/bookings/reschedulable";
import { ACTIVE, isHostOf } from "@/features/bookings/server/core";
import { LOCATION_LABELS, type LocationKind } from "@/features/event-types/schemas";
import { apiPayment, type HostPayment } from "@/features/payments/host-view";
import { paymentsByBooking } from "@/features/payments/server/summaries";
import { bookingTeamOn } from "@/features/bookings/server/booking-team";
import { serverIcalUidDomain } from "@/lib/tenant/ical-uid";

/** Bookings as the REST API shows them to their host (API-009): read, list, filter. */

export const BOOKING_STATUSES = ["accepted", "pending", "awaiting_payment", "cancelled", "rejected"] as const;
type Status = (typeof BOOKING_STATUSES)[number];

const isoTime = z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v)), "must be an ISO 8601 time").transform((v) => Date.parse(v));

export const bookingListQuery = z
  .object({
    from: isoTime.optional(),
    to: isoTime.optional(),
    status: z
      .string()
      .max(100)
      .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean))
      .pipe(z.array(z.enum(BOOKING_STATUSES)).min(1))
      .optional(),
    updatedSince: isoTime.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().max(200).optional(),
  })
  .strict();

export type BookingListQuery = z.infer<typeof bookingListQuery>;

/** Opaque cursor: the last row's start and id, base64url. */
export function encodeCursor(startAt: Date, id: string): string {
  return Buffer.from(JSON.stringify([startAt.toISOString(), id])).toString("base64url");
}

export function decodeCursor(cursor: string): { start: Date; id: string } | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== "string" || typeof value[1] !== "string") return null;
    const start = new Date(value[0]);
    return Number.isNaN(start.getTime()) ? null : { start, id: value[1] };
  } catch {
    return null;
  }
}

const VIDEO_KINDS = new Set(["meeting_server", "jitsi", "google_meet", "ms_teams", "zoom", "link"]);

function httpLink(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

type Row = typeof booking.$inferSelect;
type Ctx = { appUrl: string; meetingServerName: string | null; now?: number };
type Policy = { disableRescheduling: boolean; seatsPerSlot: number | null };

/**
 * What the host can still do with a booking right now, by the same rules the dashboard's buttons
 * follow (BKG-010, BKG-012, BKG-013), so an app shows only what will work.
 */
export function bookingActions(row: Pick<Row, "status" | "startAt" | "endAt" | "recurringSeriesId" | "manageTokenSealed">, policy: Policy, now: number) {
  const running = row.endAt.getTime() > now;
  return {
    confirm: row.status === "pending" && row.startAt.getTime() > now,
    reject: row.status === "pending",
    cancel: (ACTIVE as readonly string[]).includes(row.status) && running,
    requestReschedule: (row.status === "accepted" || row.status === "pending") && running && canRequestReschedule(row, policy),
    noShow: row.status === "accepted" && row.startAt.getTime() <= now,
  };
}

export function locationOf(kind: Row["locationKind"], value: string | null, meetingServerName: string | null) {
  if (!kind) return null;
  const label = kind === "meeting_server" && meetingServerName ? meetingServerName : (LOCATION_LABELS[kind as LocationKind] ?? "Phone call");
  return { kind, label, value };
}

export type ApiBooking = ReturnType<typeof serializeBooking>;

export function serializeBooking(
  row: Row,
  extra: {
    eventTitle: string;
    teamName: string | null;
    attendees: (typeof attendee.$inferSelect)[];
    questionLabels: Record<string, string>;
    policy?: Policy;
    /** The booking this one replaced when the invitee moved it (BKG-009). */
    previous?: { uid: string; startAt: Date; endAt: Date } | null;
    /** Paid event types (PAY-005): the latest payment. */
    payment?: HostPayment | null;
  },
  ctx: Ctx,
) {
  const answers = Object.entries(row.responses ?? {})
    .filter(([key, v]) => extra.questionLabels[key] && v !== "" && v !== undefined)
    .map(([key, v]) => ({ label: extra.questionLabels[key], value: Array.isArray(v) ? v.join(", ") : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v) }));
  const joinUrl = row.locationKind && VIDEO_KINDS.has(row.locationKind) ? httpLink(row.locationValue) : null;
  return {
    uid: row.uid,
    // The UID of the booking's event in calendars (sync.ts, the ICS files): the server's domain,
    // never the organization's host, so an app matches the two without knowing either.
    calendarUid: `${row.icalUid}@${serverIcalUidDomain(ctx.appUrl)}`,
    title: row.title,
    status: row.status as Status,
    start: row.startAt.toISOString(),
    end: row.endAt.toISOString(),
    timeZone: row.timeZone,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    eventType: { id: row.eventTypeId, title: extra.eventTitle },
    team: extra.teamName ? { name: extra.teamName } : null,
    location: locationOf(row.locationKind, row.locationValue, ctx.meetingServerName),
    joinUrl,
    attendees: extra.attendees.map((a) => ({ name: a.name, email: a.email, timeZone: a.timeZone, isGuest: a.isGuest, noShow: a.noShow })),
    notes: row.notes,
    answers,
    rescheduled: row.rescheduled,
    rescheduledFrom: extra.previous ? { uid: extra.previous.uid, start: extra.previous.startAt.toISOString(), end: extra.previous.endAt.toISOString() } : null,
    rescheduleRequested: row.rescheduleRequestedAt !== null,
    rescheduleRequest: row.rescheduleRequestedAt ? { at: row.rescheduleRequestedAt.toISOString(), message: row.rescheduleRequestMessage } : null,
    hostNoShow: row.hostNoShow,
    actions: bookingActions(row, extra.policy ?? { disableRescheduling: true, seatsPerSlot: null }, ctx.now ?? Date.now()),
    cancellation: row.status === "cancelled" ? { by: row.cancelledBy, reason: row.cancellationReason } : null,
    rejectionReason: row.status === "rejected" ? row.rejectionReason : null,
    payment: apiPayment(extra.payment),
    links: { dashboard: hostBookingUrl(ctx.appUrl, row.uid), page: `${ctx.appUrl}/booking/${encodeURIComponent(row.uid)}` },
  };
}

async function details(db: Database, rows: { booking: Row; eventTitle: string; teamName: string | null; disableRescheduling: boolean; seatsPerSlot: number | null }[], ctx: Ctx) {
  const ids = rows.map((r) => r.booking.id);
  const typeIds = [...new Set(rows.map((r) => r.booking.eventTypeId))];
  const [people, questions, payments] = ids.length
    ? await Promise.all([
        db.select().from(attendee).where(inArray(attendee.bookingId, ids)).orderBy(asc(attendee.createdAt)),
        db.select({ eventTypeId: eventTypeQuestion.eventTypeId, key: eventTypeQuestion.key, label: eventTypeQuestion.label }).from(eventTypeQuestion).where(inArray(eventTypeQuestion.eventTypeId, typeIds)),
        paymentsByBooking(db, ids),
      ])
    : [[], [], new Map<string, HostPayment>()];
  const previousIds = rows.map((r) => r.booking.rescheduledFromId).filter((id): id is string => id !== null);
  const previous = previousIds.length ? await db.select({ id: booking.id, uid: booking.uid, startAt: booking.startAt, endAt: booking.endAt }).from(booking).where(inArray(booking.id, previousIds)) : [];
  return rows.map((r) =>
    serializeBooking(
      r.booking,
      {
        eventTitle: r.eventTitle,
        teamName: r.teamName,
        attendees: people.filter((a) => a.bookingId === r.booking.id),
        questionLabels: Object.fromEntries(questions.filter((q) => q.eventTypeId === r.booking.eventTypeId).map((q) => [q.key, q.label])),
        policy: { disableRescheduling: r.disableRescheduling, seatsPerSlot: r.seatsPerSlot },
        previous: previous.find((p) => p.id === r.booking.rescheduledFromId) ?? null,
        payment: payments.get(r.booking.id) ?? null,
      },
      ctx,
    ),
  );
}

const selection = { booking, eventTitle: eventType.title, teamName: team.name, disableRescheduling: eventType.disableRescheduling, seatsPerSlot: eventType.seatsPerSlot };

/** The host's bookings in start order, with a cursor for the next page. */
export async function listApiBookings(db: Database, hostId: string, query: BookingListQuery, ctx: Ctx) {
  const after = query.cursor ? decodeCursor(query.cursor) : null;
  if (query.cursor && !after) return null;
  const rows = await db
    .select(selection)
    .from(booking)
    .innerJoin(eventType, eq(eventType.id, booking.eventTypeId))
    .leftJoin(team, bookingTeamOn())
    .where(
      and(
        isHostOf(hostId),
        query.status ? inArray(booking.status, query.status) : undefined,
        query.from !== undefined ? gte(booking.endAt, new Date(query.from)) : undefined,
        query.to !== undefined ? lt(booking.startAt, new Date(query.to)) : undefined,
        query.updatedSince !== undefined ? gt(booking.updatedAt, new Date(query.updatedSince)) : undefined,
        after ? or(gt(booking.startAt, after.start), and(eq(booking.startAt, after.start), gt(booking.id, after.id))) : undefined,
      ),
    )
    .orderBy(asc(booking.startAt), asc(booking.id))
    .limit(query.limit + 1);
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    bookings: await details(db, page, ctx),
    nextCursor: rows.length > query.limit && last ? encodeCursor(last.booking.startAt, last.booking.id) : null,
  };
}

/** One booking the caller hosts, by uid, with its internal id for decisions; null otherwise. */
export async function getApiBooking(db: Database, hostId: string, uid: string, ctx: Ctx) {
  if (!uid || uid.length > 64) return null;
  const rows = await db
    .select(selection)
    .from(booking)
    .innerJoin(eventType, eq(eventType.id, booking.eventTypeId))
    .leftJoin(team, bookingTeamOn())
    .where(and(isHostOf(hostId), eq(booking.uid, uid)));
  if (!rows[0]) return null;
  const [view] = await details(db, rows, ctx);
  return { id: rows[0].booking.id, view };
}
