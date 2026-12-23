import { eq } from "drizzle-orm";
import Holidays from "date-holidays";
import type { DbOrTx } from "@/db/client";
import { allQueries } from "@/db/all-queries";
import { holidaySetting, user } from "@/db/schema";
import { invalidateHostDisplayCache } from "@/features/bookings/server/host-data";
import { addDays, parseDate, wallToUtc } from "@/lib/availability/tz";
import type { Interval } from "@/lib/availability/types";
import type { Locale } from "@/lib/i18n/config";

/**
 * Public holidays (AVL-010, ADR-0010). Dates come from the `date-holidays` package at read time;
 * the loader turns them into whole local days in the host's own time zone and adds them to the
 * engine's `ooo` input.
 */

export type HolidayDate = { date: string; name: string };

const calendars = new Map<string, Holidays | null>();
function calendar(countryCode: string): Holidays | null {
  if (!calendars.has(countryCode)) {
    const hd = new Holidays();
    const known = countryCode in new Holidays().getCountries("en");
    if (known) hd.init(countryCode);
    calendars.set(countryCode, known ? hd : null);
  }
  return calendars.get(countryCode) ?? null;
}

/** Public (statutory) holidays of a country for the years `fromYear..toYear`, as `YYYY-MM-DD`. */
export function holidayDates(countryCode: string, fromYear: number, toYear: number, lang: Locale = "en"): HolidayDate[] {
  const hd = /^[A-Za-z]{2}$/.test(countryCode) ? calendar(countryCode.toUpperCase()) : null;
  if (!hd) return [];
  const out = new Map<string, string>();
  for (let year = fromYear; year <= toYear; year++) {
    for (const h of hd.getHolidays(year, lang)) {
      if (h.type !== "public") continue;
      const date = h.date.slice(0, 10);
      if (!out.has(date)) out.set(date, h.name);
    }
  }
  return [...out].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, name]) => ({ date, name }));
}

/** Each date becomes `[00:00, next 00:00)` in `timeZone` (25 hours on a fall-back day). */
export function holidayIntervals(dates: readonly string[], timeZone: string): Interval[] {
  return dates.map((d) => ({
    start: wallToUtc(parseDate(d), 0, timeZone),
    end: wallToUtc(addDays(parseDate(d), 1), 0, timeZone),
  }));
}

/** The countries the holiday data covers, named and sorted in `locale`. */
export function holidayCountries(locale: Locale): { code: string; name: string }[] {
  const regionNames = new Intl.DisplayNames([locale], { type: "region" });
  return Object.entries(new Holidays().getCountries("en"))
    .map(([code, name]) => ({ code, name: regionNames.of(code) ?? name }))
    .sort((a, b) => a.name.localeCompare(b.name, locale));
}

/** English list; kept for `holiday-actions.ts`, which only validates codes against it. */
export const HOLIDAY_COUNTRIES: readonly { code: string; name: string }[] = holidayCountries("en");

export type HolidaySetting = { countryCode: string | null; disabledDates: string[] };

export async function getHolidaySetting(db: DbOrTx, userId: string): Promise<HolidaySetting> {
  const [row] = await db.select().from(holidaySetting).where(eq(holidaySetting.userId, userId));
  return row ? { countryCode: row.countryCode, disabledDates: row.disabledDates } : { countryCode: null, disabledDates: [] };
}

/** `countryCode: null` turns holidays off. Clears the display cache so slots reflect it at once. */
export async function saveHolidaySetting(db: DbOrTx, userId: string, input: HolidaySetting): Promise<void> {
  if (input.countryCode === null) {
    await db.delete(holidaySetting).where(eq(holidaySetting.userId, userId));
  } else {
    const values = { countryCode: input.countryCode, disabledDates: [...new Set(input.disabledDates)].sort() };
    await db.insert(holidaySetting).values({ userId, ...values }).onConflictDoUpdate({ target: holidaySetting.userId, set: values });
  }
  invalidateHostDisplayCache();
}

/** Holiday intervals for a host that touch `window` (instants), minus the dates they still work. */
export async function holidayIntervalsFor(db: DbOrTx, userId: string, window: Interval): Promise<Interval[]> {
  const [{ countryCode, disabledDates }, [zone]] = await allQueries(db, [
    () => getHolidaySetting(db, userId),
    () => db.select({ timeZone: user.timeZone }).from(user).where(eq(user.id, userId)),
  ]);
  if (!countryCode || !zone) return [];
  const timeZone = zone.timeZone;
  const year = (ms: number) => new Date(ms).getUTCFullYear();
  const off = new Set(disabledDates);
  const dates = holidayDates(countryCode, year(window.start), year(window.end))
    .map((h) => h.date)
    .filter((d) => !off.has(d));
  return holidayIntervals(dates, timeZone).filter((i) => i.end > window.start && i.start < window.end);
}
