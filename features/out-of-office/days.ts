import { addDays, formatDate, localDateOf, parseDate, wallToUtc } from "@/lib/availability/tz";
import type { TimeOffEntry } from "./components/time-off-list";
import type { OooForm } from "./schemas";
import type { HolidayDate } from "./server/holidays";
import type { OutOfOfficeView } from "./server/service";

/** Here, not in a client component: the page renders on the server and needs the string itself. */
export const TIME_OFF_PATH = "/availability/time-off";

/** Whole days away as the Time off page shows them: `YYYY-MM-DD`, both ends included. */

/** The first and the last day of an entry, whose stored end is the midnight after its last day. */
export function entryDays({ startAt, endAt }: { startAt: Date; endAt: Date }, timeZone: string): { startDate: string; endDate: string } {
  return {
    startDate: formatDate(localDateOf(startAt.getTime(), timeZone)),
    endDate: formatDate(localDateOf(endAt.getTime() - 1, timeZone)),
  };
}

/** A listed entry as the Time off list shows it, in its person's time zone: the person's own page and a team's Availability tab. */
export function timeOffEntry(row: OutOfOfficeView, timeZone: string, locale: string): TimeOffEntry {
  const days = entryDays(row, timeZone);
  return {
    id: row.id,
    ...days,
    dates: formatDays(days.startDate, days.endDate, locale),
    reason: row.reason as OooForm["reason"],
    notes: row.notes,
    forwardToUserId: row.forwardToUserId,
    forwardToName: row.forwardToName,
    createdByName: row.createdByName,
  };
}

/**
 * The first days the sheet's pickers offer: today, but From keeps a begun entry's own first day (the
 * one day already over it may send back). To starts today: no entry ends before it.
 */
export function firstPickable(today: string, entry?: { startDate: string }): { from: string; to: string } {
  return { from: entry && entry.startDate < today ? entry.startDate : today, to: today };
}

/** "Mon, Jan 4, 2027", or a range with what its two ends share written once; order and words follow the locale. */
export function formatDays(startDate: string, endDate: string, locale: string): string {
  const format = new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const noon = (date: string) => wallToUtc(parseDate(date), 12 * 60, "UTC");
  return startDate === endDate ? format.format(noon(startDate)) : format.formatRange(noon(startDate), noon(endDate));
}

/** The holidays from `today` through the next 12 months. */
export function comingHolidays(holidays: readonly HolidayDate[], today: string): HolidayDate[] {
  const { year, month, day } = parseDate(today);
  // The same day next year; 29 February ends on the 28th.
  const last = month === 2 && day === 29 ? { year: year + 1, month, day: 28 } : { year: year + 1, month, day };
  const until = formatDate(addDays(last, 0));
  return holidays.filter(({ date }) => date >= today && date <= until);
}
