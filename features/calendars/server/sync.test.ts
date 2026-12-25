import { describe, expect, it } from "vitest";
import type { BookingDetails } from "@/features/bookings/server/service";
import { eventInput, meetingInput } from "./sync";

const host = { id: "h1", name: "Ada", email: "ada@example.com", username: "ada", timeZone: "Europe/Berlin", locale: "en", timeFormat: 24, image: null };

const details = (eventType: Record<string, unknown> = {}) =>
  ({
    booking: {
      icalUid: "ical1",
      title: "Intro",
      notes: "Please call my mobile",
      responses: { company: "ACME" },
      startAt: new Date("2026-10-05T10:00:00Z"),
      endAt: new Date("2026-10-05T10:30:00Z"),
      locationKind: "zoom",
      locationValue: null,
    },
    attendees: [{ id: "a1", name: "Grace", email: "grace@example.com", isGuest: false }],
    eventType: { questions: [{ key: "company", label: "Company" }], seatsPerSlot: null, ...eventType },
    host,
    hosts: [host],
  }) as unknown as BookingDetails;

describe("calendar event payload", () => {
  it("carries the booker's notes and the join link", () => {
    expect(eventInput(details(), "cal.example.com", "https://zoom.example/j/1").description).toBe("Please call my mobile\n\nJoin: https://zoom.example/j/1");
  });

  it("leaves the booker's notes out when the event type hides them, keeping the join link", () => {
    const input = eventInput(details({ hideCalendarNotes: true }), "cal.example.com", "https://zoom.example/j/1");
    expect(input.description).toBe("Join: https://zoom.example/j/1");
    expect(JSON.stringify(input)).not.toContain("mobile");
    expect(JSON.stringify(input)).not.toContain("ACME");
    expect(eventInput(details({ hideCalendarNotes: true }), "cal.example.com").description).toBe("");
  });
});

describe("calendar event words in the host's language (NTF-008)", () => {
  it("writes the join line in German for a German host", () => {
    const d = details();
    d.host = { ...d.host, locale: "de" };
    const input = eventInput(d, "cal.example.com", "https://zoom.example/j/1");
    expect(input.description).toBe("Please call my mobile\n\nBeitreten: https://zoom.example/j/1");
    expect(input.locale).toBe("de");
  });
});


describe("the app's own title in the host's language", () => {
  const made = (locale: string, title = "Intro between Ada and Grace", wording: unknown = { title: { kind: "between", event: "Intro", host: "Ada", attendee: "Grace" } }) => {
    const d = details();
    d.booking = { ...d.booking, title, wording } as BookingDetails["booking"];
    d.host = { ...d.host, locale };
    return d;
  };

  it("names the calendar event and the meeting room in the host's language", () => {
    expect(eventInput(made("de"), "cal.example.com").title).toBe("Intro zwischen Ada und Grace");
    expect(meetingInput(made("de")).title).toBe("Intro zwischen Ada und Grace");
    expect(eventInput(made("en"), "cal.example.com").title).toBe("Intro between Ada and Grace");
    expect(meetingInput(made("en")).title).toBe("Intro between Ada and Grace");
  });

  it("an owner's own pattern is named as stored", () => {
    expect(eventInput(made("de", "Intro – Grace", null), "cal.example.com").title).toBe("Intro – Grace");
    expect(meetingInput(made("de", "Intro – Grace", null)).title).toBe("Intro – Grace");
  });
});
