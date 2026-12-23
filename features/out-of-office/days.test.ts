import { describe, expect, it } from "vitest";
import { comingHolidays, entryDays, firstPickable, formatDays } from "./days";

const at = (iso: string) => new Date(iso);
/** Intl separates with thin and no-break spaces; the words are what matters. */
const plain = (text: string) => text.replace(/\s/g, " ");

describe("entryDays", () => {
  it("reads an entry's stored instants as the first and the last day in the person's time zone", () => {
    // Istanbul is UTC+3: midnight there is 21:00 the day before in UTC.
    expect(entryDays({ startAt: at("2027-01-03T21:00:00Z"), endAt: at("2027-01-08T21:00:00Z") }, "Europe/Istanbul")).toEqual({ startDate: "2027-01-04", endDate: "2027-01-08" });
    expect(entryDays({ startAt: at("2027-01-03T21:00:00Z"), endAt: at("2027-01-04T21:00:00Z") }, "Europe/Istanbul")).toEqual({ startDate: "2027-01-04", endDate: "2027-01-04" });
    // A day of 25 hours (Berlin's clocks go back on 25 October 2026).
    expect(entryDays({ startAt: at("2026-10-24T22:00:00Z"), endAt: at("2026-10-25T23:00:00Z") }, "Europe/Berlin")).toEqual({ startDate: "2026-10-25", endDate: "2026-10-25" });
  });
});

describe("formatDays", () => {
  it("writes one day once and a range with both ends, in the person's language", () => {
    expect(plain(formatDays("2027-01-04", "2027-01-04", "en"))).toBe("Mon, Jan 4, 2027");
    expect(plain(formatDays("2027-01-04", "2027-01-08", "en"))).toMatch(/^Mon, Jan 4 . Fri, Jan 8, 2027$/);
    expect(plain(formatDays("2026-12-30", "2027-01-02", "en"))).toMatch(/^Wed, Dec 30, 2026 . Sat, Jan 2, 2027$/);
    expect(plain(formatDays("2027-01-04", "2027-01-04", "de"))).toBe("Mo., 4. Jan. 2027");
  });
});

describe("comingHolidays", () => {
  const all = ["2026-12-25", "2026-12-26", "2027-01-01", "2027-12-26", "2027-12-27"].map((date) => ({ date, name: date }));
  it("keeps the ones from today through the same day next year", () => {
    expect(comingHolidays(all, "2026-12-26").map((h) => h.date)).toEqual(["2026-12-26", "2027-01-01", "2027-12-26"]);
  });
  it("counts a year from a leap day", () => {
    expect(comingHolidays([{ date: "2029-02-28", name: "x" }, { date: "2029-03-02", name: "y" }], "2028-02-29").map((h) => h.date)).toEqual(["2029-02-28"]);
  });
});

describe("firstPickable", () => {
  it("offers today on for a new entry and for one that has not begun", () => {
    expect(firstPickable("2026-12-23")).toEqual({ from: "2026-12-23", to: "2026-12-23" });
    expect(firstPickable("2026-12-23", { startDate: "2027-01-04" })).toEqual({ from: "2026-12-23", to: "2026-12-23" });
  });

  it("keeps a begun entry's own first day in From, and its last day from today on", () => {
    expect(firstPickable("2026-12-23", { startDate: "2026-12-21" })).toEqual({ from: "2026-12-21", to: "2026-12-23" });
  });
});
