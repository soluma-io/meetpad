import { addDays, formatDate, isValidTimeZone, localDateOf, parseDate, wallToUtc } from "@/lib/availability/tz";
import type { PrivateLinkItem } from "./components/private-links-panel";
import type { PrivateLinkView } from "./server/private-links";

/**
 * A single-use link's days (EVT-015) are its owner's days: the expiry they pick is a day where they
 * are, the link works through the end of it there, and the list writes it, and the day it was used,
 * in their zone.
 */

const zoneOr = (timeZone: string | null | undefined) => (timeZone && isValidTimeZone(timeZone) ? timeZone : "UTC");

/** The moment a link picked to expire on `day` (yyyy-MM-dd) stops: the last second of that day in `timeZone`. */
export function linkExpiresAt(day: string, timeZone: string | null | undefined): Date {
  return new Date(wallToUtc(addDays(parseDate(day), 1), 0, zoneOr(timeZone)) - 1000);
}

/**
 * Before 0.53.2 an expiry was stored as the picked day's 23:59:59 UTC, whatever the owner's zone.
 * Those links keep working as they were made, and keep showing the day that was picked. A new
 * expiry lands on 23:59:59 UTC only where the zone is at UTC then, so both readings give one day.
 */
const isUtcDayEnd = (at: Date) =>
  at.getUTCHours() === 23 && at.getUTCMinutes() === 59 && at.getUTCSeconds() === 59 && at.getUTCMilliseconds() === 0;

/** The day (yyyy-MM-dd) a link's expiry falls on, as its owner picked it. */
export function linkExpiryDay(at: Date, timeZone: string | null | undefined): string {
  return isUtcDayEnd(at) ? at.toISOString().slice(0, 10) : formatDate(localDateOf(at.getTime(), zoneOr(timeZone)));
}

/** A link as the owner's list shows it, its days in the owner's zone. */
export function privateLinkItem(
  l: Pick<PrivateLinkView, "id" | "token" | "expiresAt" | "usedAt">,
  { url, now, timeZone }: { url: string; now: number; timeZone: string | null | undefined },
): PrivateLinkItem {
  const zone = zoneOr(timeZone);
  return {
    id: l.id,
    url,
    status: l.usedAt ? "used" : l.expiresAt && l.expiresAt.getTime() <= now ? "expired" : "active",
    expires: l.expiresAt ? linkExpiryDay(l.expiresAt, zone) : null,
    used: l.usedAt ? formatDate(localDateOf(l.usedAt.getTime(), zone)) : null,
  };
}
