/**
 * Date/time formatting for users (I18N-001): always Intl, always an explicit time zone,
 * locale and 12/24h preference. Never uses the server's local time zone.
 */

export type FormatPrefs = { locale: string; timeZone: string; hour12: boolean };

/**
 * Formatters kept for reuse, one per language, zone, clock and layout. Readers and visitors choose the
 * language and zone, so each map is bounded: when full it starts over, and a formatter asked for again
 * is made again.
 */
export const FORMAT_CACHE_LIMIT = 2_000;
const cache = new Map<string, Intl.DateTimeFormat>();
const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** Keeps a formatter just made; a full map starts over first. */
function keep(map: Map<string, Intl.DateTimeFormat>, key: string, made: Intl.DateTimeFormat): Intl.DateTimeFormat {
  if (map.size >= FORMAT_CACHE_LIMIT) map.clear();
  map.set(key, made);
  return made;
}

/** How many formatters the cache holds (for its tests). */
export const formatCacheSize = () => cache.size + dayFormats.size;

function dtf(prefs: FormatPrefs, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = JSON.stringify([prefs, options]);
  return cache.get(key) ?? keep(cache, key, new Intl.DateTimeFormat(prefs.locale, { timeZone: prefs.timeZone, hour12: prefs.hour12, ...options }));
}

export const formatTime = (ms: number, prefs: FormatPrefs) => dtf(prefs, { hour: "numeric", minute: "2-digit" }).format(ms);

export const formatDateLong = (ms: number, prefs: FormatPrefs) =>
  dtf(prefs, { weekday: "long", year: "numeric", month: "long", day: "numeric" }).format(ms);

/** "Tuesday, 29 September" (order and words follow the locale). */
export const formatWeekdayDate = (ms: number, prefs: FormatPrefs) => dtf(prefs, { weekday: "long", day: "numeric", month: "long" }).format(ms);

/** "Tue, 29 Sep" (order and words follow the locale). */
export const formatShortDate = (ms: number, prefs: FormatPrefs) => dtf(prefs, { weekday: "short", day: "numeric", month: "short" }).format(ms);

/**
 * The app's one way of writing a calendar day ("Mon, Jan 4, 2027"; "Mo., 4. Jan. 2027"), for its
 * format and its `formatRange`. A day has no time zone: it is read at noon UTC.
 */
export const dayFormat = (locale: string): Intl.DateTimeFormat =>
  dayFormats.get(locale) ?? keep(dayFormats, locale, new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" }));

/** A `yyyy-MM-dd` day at noon UTC, the instant `dayFormat` writes it from. */
export function dayNoon(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y!, m! - 1, d!, 12);
}

/** A `yyyy-MM-dd` day as the app writes days, in the reader's language. */
export const formatDay = (date: string, locale: string) => dayFormat(locale).format(dayNoon(date));

export const formatDateTimeRange = (start: number, end: number, prefs: FormatPrefs) =>
  `${formatDateLong(start, prefs)}, ${formatTime(start, prefs)} – ${formatTime(end, prefs)}`;

export function formatDuration(minutes: number, locale: string): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const unit = (value: number, u: "hour" | "minute") =>
    new Intl.NumberFormat(locale, { style: "unit", unit: u, unitDisplay: "short" }).format(value);
  if (hours && rest) return `${unit(hours, "hour")} ${unit(rest, "minute")}`;
  return hours ? unit(hours, "hour") : unit(rest, "minute");
}

/** Readable zone label such as "Europe/Istanbul (GMT+3)". */
export function timeZoneLabel(timeZone: string, at: number, locale = "en"): string {
  const name = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: "shortOffset" })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName")?.value;
  return `${timeZone.replaceAll("_", " ")}${name ? ` (${name})` : ""}`;
}

/** Whether a locale conventionally uses a 12-hour clock (BKG-003 default). */
export function prefers12Hour(locale: string): boolean {
  return new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hour12 ?? false;
}
