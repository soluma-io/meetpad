import { describe, expect, it } from "vitest";
import { FORMAT_CACHE_LIMIT, formatCacheSize, formatDay, formatDateTimeRange, formatDuration, formatTime, prefers12Hour, timeZoneLabel, formatShortDate, formatWeekdayDate } from "./format";

const at = Date.parse("2026-10-05T14:30:00Z");

describe("format (I18N-001)", () => {
  it("formats in the viewer's zone, locale and clock preference", () => {
    expect(formatTime(at, { locale: "en-US", timeZone: "America/New_York", hour12: true })).toBe("10:30 AM");
    expect(formatTime(at, { locale: "tr-TR", timeZone: "Europe/Istanbul", hour12: false })).toBe("17:30");
  });

  it("formats a range with the long date", () => {
    expect(formatDateTimeRange(at, at + 30 * 60_000, { locale: "en-US", timeZone: "UTC", hour12: false })).toBe(
      "Monday, October 5, 2026, 14:30 – 15:00",
    );
    expect(formatDateTimeRange(at, at + 30 * 60_000, { locale: "tr-TR", timeZone: "Europe/Istanbul", hour12: false })).toContain(
      "5 Ekim 2026 Pazartesi",
    );
  });

  it("formats durations", () => {
    expect(formatDuration(30, "en")).toBe("30 min");
    expect(formatDuration(60, "en")).toBe("1 hr");
    expect(formatDuration(90, "en")).toBe("1 hr 30 min");
  });

  it("labels time zones with their offset", () => {
    expect(timeZoneLabel("Asia/Kolkata", at)).toBe("Asia/Kolkata (GMT+5:30)");
  });

  it("knows 12h vs 24h locale conventions", () => {
    expect(prefers12Hour("en-US")).toBe(true);
    expect(prefers12Hour("tr-TR")).toBe(false);
  });
});

describe("formatWeekdayDate / formatShortDate", () => {
  const at = Date.parse("2026-09-29T21:30:00Z"); // already Wednesday in Istanbul
  it("formats in the given zone and locale", () => {
    expect(formatWeekdayDate(at, { locale: "en-GB", timeZone: "Europe/Istanbul", hour12: false })).toBe("Wednesday 30 September");
    expect(formatWeekdayDate(at, { locale: "en-US", timeZone: "UTC", hour12: true })).toBe("Tuesday, September 29");
    expect(formatShortDate(at, { locale: "en-GB", timeZone: "UTC", hour12: false })).toBe("Tue 29 Sept");
  });
});


describe("formatDay", () => {
  // Intl puts narrow no-break spaces in some locales; compare with plain spaces.
  const plain = (s: string) => s.replace(/[\u202f\u00a0]/g, " ");

  it("writes a calendar day the one way the app writes days, in the reader's language", () => {
    expect(plain(formatDay("2027-01-04", "en"))).toBe("Mon, Jan 4, 2027");
    expect(plain(formatDay("2027-01-04", "de"))).toBe("Mo., 4. Jan. 2027");
  });

  it("writes the day it is given at the turn of the year, not the one before or after", () => {
    expect(plain(formatDay("2026-12-31", "en"))).toBe("Thu, Dec 31, 2026");
    expect(plain(formatDay("2027-01-01", "en"))).toBe("Fri, Jan 1, 2027");
  });
});

describe("the formatter cache", () => {
  /** The `n`th way of writing America/New_York in upper and lower case letters (2^14 of them, all different). */
  const spelling = (n: number) => {
    let letter = 0;
    return [..."america/new_york"].map((c) => (/[a-z]/.test(c) ? ((n >> letter++) & 1 ? c.toUpperCase() : c) : c)).join("");
  };

  it("stays bounded however many zones, languages and clocks it formats for", () => {
    for (let n = 0; n < 6_000; n++) {
      const prefs = { locale: `en-x-n${n % 7}`, timeZone: spelling(n), hour12: n % 2 === 0 };
      formatTime(at, prefs);
      formatDateTimeRange(at, at, prefs);
      formatDay("2027-01-04", `de-x-d${n}`);
    }
    expect(formatCacheSize()).toBeLessThanOrEqual(2 * FORMAT_CACHE_LIMIT);
  });

  it("still writes each time the way Intl does after it starts over", () => {
    for (let n = 0; n < 3 * FORMAT_CACHE_LIMIT; n++) formatTime(at, { locale: "en-US", timeZone: spelling(n), hour12: true });
    expect(formatTime(at, { locale: "en-US", timeZone: spelling(77), hour12: true })).toBe("10:30 AM");
    expect(formatTime(at, { locale: "tr-TR", timeZone: "Europe/Istanbul", hour12: false })).toBe("17:30");
    expect(formatDay("2027-01-04", "de").replace(/[\u202f\u00a0]/g, " ")).toBe("Mo., 4. Jan. 2027");
  });
});
