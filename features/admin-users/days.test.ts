import { describe, expect, it } from "vitest";
import { accountDay, listDay } from "./days";

/** Admins either side of UTC: Los Angeles is UTC-8 in winter, Tokyo UTC+9. */
const WEST = "America/Los_Angeles";
const EAST = "Asia/Tokyo";
const at = (iso: string) => new Date(iso);

describe("the days on Settings > Users, in the admin's zone", () => {
  it("writes a late evening west of UTC on its own day, not UTC's next one", () => {
    // 22:30 on Wed Dec 30 in Los Angeles is Dec 31 in UTC.
    const moment = at("2026-12-31T06:30:00Z");
    expect(listDay("en", WEST, at("2027-01-15T18:00:00Z"))(moment)).toBe("Dec 30, 2026");
    expect(accountDay("en", WEST)(moment)).toBe("Dec 30, 2026");
  });

  it("writes an early morning east of UTC on its own day, not UTC's day before", () => {
    // 07:00 on Fri Jan 1 in Tokyo is still Dec 31 in UTC.
    const moment = at("2026-12-31T22:00:00Z");
    expect(accountDay("en", EAST)(moment)).toBe("Jan 1, 2027");
    expect(accountDay("de", EAST)(moment)).toBe("01.01.2027");
  });

  it("leaves out the year for a day in the admin's own year, by the admin's calendar", () => {
    // In Tokyo both the account's day and today are in 2027, though UTC still says 2026 for one of them.
    expect(listDay("en", EAST, at("2027-03-01T03:00:00Z"))(at("2026-12-31T22:00:00Z"))).toBe("Jan 1");
    // In Los Angeles it is still 2026 on the evening of Dec 31, though UTC says 2027.
    expect(listDay("en", WEST, at("2027-01-01T06:00:00Z"))(at("2026-12-01T20:00:00Z"))).toBe("Dec 1");
    expect(listDay("en", WEST, at("2027-01-01T09:00:00Z"))(at("2026-12-01T20:00:00Z"))).toBe("Dec 1, 2026");
  });

  it("falls back to UTC for a zone it can't read", () => {
    expect(accountDay("en", "Not/AZone")(at("2026-12-31T22:00:00Z"))).toBe("Dec 31, 2026");
  });
});
