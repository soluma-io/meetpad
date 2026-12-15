import { afterEach, describe, expect, it, vi } from "vitest";
import { serializeBooking } from "@/features/api/server/bookings";
import { assertValidDocument, buildOpenApi } from "@/lib/api/openapi";
import { apiBookingResponse, fragment } from "./bookings";

const row = {
  id: "b1",
  uid: "uid1",
  icalUid: "ical1",
  title: "Intro with Ada",
  status: "accepted",
  startAt: new Date("2026-10-01T10:00:00Z"),
  endAt: new Date("2026-10-01T10:30:00Z"),
  timeZone: "UTC",
  createdAt: new Date("2026-09-30T10:00:00Z"),
  updatedAt: new Date("2026-09-30T10:00:00Z"),
  eventTypeId: "et1",
  locationKind: "jitsi",
  locationValue: "https://meet.jit.si/x",
  notes: null,
  responses: { size: "5" },
  rescheduled: false,
  rescheduleRequestedAt: null,
  rescheduleRequestMessage: null,
  hostNoShow: false,
  manageTokenSealed: null,
  recurringSeriesId: null,
  cancelledBy: null,
  cancellationReason: null,
  rejectionReason: null,
} as unknown as Parameters<typeof serializeBooking>[0];

describe("bookings OpenAPI fragment", () => {
  it("builds into a valid document that lists every bookings route", () => {
    const doc = buildOpenApi([fragment], { version: "0.9.0", serverUrl: "https://cal.test" });
    expect(assertValidDocument(doc)).toEqual([]);
    expect(Object.keys((doc as { paths: object }).paths).toSorted()).toEqual(
      [
        "/api/v1/bookings",
        "/api/v1/bookings/{uid}",
        "/api/v1/bookings/{uid}/cancel",
        "/api/v1/bookings/{uid}/confirm",
        "/api/v1/bookings/{uid}/no-show",
        "/api/v1/bookings/{uid}/reassign",
        "/api/v1/bookings/{uid}/reject",
        "/api/v1/bookings/{uid}/reschedule",
        "/api/v1/bookings/{uid}/reschedule-request",
        "/api/v1/teams/{id}/bookings",
      ].toSorted(),
    );
  });

  it("parses a real serialized booking", () => {
    const view = serializeBooking(
      row,
      {
        eventTitle: "Intro",
        teamName: null,
        attendees: [{ name: "Grace", email: "grace@example.com", timeZone: "UTC", isGuest: false, noShow: false } as never],
        questionLabels: { size: "Team size" },
      },
      { appUrl: "https://cal.test", meetingServerName: null, now: Date.parse("2026-09-30T12:00:00Z") },
    );
    expect(apiBookingResponse.parse(view)).toMatchObject({ uid: "uid1", calendarUid: "ical1@cal.test", status: "accepted" });
  });
});

describe("a booking's calendarUid", () => {
  afterEach(() => vi.unstubAllEnvs());
  const serialize = (appUrl: string) =>
    serializeBooking(row, { eventTitle: "Intro", teamName: null, attendees: [], questionLabels: {} }, { appUrl, meetingServerName: null, now: Date.parse("2026-09-30T12:00:00Z") });

  it("is the UID of the booking's calendar event: its icalUid at the server's APP_URL host", () => {
    vi.stubEnv("APP_URL", "https://meet.example.com");
    vi.stubEnv("ICAL_UID_DOMAIN", "");
    expect(serialize("https://meet.example.com").calendarUid).toBe("ical1@meet.example.com");
  });

  it("keeps the server's domain when the organization has its own host", () => {
    vi.stubEnv("APP_URL", "https://meet.example.com");
    vi.stubEnv("ICAL_UID_DOMAIN", "");
    expect(serialize("https://acme.meet.example.com").calendarUid).toBe("ical1@meet.example.com");
  });

  it("follows ICAL_UID_DOMAIN when the server sets one", () => {
    vi.stubEnv("APP_URL", "https://meet.example.com");
    vi.stubEnv("ICAL_UID_DOMAIN", "Uids.Example.org");
    expect(serialize("https://acme.meet.example.com").calendarUid).toBe("ical1@uids.example.org");
  });
});
