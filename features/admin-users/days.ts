import { isValidTimeZone, localDateOf } from "@/lib/availability/tz";

/** Days on Settings > Users are the admin's days: each moment is written on its day in the admin's zone. */

const zoneOr = (timeZone: string | null | undefined) => (timeZone && isValidTimeZone(timeZone) ? timeZone : "UTC");

/** The list's days ("Joined", "Last active", "Invited"): month and day within the admin's year, the whole date otherwise. */
export function listDay(locale: string, timeZone: string | null | undefined, now: Date) {
  const zone = zoneOr(timeZone);
  const sameYear = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: zone });
  const otherYear = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: zone });
  const year = localDateOf(now.getTime(), zone).year;
  return (d: Date) => (localDateOf(d.getTime(), zone).year === year ? sameYear : otherYear).format(d);
}

/** An account page's days ("Joined", "Last active"): the whole date. */
export function accountDay(locale: string, timeZone: string | null | undefined) {
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: zoneOr(timeZone) });
  return (d: Date) => date.format(d);
}
