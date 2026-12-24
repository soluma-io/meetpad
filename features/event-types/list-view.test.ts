import { describe, expect, it } from "vitest";
import { translator } from "@/lib/i18n/translator";
import {
  durationLabel,
  EVENT_TYPE_FILTERS,
  FILTER_KEYS,
  type ListText,
  filterCounts,
  filterRows,
  initials,
  locationLabel,
  ownerTeams,
  rowBadges,
  statusOf,
  teamAccess,
  teamLinkPath,
  teamStatus,
  visibleTeamTypes,
  weekSummary,
} from "./list-view";

const tr = {
  en: translator("en", "eventTypes"),
  de: translator("de", "eventTypes"),
};
/** What the page shows for a message: the catalog text in `locale`, or the raw text. */
const say = (m: ListText, locale: "en" | "de" = "en"): string =>
  "text" in m ? m.text : tr[locale](`list.${m.key}`, m.values);

const base = {
  enabled: true,
  hidden: false,
  requiresConfirmation: false,
  recurringFrequency: null,
  seatsPerSlot: null,
  linkOnly: false,
};

describe("event types list helpers", () => {
  it("derives the status, off before hidden", () => {
    expect(statusOf({ enabled: true, hidden: false })).toBe("active");
    expect(statusOf({ enabled: true, hidden: true })).toBe("hidden");
    expect(statusOf({ enabled: false, hidden: true })).toBe("off");
  });

  it("joins durations", () => {
    expect(durationLabel([15])).toBe("15 min");
    expect(durationLabel([30, 45, 60])).toBe("30 · 45 · 60 min");
    expect(durationLabel([30, 45, 60], "de")).toBe("30 · 45 · 60 Min.");
    expect(durationLabel([15], "de")).toBe("15 Min.");
  });

  const where = (locations: Parameters<typeof locationLabel>[0], locale: "en" | "de" = "en") => {
    const { main, more } = locationLabel(locations);
    return more ? `${say(main, locale)} +${more}` : say(main, locale);
  };

  it("summarizes locations", () => {
    expect(where([])).toBe("No location");
    expect(where([{ kind: "jitsi", value: null }])).toBe("Jitsi Meet");
    expect(where([{ kind: "phone_attendee", value: "+905551112233" }])).toBe("Phone call");
    expect(where([{ kind: "in_person", value: "Kadıköy office" }])).toBe("Kadıköy office");
    expect(where([{ kind: "in_person", value: null }])).toBe("In person");
    expect(
      where([
        { kind: "google_meet", value: null },
        { kind: "zoom", value: null },
        { kind: "link", value: "https://x" },
      ]),
    ).toBe("Google Meet +2");
  });

  it("speaks German for the words and leaves what the host typed alone", () => {
    expect(where([], "de")).toBe("Kein Ort");
    expect(where([{ kind: "in_person", value: null }], "de")).toBe("Vor Ort");
    expect(where([{ kind: "phone_host", value: null }], "de")).toBe("Telefonat");
    expect(where([{ kind: "in_person", value: "Kadıköy office" }], "de")).toBe("Kadıköy office");
  });

  it("builds badges in order of importance", () => {
    expect(rowBadges(base)).toEqual([]);
    expect(rowBadges({ ...base, hidden: true, recurringFrequency: "weekly" }).map((b) => say(b.label))).toEqual([
      "Hidden",
      "Weekly",
    ]);
    const badges = rowBadges({ ...base, enabled: false, hidden: true, requiresConfirmation: true, seatsPerSlot: 4, linkOnly: true });
    expect(badges.map((b) => [b.id, say(b.label), b.tone])).toEqual([
      ["off", "Off", "outline"],
      ["confirmation", "Requires confirmation", "warning"],
      ["linkOnly", "Private links only", "muted"],
      ["seats", "4 seats", "muted"],
    ]);
    expect(say(badges[3]!.label, "de")).toBe("4 Plätze");
  });

  it("marks a member's copy of a team's managed event type", () => {
    expect(rowBadges({ ...base, parentId: null })).toEqual([]);
    const badges = rowBadges({ ...base, hidden: true, parentId: "tpl" });
    expect(badges.map((b) => [b.id, say(b.label), b.tone])).toEqual([
      ["hidden", "Hidden", "outline"],
      ["managed", "Managed by team", "muted"],
    ]);
    expect(say(badges[1]!.label, "de")).toBe("Vom Team verwaltet");
  });

  it("describes the week figure per status", () => {
    const week = (status: Parameters<typeof weekSummary>[0], count: number) => {
      const w = weekSummary(status, count);
      return { value: w.value, label: say(w.label) };
    };
    expect(week("active", 5)).toEqual({ value: "5", label: "this week" });
    expect(week("hidden", 1)).toEqual({ value: "1", label: "by link" });
    expect(week("off", 3)).toEqual({ value: "—", label: "not bookable" });
  });

  it("names each filter by a catalog key", () => {
    expect(EVENT_TYPE_FILTERS.map((f) => tr.en(`list.${FILTER_KEYS[f.value]}`))).toEqual(["All", "Active", "Hidden", "Off"]);
    expect(EVENT_TYPE_FILTERS.map((f) => tr.de(`list.${FILTER_KEYS[f.value]}`))).toEqual(["Alle", "Aktiv", "Ausgeblendet", "Aus"]);
  });

  const rows = [
    { status: "active" as const, title: "Intro call", slug: "intro" },
    { status: "active" as const, title: "Product demo", slug: "demo" },
    { status: "hidden" as const, title: "Office hours", slug: "office-hours" },
    { status: "off" as const, title: "Onboarding", slug: "onboarding" },
  ];

  it("counts rows per filter", () => {
    expect(filterCounts(rows)).toEqual({ all: 4, active: 2, hidden: 1, off: 1 });
    expect(filterCounts([])).toEqual({ all: 0, active: 0, hidden: 0, off: 0 });
  });

  it("filters by status and searches title and slug", () => {
    expect(filterRows(rows, "all", "").length).toBe(4);
    expect(filterRows(rows, "active", "").map((r) => r.slug)).toEqual(["intro", "demo"]);
    expect(filterRows(rows, "all", "  DEMO ").map((r) => r.slug)).toEqual(["demo"]);
    expect(filterRows(rows, "all", "hours").map((r) => r.slug)).toEqual(["office-hours"]);
    expect(filterRows(rows, "off", "intro")).toEqual([]);
  });

  it("makes initials", () => {
    expect(initials("Erin Example")).toBe("EE");
    expect(initials("ada")).toBe("A");
    expect(initials("Mary Jane Watson")).toBe("MW");
    expect(initials("  ")).toBe("?");
  });

  const teamType = (
    id: string,
    over: Partial<{ teamId: string; teamName: string; canEdit: boolean; schedulingType: "collective" | "round_robin" | "managed"; enabled: boolean; hidden: boolean }> = {},
  ) => ({
    id,
    teamId: "t1",
    teamName: "Sales",
    canEdit: false,
    schedulingType: "round_robin" as const,
    enabled: true,
    hidden: false,
    ...over,
  });

  it("gives managers the controls and hosts a read-only row", () => {
    expect(teamAccess(teamType("a", { canEdit: true }))).toBe("manage");
    expect(teamAccess(teamType("a"))).toBe("read");
  });

  it("files a team's event type as active, hidden or off, off before hidden", () => {
    expect(teamStatus(teamType("a"))).toBe("active");
    expect(teamStatus(teamType("a", { hidden: true }))).toBe("hidden");
    expect(teamStatus(teamType("a", { enabled: false }))).toBe("off");
    expect(teamStatus(teamType("a", { enabled: false, hidden: true }))).toBe("off");
  });

  it("links a team's event type to its booking page on the team's page", () => {
    expect(teamLinkPath({ teamSlug: "sales", slug: "discovery", schedulingType: "round_robin" })).toBe("/team/sales/discovery");
    expect(teamLinkPath({ teamSlug: "sales", slug: "review", schedulingType: "collective" })).toBe("/team/sales/review");
    // A managed template has no page of its own: each member's copy is booked under the member's name.
    expect(teamLinkPath({ teamSlug: "sales", slug: "onboarding", schedulingType: "managed" })).toBeNull();
  });

  it("leaves out managed templates a host does not run: their own copy stands for them", () => {
    const items = [
      teamType("rr"),
      teamType("tpl", { schedulingType: "managed" }),
      teamType("tpl-run", { schedulingType: "managed", canEdit: true, teamId: "t2", teamName: "Support" }),
      teamType("col", { schedulingType: "collective", enabled: false }),
    ];
    expect(visibleTeamTypes(items).map((i) => i.id)).toEqual(["rr", "tpl-run", "col"]);
    expect(visibleTeamTypes([])).toEqual([]);
  });

  it("offers each team with a listed event type once, in list order", () => {
    const items = [
      teamType("a", { teamId: "t2", teamName: "Marketing" }),
      teamType("b", { teamId: "t2", teamName: "Marketing" }),
      teamType("c", { teamId: "t1", teamName: "Sales" }),
    ];
    expect(ownerTeams(items)).toEqual([
      ["t2", "Marketing"],
      ["t1", "Sales"],
    ]);
    expect(ownerTeams([])).toEqual([]);
  });
});
