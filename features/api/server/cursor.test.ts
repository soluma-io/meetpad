import { describe, expect, it } from "vitest";
import { bookingListQuery, decodeCursor, encodeCursor, locationOf } from "./bookings";

describe("booking list query (API-009)", () => {
  it("round-trips cursors and refuses junk", () => {
    const start = new Date("2026-10-01T10:00:00.000Z");
    expect(decodeCursor(encodeCursor(start, "b1"))).toEqual({ start, id: "b1" });
    expect(decodeCursor("not-a-cursor")).toBeNull();
    expect(decodeCursor(Buffer.from('["x","y"]').toString("base64url"))).toBeNull();
  });

  it("parses filters", () => {
    const q = bookingListQuery.parse({ from: "2026-10-01T00:00:00Z", status: "pending, accepted", limit: "10" });
    expect(q).toMatchObject({ from: Date.parse("2026-10-01T00:00:00Z"), status: ["pending", "accepted"], limit: 10 });
    expect(bookingListQuery.parse({}).limit).toBe(50);
    expect(bookingListQuery.safeParse({ status: "lost" }).success).toBe(false);
    expect(bookingListQuery.safeParse({ limit: "500" }).success).toBe(false);
    expect(bookingListQuery.safeParse({ from: "yesterday" }).success).toBe(false);
    expect(bookingListQuery.safeParse({ token: "x" }).success).toBe(false);
  });

  it("labels locations, the own meeting server by its name", () => {
    expect(locationOf("meeting_server", "https://m.test/call/abc", "MeetPad Video")).toEqual({ kind: "meeting_server", label: "MeetPad Video", value: "https://m.test/call/abc" });
    expect(locationOf("zoom", null, null)?.label).toBe("Zoom");
    expect(locationOf("phone", "+1", null)?.label).toBe("Phone call");
    expect(locationOf(null, null, null)).toBeNull();
  });
});
