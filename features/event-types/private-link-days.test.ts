import { describe, expect, it } from "vitest";
import { linkExpiresAt, privateLinkItem } from "./private-link-days";

/** Owners either side of UTC: Los Angeles is UTC-8 in winter, Tokyo UTC+9. */
const WEST = "America/Los_Angeles";
const EAST = "Asia/Tokyo";
const at = (iso: string) => new Date(iso);

const view = (over: { expiresAt?: Date | null; usedAt?: Date | null }) => ({
  id: "l1",
  token: "abc123",
  expiresAt: over.expiresAt ?? null,
  usedAt: over.usedAt ?? null,
});
const item = (link: ReturnType<typeof view>, timeZone: string, now: string) =>
  privateLinkItem(link, { url: "https://cal.test/ada/intro?link=abc123", now: at(now).getTime(), timeZone });

/** Would the booking page take the link at `now` (the rule in isUsablePrivateLink and the booking's own check)? */
const works = (expiresAt: Date, now: string) => expiresAt.getTime() > at(now).getTime();

describe("a single-use link's days, in its owner's zone", () => {
  it("shows the day a link was used in the owner's zone, late in the evening west of UTC", () => {
    // 22:30 on Thu Dec 31 in Los Angeles is already Jan 1 in UTC.
    expect(item(view({ usedAt: at("2027-01-01T06:30:00Z") }), WEST, "2027-01-02T00:00:00Z").used).toBe("2026-12-31");
  });

  it("shows the day a link was used in the owner's zone, early in the morning east of UTC", () => {
    // 07:00 on Fri Jan 1 in Tokyo is still Dec 31 in UTC.
    expect(item(view({ usedAt: at("2026-12-31T22:00:00Z") }), EAST, "2027-01-02T00:00:00Z").used).toBe("2027-01-01");
  });

  it("shows the picked day, and the link works through the end of that day where the owner is (west, late evening)", () => {
    const expiresAt = linkExpiresAt("2026-12-31", WEST);
    expect(item(view({ expiresAt }), WEST, "2026-12-30T12:00:00Z").expires).toBe("2026-12-31");
    // 23:30 on Dec 31 in Los Angeles: still that day there, so the link still works.
    expect(works(expiresAt, "2027-01-01T07:30:00Z")).toBe(true);
    // 00:00:30 on Jan 1 in Los Angeles: the day is over.
    expect(works(expiresAt, "2027-01-01T08:00:30Z")).toBe(false);
    expect(item(view({ expiresAt }), WEST, "2027-01-01T08:00:30Z")).toMatchObject({ status: "expired", expires: "2026-12-31" });
  });

  it("shows the picked day, and the link stops when that day ends where the owner is (east, early morning)", () => {
    const expiresAt = linkExpiresAt("2026-12-31", EAST);
    expect(item(view({ expiresAt }), EAST, "2026-12-30T12:00:00Z").expires).toBe("2026-12-31");
    // 23:30 on Dec 31 in Tokyo works; 06:00 on Jan 1 in Tokyo (still Dec 31 in UTC) no longer does.
    expect(works(expiresAt, "2026-12-31T14:30:00Z")).toBe(true);
    expect(works(expiresAt, "2026-12-31T21:00:00Z")).toBe(false);
    expect(item(view({ expiresAt }), EAST, "2026-12-31T21:00:00Z").status).toBe("expired");
  });

  it("ends the picked day at its last second, across a change of clocks", () => {
    // Los Angeles moves its clocks forward on Sun Mar 14, 2027: that day has 23 hours.
    expect(linkExpiresAt("2027-03-14", WEST).toISOString()).toBe("2027-03-15T06:59:59.000Z");
    expect(linkExpiresAt("2027-01-04", "UTC").toISOString()).toBe("2027-01-04T23:59:59.000Z");
  });

  it("keeps the day an older link was picked for (stored as the end of that day in UTC)", () => {
    // Before 0.53.2 an expiry was the picked day's 23:59:59 UTC. In Tokyo that is the next morning,
    // but the owner picked Dec 31, and that is the day the list keeps showing.
    const legacy = at("2026-12-31T23:59:59Z");
    expect(item(view({ expiresAt: legacy }), EAST, "2026-12-30T12:00:00Z").expires).toBe("2026-12-31");
    expect(item(view({ expiresAt: legacy }), WEST, "2026-12-30T12:00:00Z").expires).toBe("2026-12-31");
  });

  it("says used before expired, and active until the moment passes", () => {
    const expiresAt = linkExpiresAt("2026-12-31", EAST);
    expect(item(view({ expiresAt, usedAt: at("2026-12-20T01:00:00Z") }), EAST, "2027-02-01T00:00:00Z").status).toBe("used");
    expect(item(view({ expiresAt }), EAST, "2026-12-31T14:59:58Z").status).toBe("active");
    expect(item(view({}), EAST, "2027-02-01T00:00:00Z")).toEqual({
      id: "l1",
      url: "https://cal.test/ada/intro?link=abc123",
      status: "active",
      expires: null,
      used: null,
    });
  });
});
