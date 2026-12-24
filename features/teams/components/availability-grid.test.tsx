import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import deTeams from "@/messages/de/teams.json";
import enTeams from "@/messages/en/teams.json";
import type { MemberAvailability } from "../server/availability";
import { AvailabilityGrid } from "./availability-grid";

const H = 3_600_000;
const member = (patch: Partial<MemberAvailability>): MemberAvailability => ({
  userId: "u1",
  name: "Ada Lovelace",
  timeZone: "UTC",
  working: [],
  busy: [],
  unreadable: [],
  timeOff: [],
  unchecked: false,
  ...patch,
});

const render = (
  members: MemberAvailability[],
  options: { days?: number; timeZone?: string; locale?: "en" | "de"; firstDay?: { year: number; month: number; day: number }; rowMenu?: (m: MemberAvailability) => ReactNode } = {},
) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={options.locale ?? "en"} messages={{ teams: options.locale === "de" ? deTeams : enTeams }}>
      <AvailabilityGrid
        members={members}
        firstDay={options.firstDay ?? { year: 2027, month: 1, day: 4 }}
        days={options.days ?? 1}
        timeZone={options.timeZone ?? "UTC"}
        rowMenu={options.rowMenu}
      />
    </NextIntlClientProvider>,
  );

/** Where each hour label of the first day sits, in percent of the day's bar. */
const labelPositions = (html: string) => [...html.matchAll(/data-hour="(\d+)"[^>]*style="left:([\d.]+)%/g)].map((m) => [Number(m[1]), Number(m[2])]);

describe("the team availability grid", () => {
  it("draws a member's ⋮ by their name only where the page passes one", () => {
    const html = render([member({ userId: "u1", name: "Ada" }), member({ userId: "u2", name: "Bob" })], {
      rowMenu: (m) => (m.userId === "u2" ? <button type="button">menu for {m.name}</button> : null),
    });
    expect(html.match(/data-row-menu/g)).toHaveLength(1);
    // The ⋮ is in Bob's name cell, not Ada's.
    const cells = html.split('role="rowheader"').slice(1);
    expect(cells.map((cell) => [cell.includes("Bob"), cell.split('role="cell"')[0].includes("data-row-menu")])).toEqual([
      [false, false],
      [true, true],
    ]);
    expect(render([member({})])).not.toContain("data-row-menu");
  });

  it("puts each hour label where that hour sits on the bars, in the day and the week view", () => {
    const start = Date.UTC(2027, 0, 4);
    const working = [{ start: start + 9 * H, end: start + 17 * H }];
    for (const days of [1, 7]) {
      const html = render([member({ working })], { days });
      expect(labelPositions(html).slice(0, 4)).toEqual([
        [0, 0],
        [6, 25],
        [12, 50],
        [18, 75],
      ]);
      // A 09:00–17:00 day starts three eighths in, past the 06 label and before the 12 one.
      expect(html).toMatch(/class="absolute inset-y-0 bg-success\/30" style="left:37.5%;width:33.33/);
    }
  });

  it("drops labels where a day's column is too narrow for four: 06 and 18 first, then 12, never 00", () => {
    const classes = Object.fromEntries([...render([member({})]).matchAll(/data-hour="(\d+)" class="([^"]*)"/g)].map((m) => [Number(m[1]), m[2]]));
    expect(render([member({})])).toMatch(/class="@container relative block h-4/);
    expect(classes[0]).not.toMatch(/@max-/);
    expect(classes[6]).toContain("@max-[6.5rem]:hidden");
    expect(classes[18]).toContain("@max-[6.5rem]:hidden");
    expect(classes[12]).toContain("@max-[3.5rem]:hidden");
  });

  it("keeps the labels on their hours on a day the clocks change", () => {
    // Berlin, 28 March 2027: 02:00 becomes 03:00, so the day has 23 hours and 06:00 comes 5 hours in.
    const html = render([member({ timeZone: "Europe/Berlin" })], { timeZone: "Europe/Berlin", firstDay: { year: 2027, month: 3, day: 28 } });
    const [, six, twelve] = labelPositions(html);
    expect(six[1]).toBeCloseTo((5 / 23) * 100, 3);
    expect(twelve[1]).toBeCloseTo((11 / 23) * 100, 3);
  });

  it("says on a member's row that their calendar is not checked, and nothing about which or why", () => {
    const html = render([member({ userId: "u1", name: "Ada Lovelace", unchecked: true }), member({ userId: "u2", name: "Bob Byte" })]);
    expect(html.match(/Calendar not checked/g)).toHaveLength(1);
    expect(html).toMatch(/Ada Lovelace<span[^>]*>Calendar not checked/);
    // It reads apart from a calendar that can't be read, which blocks time; this one does not.
    expect(enTeams.availability.unchecked).not.toBe(enTeams.availability.unreadable);
    expect(render([member({ unchecked: true })], { locale: "de" })).toContain("Kalender nicht geprüft");
  });

  it("shows a member's time off as time off, never as a free day, and says nothing more about it", () => {
    const start = Date.UTC(2027, 0, 4);
    const day = { start, end: start + 24 * H };
    const away = member({ userId: "u1", name: "Ada Lovelace", timeOff: [day] });
    const html = render([away, member({ userId: "u2", name: "Bob Byte", working: [{ start: start + 9 * H, end: start + 17 * H }] })]);
    // The legend names it, and Ada's day carries it in its own look.
    expect(html).toMatch(/aria-hidden="true"><\/span> (<!-- -->)?Time off<\/span>/);
    expect(html.match(/data-time-off/g)).toHaveLength(1);
    // Read out as time off, not as a day with no busy time; Bob's day still reads as before.
    expect(html).toContain('aria-label="Ada Lovelace, 2027-01-04: Time off all day"');
    expect(html).toContain('aria-label="Bob Byte, 2027-01-04: No busy time"');
    // Part of a day: the hours it covers, beside the rest of the day.
    const morning = render([member({ timeOff: [{ start, end: start + 9 * H }], busy: [{ start: start + 10 * H, end: start + 11 * H }] })]);
    expect(morning).toContain("Time off 00:00–09:00; Busy 10:00–11:00");
    expect(render([away], { locale: "de" })).toContain("Ganztägig abwesend");
    // Nobody away: no legend entry.
    expect(render([member({})])).not.toContain("Time off");
  });
});
