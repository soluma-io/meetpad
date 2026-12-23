import { and, eq, gt, lt } from "drizzle-orm";
import type { Database } from "@/db/client";
import { bookingHost } from "@/db/schema";
import type { ExternalBusyFn } from "@/features/bookings/server/core";
import { hasUncheckedCalendar } from "@/features/calendars/server/connections";
import { scheduleForEventType, toScheduleInput } from "@/features/schedules/server/service";
import { expandSchedule, normalize } from "@/lib/availability";
import type { Interval } from "@/lib/availability/types";
import { type TeamActor, requireTeamFor } from "./actor";
import { membersOf } from "./service";

/**
 * Team availability view (TEAM-010): each member's working hours and busy blocks for a window,
 * side by side, for the team's admins and managers. Busy blocks carry no titles or attendees, only
 * that the time is taken; time blocked because a calendar cannot be read says only that, and so does
 * a calendar that is not checked because it waits to be connected again.
 */

export type MemberAvailability = {
  userId: string;
  name: string;
  timeZone: string | null;
  working: Interval[];
  busy: Interval[];
  /** Time blocked only because one of their calendars could not be read: said as such, with nothing about the calendar. */
  unreadable: Interval[];
  /** A calendar they check for conflicts waits to be connected again: bookings may overlap it. Nothing about which or why. */
  unchecked: boolean;
};

export const MAX_VIEW_DAYS = 7;

export async function teamAvailability(
  db: Database,
  actor: TeamActor,
  teamId: string,
  window: Interval,
  externalBusyFor?: (userId: string) => ExternalBusyFn | undefined,
): Promise<MemberAvailability[]> {
  await requireTeamFor(db, actor, teamId, "manage");
  const span = { start: window.start, end: Math.min(window.end, window.start + MAX_VIEW_DAYS * 86_400_000) };
  const members = await membersOf(db, teamId);
  return Promise.all(
    members.map(async (m): Promise<MemberAvailability> => {
      const [schedule, bookings, external, unchecked] = await Promise.all([
        scheduleForEventType(db, m.userId, null),
        db
          .select({ start: bookingHost.blockedStart, end: bookingHost.blockedEnd })
          .from(bookingHost)
          .where(and(eq(bookingHost.userId, m.userId), eq(bookingHost.active, true), lt(bookingHost.blockedStart, new Date(span.end)), gt(bookingHost.blockedEnd, new Date(span.start)))),
        externalBusyFor?.(m.userId)?.(span).catch(() => []) ?? Promise.resolve([]),
        hasUncheckedCalendar(db, m.userId),
      ]);
      const working = schedule ? expandSchedule(toScheduleInput(schedule), span).working : [];
      const read = external.filter((e) => !e.unreadable);
      const busy = normalize([...bookings.map((b) => ({ start: b.start.getTime(), end: b.end.getTime() })), ...read.map((e) => ({ start: e.start, end: e.end }))]);
      const unreadable = normalize(external.filter((e) => e.unreadable).map((e) => ({ start: e.start, end: e.end })));
      const clip = (i: Interval) => ({ start: Math.max(i.start, span.start), end: Math.min(i.end, span.end) });
      return {
        userId: m.userId,
        name: m.name,
        timeZone: schedule?.timeZone ?? null,
        working: working.map(clip).filter((i) => i.end > i.start),
        busy: busy.map(clip).filter((i) => i.end > i.start),
        unreadable: unreadable.map(clip).filter((i) => i.end > i.start),
        unchecked,
      };
    }),
  );
}
