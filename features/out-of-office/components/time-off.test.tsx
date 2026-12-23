import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MESSAGES } from "@/lib/i18n/messages";
import { OOO_REASONS } from "../schemas";
import { HolidaysSection } from "./holidays-section";
import { TimeOffFields } from "./time-off-sheet";
import { type TimeOffEntry, TimeOffList } from "./time-off-list";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => {}, refresh: () => {} }) }));
vi.mock("../server/actions", () => ({ createOooAction: async () => ({}), updateOooAction: async () => ({}), deleteOooAction: async () => ({}) }));
vi.mock("../server/holiday-actions", () => ({ saveHolidaysAction: async () => ({}) }));

const html = (node: ReactNode, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      {node}
    </NextIntlClientProvider>,
  );
const words = (out: string) => out.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const entry = (patch: Partial<TimeOffEntry> = {}): TimeOffEntry => ({
  id: "one",
  startDate: "2027-01-04",
  endDate: "2027-01-08",
  dates: "Mon, Jan 4 to Fri, Jan 8, 2027",
  reason: "vacation",
  notes: "Back on Monday",
  forwardToUserId: null,
  forwardToName: null,
  ...patch,
});

describe("TimeOffList", () => {
  it("shows each entry's dates, its reason in words, its note, and its own menu", () => {
    const out = html(<TimeOffList entries={[entry(), entry({ id: "two", dates: "Tue, Feb 2, 2027", reason: "unspecified", notes: null })]} />);
    expect(out.match(/<li /g)).toHaveLength(2);
    expect(words(out)).toContain("Mon, Jan 4 to Fri, Jan 8, 2027 Vacation · Back on Monday");
    expect(words(out)).toContain("Tue, Feb 2, 2027 Not said");
    expect(out).toContain('aria-label="More actions for Tue, Feb 2, 2027"');
    expect(out).not.toContain("truncate");
  });

  it("names the teammate of an entry made through the API with one", () => {
    expect(words(html(<TimeOffList entries={[entry({ forwardToUserId: "u2", forwardToName: "Dee" })]} />))).toContain("Teammate named for these days: Dee");
  });

  it("says what an entry does when there is none", () => {
    const out = words(html(<TimeOffList entries={[]} />));
    expect(out).toContain("No days away");
    expect(out).toContain("Nobody can book you on these days");
  });

  it("has a word for every reason in both languages", () => {
    for (const locale of ["en", "de"] as const) {
      const seen = OOO_REASONS.map((reason) => words(html(<TimeOffList entries={[entry({ reason, notes: null })]} />, locale)));
      expect(new Set(seen).size).toBe(OOO_REASONS.length);
      expect(seen.join()).not.toContain("timeOff");
    }
  });
});

describe("TimeOffFields", () => {
  const fields = (errors: Record<string, string>, value = entry()) => html(<TimeOffFields initial={value} min="2026-12-23" weekStart={1} errors={errors} />);

  it("shows the server's error at the field it names", () => {
    const out = fields({ startDate: "This overlaps another out-of-office entry", endDate: "End must be on or after start" });
    expect(out).toMatch(/id="time-off-start-error"[^>]*>This overlaps another out-of-office entry/);
    expect(out).toMatch(/id="time-off-end-error"[^>]*>End must be on or after start/);
    expect(out).toMatch(/<button id="time-off-start"[^>]*aria-describedby="time-off-start-error"/);
    expect(out).toMatch(/<button id="time-off-start"[^>]*aria-invalid="true"/);
  });

  it("asks for a date in plain words when there is none, not for a format", () => {
    const out = fields({ startDate: "Use YYYY-MM-DD" }, entry({ startDate: "", endDate: "" }));
    expect(out).toMatch(/id="time-off-start-error"[^>]*>Pick a day/);
  });

  it("sends the entry's own values, and keeps a teammate to forward to that the sheet does not offer", () => {
    const out = fields({}, entry({ forwardToUserId: "u2", forwardToName: "Dee" }));
    for (const [name, value] of [["startDate", "2027-01-04"], ["endDate", "2027-01-08"], ["reason", "vacation"], ["forwardToUserId", "u2"], ["id", "one"]]) {
      expect(out, name).toMatch(new RegExp(`<input type="hidden" name="${name}" value="${value}"`));
    }
    expect(out).toContain('maxLength="280"');
    expect(out).not.toContain("subjectId");
  });
});

describe("HolidaysSection", () => {
  const holidays = [
    { date: "2026-12-25", name: "Christmas Day", day: "Fri, Dec 25, 2026" },
    { date: "2027-01-01", name: "New Year's Day", day: "Fri, Jan 1, 2027" },
  ];
  const section = (setting: { countryCode: string; disabledDates: string[] }, listed = holidays) =>
    html(<HolidaysSection setting={setting} countries={[{ code: "DE", name: "Germany" }]} holidays={listed} listedFor={setting.countryCode} timeZone="Europe/Berlin" />);

  it("lists each holiday with its date and a switch, off only for a day the person works", () => {
    const out = section({ countryCode: "DE", disabledDates: ["2027-01-01"] });
    expect(words(out)).toContain("Christmas Day Fri, Dec 25, 2026 Off");
    expect(words(out)).toContain("New Year&#x27;s Day Fri, Jan 1, 2027 Working");
    const switches = [...out.matchAll(/<button[^>]*role="switch"[^>]*>/g)].map(([tag]) => /aria-checked="(\w+)"/.exec(tag)![1]);
    expect(switches).toEqual(["true", "false"]);
  });

  it("shows None and no holidays without a country", () => {
    const out = section({ countryCode: "", disabledDates: [] }, []);
    expect(words(out)).toContain("None");
    expect(out).not.toContain('role="switch"');
  });

  it("names the time zone the whole days are in", () => {
    expect(words(section({ countryCode: "DE", disabledDates: [] }))).toContain("Europe/Berlin");
  });
});
