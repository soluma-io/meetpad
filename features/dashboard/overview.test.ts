import { describe, expect, it } from "vitest";
import { translator } from "@/lib/i18n/translator";
import {
  bookedMinutes,
  greeting,
  hoursSummary,
  locationMessage,
  minutesText,
  meetingJoinUrl,
  type OverviewBooking,
  todaySummary,
  weekWindow,
  workingDaysLabel,
} from "./overview";

const TZ = "Europe/Istanbul"; // UTC+3, no DST
const at = (iso: string) => Date.parse(iso);
const NOW = at("2026-09-29T11:05:00Z"); // Tue 29 Sep, 14:05 in Istanbul

const booking = (start: string, minutes: number, extra: Partial<OverviewBooking> = {}): OverviewBooking => ({
  id: start,
  uid: `uid-${start}`,
  status: "accepted",
  startAt: at(start),
  endAt: at(start) + minutes * 60_000,
  eventTitle: "Product demo",
  teamName: null,
  attendeeName: "Maya Chen",
  locationKind: "jitsi",
  locationValue: "https://meet.jit.si/oc-abc",
  ...extra,
});

describe("greeting", () => {
  it("follows the local hour", () => {
    expect(greeting(at("2026-09-29T03:00:00Z"), TZ)).toEqual({ key: "greeting.morning" });
    expect(greeting(NOW, TZ)).toEqual({ key: "greeting.afternoon" });
    expect(greeting(at("2026-09-29T16:00:00Z"), TZ)).toEqual({ key: "greeting.evening" });
    expect(greeting(at("2026-09-29T23:00:00Z"), TZ)).toEqual({ key: "greeting.evening" });
  });
});

describe("bookedMinutes", () => {
  it("formats a total as hours and minutes", () => {
    expect(bookedMinutes(135)).toBe("2 h 15 min");
    expect(bookedMinutes(60)).toBe("1 h");
    expect(bookedMinutes(45)).toBe("45 min");
    expect(bookedMinutes(0)).toBe("0 min");
    expect(bookedMinutes(135, "de")).toMatch(/2\s*Std\.?\s*15\s*Min/);
  });
});

describe("minutesText", () => {
  it("keeps the English short form and follows Intl elsewhere", () => {
    expect(minutesText(30)).toBe("30 min");
    expect(minutesText(90)).toBe("90 min");
    expect(minutesText(90, "de")).toMatch(/90\s*Min/);
  });
});

describe("todaySummary", () => {
  it("counts today's meetings and points at the next one", () => {
    const today = [booking("2026-09-29T08:00:00Z", 30), booking("2026-09-29T11:30:00Z", 30), booking("2026-09-29T13:00:00Z", 15)];
    expect(todaySummary(today, NOW)).toEqual({ key: "summary.next", values: { count: 3, wait: "25 minutes" } });
  });

  it("handles a meeting in progress, one meeting, and a free day", () => {
    expect(todaySummary([booking("2026-09-29T11:00:00Z", 30)], NOW)).toEqual({ key: "summary.live", values: { count: 1 } });
    expect(todaySummary([booking("2026-09-29T13:05:00Z", 30)], NOW)).toEqual({ key: "summary.next", values: { count: 1, wait: "2 hours" } });
    expect(todaySummary([booking("2026-09-29T06:00:00Z", 30)], NOW)).toEqual({ key: "summary.done", values: { count: 1 } });
    expect(todaySummary([], NOW)).toEqual({ key: "summary.none" });
  });
});

describe("weekWindow", () => {
  it("starts on the host's first weekday at local midnight", () => {
    const monday = weekWindow(NOW, TZ, 1);
    expect(new Date(monday.start).toISOString()).toBe("2026-09-27T21:00:00.000Z"); // Mon 28 Sep 00:00 Istanbul
    expect(monday.end - monday.start).toBe(7 * 86_400_000);
    expect(monday.start - monday.previousStart).toBe(7 * 86_400_000);
    expect(new Date(weekWindow(NOW, TZ, 0).start).toISOString()).toBe("2026-09-26T21:00:00.000Z"); // Sun 27 Sep
  });
});

describe("locationMessage", () => {
  it("names the message and its argument, and leaves brand names as they are", () => {
    expect(locationMessage("jitsi", "https://meet.jit.si/x")).toEqual({ icon: "video", message: { label: "Jitsi Meet" } });
    expect(locationMessage("phone_attendee", "+905550000000")).toEqual({ icon: "phone", message: { key: "location.phoneCallValue", values: { value: "+905550000000" } } });
    expect(locationMessage("phone_host", null)).toEqual({ icon: "phone", message: { key: "location.phoneCall" } });
    expect(locationMessage("in_person", "Kadıköy office")).toEqual({ icon: "pin", message: { key: "location.inPersonValue", values: { value: "Kadıköy office" } } });
    expect(locationMessage("in_person", null).message).toEqual({ key: "location.inPerson" });
    expect(locationMessage("link", "https://example.com/room").message).toEqual({ key: "location.meetingLink" });
    expect(locationMessage("meeting_server", null).message).toEqual({ key: "location.videoCall" });
    expect(locationMessage(null, null).message).toEqual({ key: "location.noLocation" });
  });
});

describe("meetingJoinUrl", () => {
  it("only returns http(s) links", () => {
    expect(meetingJoinUrl("https://meet.jit.si/x")).toBe("https://meet.jit.si/x");
    expect(meetingJoinUrl("+905550000000")).toBeNull();
    expect(meetingJoinUrl("javascript:alert(1)")).toBeNull();
    expect(meetingJoinUrl(null)).toBeNull();
  });
});

describe("hoursSummary", () => {
  it("shows one range when every working day matches", () => {
    const rules = [1, 2, 3].map((weekday) => ({ weekday, start: "09:00", end: "17:00" }));
    expect(hoursSummary(rules)).toBe("09:00 – 17:00");
  });

  it("says when hours vary or are missing", () => {
    expect(hoursSummary([{ weekday: 1, start: "09:00", end: "17:00" }, { weekday: 2, start: "10:00", end: "17:00" }])).toBe("Hours vary by day");
    expect(hoursSummary([{ weekday: 1, start: "09:00", end: "12:00" }, { weekday: 1, start: "13:00", end: "17:00" }])).toBe("Hours vary by day");
    expect(hoursSummary([])).toBeNull();
    expect(hoursSummary([{ weekday: 1, start: "09:00", end: "17:00" }, { weekday: 2, start: "10:00", end: "17:00" }], "Zeiten je nach Tag verschieden")).toBe("Zeiten je nach Tag verschieden");
  });
});

describe("workingDaysLabel", () => {
  const rules = (days: number[]) => days.map((weekday) => ({ weekday, start: "09:00", end: "17:00" }));
  it("collapses a run of days into a range", () => {
    expect(workingDaysLabel(rules([1, 2, 3, 4, 5]), 1)).toBe("Mon – Fri");
    expect(workingDaysLabel(rules([0, 1, 2]), 0)).toBe("Sun – Tue");
  });
  it("lists days that aren't a run", () => {
    expect(workingDaysLabel(rules([1, 3, 5]), 1)).toBe("Mon, Wed, Fri");
    expect(workingDaysLabel(rules([2]), 1)).toBe("Tue");
    expect(workingDaysLabel([], 1)).toBe("No working days");
    expect(workingDaysLabel([], 1, "de", "Keine Arbeitstage")).toBe("Keine Arbeitstage");
  });
  it("names the days in the page's language", () => {
    expect(workingDaysLabel(rules([1, 2, 3, 4, 5]), 1, "de")).toBe("Mo – Fr");
  });
});

describe("the greeting's words", () => {
  it.each([
    ["en", "Good evening, Maya.", "Good evening."],
    ["de", "Guten Abend, Maya.", "Guten Abend."],
  ] as const)("%s: by first name, or without one for somebody who hasn't given it", (locale, named, unnamed) => {
    const t = translator(locale, "shell");
    expect(t("home.greeting.evening", { firstName: "Maya", named: "yes" })).toBe(named);
    expect(t("home.greeting.evening", { firstName: "", named: "no" })).toBe(unnamed);
  });
});
