import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ActionState } from "@/lib/actions";
import { MESSAGES } from "@/lib/i18n/messages";
import { OOO_REASONS } from "../schemas";
import { HolidaysSection } from "./holidays-section";
import { saveEntry, TimeOffFields } from "./time-off-sheet";
import { removeEntry, type TimeOffEntry, TimeOffList } from "./time-off-list";

vi.mock("next/navigation", async (orig) => ({ ...(await orig<typeof import("next/navigation")>()), useRouter: () => ({ replace: () => {}, refresh: () => {} }) }));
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
  createdByName: null,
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
    expect(words(html(<TimeOffList entries={[entry({ forwardToUserId: "u2", forwardToName: "Dee" })]} />))).toContain("Sends people to Dee");
  });

  it("says who added an entry for the person, and nothing when they added it themself", () => {
    expect(words(html(<TimeOffList entries={[entry({ createdByName: "Bob Manager" })]} />))).toContain("Vacation · Back on Monday · Added by Bob Manager");
    expect(words(html(<TimeOffList entries={[entry()]} />))).not.toContain("Added by");
    expect(words(html(<TimeOffList entries={[entry({ createdByName: "Bob" })]} />, "de"))).toContain("Eingetragen von Bob");
  });

  it("on a team's tab, the empty list speaks of the member", () => {
    const place = { editBase: "/teams/t1?tab=availability&timeOff=u2&entry=", subjectName: "Cy" };
    expect(words(html(<TimeOffList entries={[]} place={place} />))).toContain("Nobody can book them on these days");
    expect(words(html(<TimeOffList entries={[]} />))).toContain("Nobody can book you on these days");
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
  const fields = (errors: Record<string, string>, value = entry(), sent = { startDate: value.startDate, endDate: value.endDate }) =>
    html(<TimeOffFields initial={value} cover={[]} min={{ from: "2026-12-23", to: "2026-12-23" }} weekStart={1} errors={errors} sent={sent} />);

  it("shows the server's error at the field it names", () => {
    const out = fields({ startDate: "This overlaps another out-of-office entry", endDate: "End must be on or after start" });
    expect(out).toMatch(/id="time-off-start-error"[^>]*>This overlaps another out-of-office entry/);
    expect(out).toMatch(/id="time-off-end-error"[^>]*>End must be on or after start/);
    expect(out).toMatch(/<button id="time-off-start"[^>]*aria-describedby="time-off-start-error"/);
    expect(out).toMatch(/<button id="time-off-start"[^>]*aria-invalid="true"/);
  });

  it("sends the member's id and names them when the days are someone else's; the person's own sends none", () => {
    const subject = { id: "u2", name: "Cy", timeZone: "America/New_York" };
    const theirs = html(<TimeOffFields initial={entry()} subject={subject} cover={[]} min={{ from: "2026-12-23", to: "2026-12-23" }} weekStart={1} errors={{}} />);
    expect(theirs).toContain('name="subjectId" value="u2"');
    expect(words(theirs)).toContain("Whole days in their own time zone, from the first through the last. Bookings they already have stay as they are.");
    expect(theirs).not.toContain("New York");
    expect(words(theirs)).toContain("Cy and the managers of their teams can read it.");
    expect(fields({})).not.toContain('name="subjectId"');
  });

  it("asks for a date in plain words when there is none, not for a format", () => {
    const out = fields({ startDate: "Use YYYY-MM-DD" }, entry({ startDate: "", endDate: "" }));
    expect(out).toMatch(/id="time-off-start-error"[^>]*>Pick a day/);
  });

  it("drops a date's error once the date is not the one that was sent, and keeps the other's", () => {
    // Saved with no days; the first pick has filled both since.
    const errors = { startDate: "Use YYYY-MM-DD", endDate: "Use YYYY-MM-DD" };
    const picked = fields(errors, entry(), { startDate: "", endDate: "" });
    expect(picked).not.toContain("YYYY-MM-DD");
    expect(picked).not.toContain('aria-invalid="true"');
    // The end before the start: only the start was changed.
    const one = fields({ startDate: "No", endDate: "End must be on or after start" }, entry(), { startDate: "2027-01-12", endDate: "2027-01-08" });
    expect(one).not.toContain("time-off-start-error");
    expect(one).toMatch(/id="time-off-end-error"[^>]*>End must be on or after start/);
  });

  const COVER = [{ id: "u3", name: "Ana" }, { id: "u4", name: "Ben" }];
  const covered = (value: TimeOffEntry, cover: { id: string; name: string }[], errors: Record<string, string> = {}, locale: "en" | "de" = "en", subject?: { id: string; name: string; timeZone: string }) =>
    html(<TimeOffFields initial={value} subject={subject} cover={cover} min={{ from: "2026-12-23", to: "2026-12-23" }} weekStart={1} errors={errors} />, locale);

  it("offers Send people to, with No one chosen, and says the reason and note stay private", () => {
    const out = covered(entry(), COVER);
    expect(out).toMatch(/<label[^>]*for="time-off-cover"[^>]*>Send people to</);
    expect(out).toMatch(/<button[^>]*id="time-off-cover"[^>]*>.*No one/);
    expect(out).toMatch(/<input type="hidden" name="forwardToUserId" value=""/);
    expect(words(out)).toContain("your booking pages show until when you’re away and link to them; with No one, they show nothing. Your reason and note stay private.");
    expect(words(covered(entry(), COVER, {}, "de"))).toContain("Buchende weiterleiten an");
    expect(words(covered(entry(), COVER, {}, "en", { id: "u2", name: "Cy", timeZone: "UTC" }))).toContain("With someone chosen, Cy’s booking pages show until when they’re away and link to this person; with No one, they show nothing.");
  });

  it("keeps a teammate the entry names who is no longer offered, by name, and shows the refusal under the field", () => {
    const out = covered(entry({ forwardToUserId: "u9", forwardToName: "Dee" }), COVER, { forwardToUserId: "Pick a teammate from one of your teams" });
    expect(out).toMatch(/<button[^>]*id="time-off-cover"[^>]*>.*Dee/);
    expect(out).toMatch(/<input type="hidden" name="forwardToUserId" value="u9"/);
    expect(out).toMatch(/<button[^>]*id="time-off-cover"[^>]*aria-describedby="time-off-cover-error"/);
    expect(out).toMatch(/id="time-off-cover-error"[^>]*>Pick a teammate from one of your teams/);
  });

  it("is off, with who can change that, when nobody can cover", () => {
    const out = covered(entry(), []);
    const trigger = out.match(/<button[^>]*id="time-off-cover"[^>]*>/)?.[0] ?? "";
    for (const attribute of ['disabled=""', 'data-locked=""', 'aria-describedby="time-off-cover-locked"']) expect(trigger).toContain(attribute);
    expect(out).toMatch(/id="time-off-cover-locked"[^>]*>.*Only people in a team with you can cover/);
    // An entry naming someone keeps the field, to take them off.
    expect(covered(entry({ forwardToUserId: "u9", forwardToName: "Dee" }), [])).not.toContain("data-locked");
  });

  it("sends the entry's own values", () => {
    const out = covered(entry({ forwardToUserId: "u3", forwardToName: "Ana" }), COVER);
    for (const [name, value] of [["startDate", "2027-01-04"], ["endDate", "2027-01-08"], ["reason", "vacation"], ["forwardToUserId", "u3"], ["id", "one"]]) {
      expect(out, name).toMatch(new RegExp(`<input type="hidden" name="${name}" value="${value}"`));
    }
    expect(out).toContain('maxLength="280"');
    expect(out).not.toContain("subjectId");
  });
});

describe("deleting an entry", () => {
  const text = { offline: "offline", serverText: (message: string | undefined) => `de:${message}` };

  it("sends the entry's id and has nothing to say when it is gone", async () => {
    const remove = vi.fn(async (_prev: ActionState, _data: FormData): Promise<ActionState> => ({ status: "success" }));
    expect(await removeEntry("one", remove, text)).toBeUndefined();
    expect(remove.mock.calls[0][1].get("id")).toBe("one");
  });

  it("gives the server's refusal in the page's language, and says when there is no connection", async () => {
    expect(await removeEntry("one", async () => ({ status: "error", message: "No" }), text)).toBe("de:No");
    expect(await removeEntry("one", () => Promise.reject(new TypeError("Failed to fetch")), text)).toBe("offline");
  });

  it("lets the server's redirect through: it is not a lost connection", async () => {
    const { redirect } = await vi.importActual<typeof import("next/navigation")>("next/navigation");
    await expect(removeEntry("one", async () => redirect("/login"), text)).rejects.toThrow("NEXT_REDIRECT");
  });
});

describe("saving the sheet", () => {
  const data = () => {
    const form = new FormData();
    form.set("startDate", "2027-01-04");
    return form;
  };

  it("passes the server's answer on", async () => {
    const answer: ActionState = { status: "error", message: "Please fix the highlighted fields.", fieldErrors: { startDate: "Pick today or a later day" } };
    const save = vi.fn(async (_prev: ActionState, _data: FormData) => answer);
    const sent = data();
    expect(await saveEntry(save, { status: "idle" }, sent, "offline")).toBe(answer);
    expect(save.mock.calls[0][1]).toBe(sent);
  });

  it("says when there is no connection, in the words it is given", async () => {
    expect(await saveEntry(() => Promise.reject(new TypeError("Failed to fetch")), { status: "idle" }, data(), "offline")).toEqual({ status: "error", message: "offline" });
  });

  it("lets any other failure through to the error boundary", async () => {
    await expect(saveEntry(() => Promise.reject(new Error("boom")), { status: "idle" }, data(), "offline")).rejects.toThrow("boom");
  });

  it("lets the server's redirect through: it is not a lost connection", async () => {
    const { redirect } = await vi.importActual<typeof import("next/navigation")>("next/navigation");
    await expect(saveEntry(async () => redirect("/login"), { status: "idle" }, data(), "offline")).rejects.toThrow("NEXT_REDIRECT");
  });
});

describe("HolidaysSection", () => {
  const holidays = [
    { date: "2026-12-25", name: "Christmas Day", day: "Fri, Dec 25, 2026" },
    { date: "2027-01-01", name: "New Year's Day", day: "Fri, Jan 1, 2027" },
  ];
  const section = (setting: { countryCode: string; disabledDates: string[] }, { listed = holidays, locale = "en", viewOnly }: { listed?: typeof holidays; locale?: "en" | "de"; viewOnly?: string } = {}) =>
    html(
      <HolidaysSection setting={setting} countries={[{ code: "DE", name: "Germany" }]} holidays={listed} listedFor={setting.countryCode} timeZone="Europe/Berlin" viewOnly={viewOnly} />,
      locale,
    );

  it("lists each holiday with its date and a switch, off only for a day the person works", () => {
    const out = section({ countryCode: "DE", disabledDates: ["2027-01-01"] });
    expect(words(out)).toContain("Christmas Day Fri, Dec 25, 2026 Day off");
    expect(words(out)).toContain("New Year&#x27;s Day Fri, Jan 1, 2027 Working");
    const switches = [...out.matchAll(/<button[^>]*role="switch"[^>]*>/g)].map(([tag]) => /aria-checked="(\w+)"/.exec(tag)![1]);
    expect(switches).toEqual(["true", "false"]);
  });

  it("shows None and no holidays without a country", () => {
    const out = section({ countryCode: "", disabledDates: [] }, { listed: [] });
    expect(words(out)).toContain("None");
    expect(out).not.toContain('role="switch"');
  });

  it("says what a switch does in the words the switch shows", () => {
    const setting = { countryCode: "DE", disabledDates: ["2027-01-01"] };
    expect(words(section(setting))).toContain("Switch a holiday off to work that day.");
    const german = words(section(setting, { locale: "de" }));
    expect(german).toContain("Schalten Sie einen Feiertag aus, um an diesem Tag zu arbeiten.");
    expect(german).toContain("Fri, Dec 25, 2026 Freier Tag");
    expect(german).toContain("Fri, Jan 1, 2027 Arbeitstag");
  });

  it("is drawn off for someone who may only look, every control with the one reason", () => {
    const setting = { countryCode: "DE", disabledDates: ["2027-01-01"] };
    const out = section(setting, { viewOnly: "Mo allowed looking only." });
    expect(out.match(/Mo allowed looking only\./g)).toHaveLength(1);
    const id = /<p id="([^"]*)" data-locked-reason=""/.exec(out)![1];
    const controls = [...out.matchAll(/<button[^>]*>/g)].map(([tag]) => tag);
    // The country and a switch per holiday.
    expect(controls).toHaveLength(1 + holidays.length);
    for (const control of controls) {
      expect(control).toContain('disabled=""');
      expect(control).toContain('data-locked=""');
      expect(control).toContain(`aria-describedby="${id}"`);
    }
    expect(section(setting)).not.toContain("data-locked");
    expect(section(setting)).not.toContain('disabled=""');
  });

  it("names the time zone the whole days are in", () => {
    expect(words(section({ countryCode: "DE", disabledDates: [] }))).toContain("Europe/Berlin");
  });
});
