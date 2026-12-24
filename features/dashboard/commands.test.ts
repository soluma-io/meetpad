import { Plus } from "lucide-react";
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import { NAV_ICONS } from "@/components/shell/nav-icons";
import { SETTINGS_FOOT, settingsGroups } from "@/features/settings/sections";
import { MESSAGES } from "@/lib/i18n/messages";
import { buildCommands, commandScore, type CommandText } from "./commands";
import { buildNav } from "./nav";

type Role = { isAdmin?: boolean; inTeam?: boolean; billing?: boolean; teams?: { id: string; name: string }[] };
function text(locale: "en" | "de"): CommandText {
  const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: "shell.commands" });
  return { word: t, section: (section) => t("section", { section }) };
}

/** The list as the dashboard layout builds it: from the places and the Settings groups this person gets. */
function commands({ isAdmin = false, inTeam = false, billing = false, teams = [] }: Role, locale: "en" | "de" = "en") {
  const t = text(locale);
  return buildCommands(
    {
      places: buildNav({ needs: { toConfirm: 2, calendarsToReconnect: 0 }, inTeam, isAdmin }, (key) => key),
      settings: settingsGroups(isAdmin, { billing }).map((g) => ({ label: g.id, nodes: g.sections.map((s) => ({ href: s.href, label: s.id, icon: s.id })) })),
      foot: { href: SETTINGS_FOOT.href, label: "Help", icon: SETTINGS_FOOT.id },
      teams,
      isAdmin,
    },
    t,
  );
}
const hrefs = (role: Role) => commands(role).flatMap((g) => g.items.map((i) => i.href));
const inGroup = (role: Role, id: string) => commands(role).filter((g) => g.id === id).flatMap((g) => g.items.map((i) => i.href));

const member: Role = {};
const manager: Role = { inTeam: true, teams: [{ id: "t1", name: "Sales" }, { id: "t2", name: "Support" }] };
const admin: Role = { isAdmin: true, teams: [{ id: "t1", name: "Sales" }] };

const ORGANIZATION = settingsGroups(true, { billing: true })[1].sections.map((s) => s.href);

describe("buildCommands", () => {
  it("gives a member the places, their own things to make, their Settings and Help", () => {
    expect(commands(member).map((g) => [g.id, g.label])).toEqual([["places", "Go to"], ["create", "Create"], ["settings", "account"], ["help", "Help"]]);
    expect(inGroup(member, "places")).toEqual(["/home", "/bookings", "/event-types", "/routing-forms", "/availability", "/availability", "/availability/calendars", "/availability/time-off", "/availability/limits", "/availability/troubleshoot"]);
    expect(inGroup(member, "create")).toEqual(["/bookings?sheet=new", "/event-types/new", "/availability?sheet=new", "/routing-forms/new", "/availability/calendars?sheet=connect"]);
    expect(inGroup(member, "settings")).toEqual(["/settings", "/settings/preferences", "/settings/security", "/settings/integrations"]);
    expect(inGroup(member, "help")).toEqual(["/settings/help"]);
  });

  it("names Availability's four views by their own names, found by the place's name too", () => {
    const views = (locale: "en" | "de") => commands(member, locale).find((g) => g.id === "places")!.items.filter((i) => i.id.startsWith("view:"));
    expect(views("en").map((i) => i.label)).toEqual(["Schedules", "Calendars", "Time off", "Limits"]);
    expect(views("de").map((i) => i.label)).toEqual(["Zeitpläne", "Kalender", "Abwesenheit", "Limits"]);
    for (const item of views("en")) expect(commandScore("availability", item.label, [item.keywords!]), item.label).toBeGreaterThan(0);
  });

  it("gives a member nothing they cannot open: no Teams, no Organization section, no admin action", () => {
    const all = hrefs(member);
    expect(all.filter((h) => h.startsWith("/teams"))).toEqual([]);
    for (const href of ORGANIZATION.filter((h) => h !== "/settings/integrations")) expect(all).not.toContain(href);
    expect(all.filter((h) => h.startsWith("/settings/users"))).toEqual([]);
  });

  it("gives someone in a team Teams and each team they are in, managing it or not, and no admin action", () => {
    expect(inGroup(manager, "places")).toContain("/teams");
    expect(commands(manager).find((g) => g.id === "teams")?.items.map((i) => [i.label, i.href])).toEqual([["Sales", "/teams/t1"], ["Support", "/teams/t2"]]);
    expect(inGroup(manager, "create")).toEqual(inGroup(member, "create"));
    expect(inGroup(manager, "settings")).toEqual(inGroup(member, "settings"));
  });

  it("gives an admin every section and the admin actions, Billing only when there is one", () => {
    expect(inGroup(admin, "create")).toEqual([...inGroup(member, "create"), "/settings/users?sheet=invite", "/teams?sheet=new"]);
    expect(commands(admin).filter((g) => g.id === "settings").map((g) => g.label)).toEqual(["account", "organization"]);
    expect(hrefs(admin)).not.toContain("/settings/billing");
    expect(inGroup({ ...admin, billing: true }, "settings")).toEqual(["/settings", "/settings/preferences", "/settings/security", ...ORGANIZATION]);
  });

  it("leaves out a group with nothing in it", () => {
    expect(commands({ isAdmin: true }).map((g) => g.id)).not.toContain("teams");
    for (const role of [member, manager, admin]) for (const group of commands(role)) expect(group.items.length).toBeGreaterThan(0);
  });

  it("has unique ids, a label in both languages and an icon for every row", () => {
    for (const role of [member, manager, admin, { ...admin, billing: true }]) {
      for (const locale of ["en", "de"] as const) {
        const items = commands(role, locale).flatMap((g) => g.items);
        expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
        for (const item of items) {
          expect(item.label).toBeTruthy();
          expect(NAV_ICONS[item.icon]).toBeDefined();
        }
      }
    }
  });

  it("draws every place with its own glyph, and everything to make with the same plus", () => {
    for (const role of [member, manager, admin]) {
      const glyphs = (id: string) => commands(role).find((g) => g.id === id)!.items.map((i) => ({ label: i.label, glyph: NAV_ICONS[i.icon] }));
      const seen = new Map<unknown, string>();
      for (const { label, glyph } of glyphs("places")) {
        expect(seen.get(glyph), `${label} shares its glyph with`).toBeUndefined();
        seen.set(glyph, label);
      }
      expect(new Set(glyphs("create").map((i) => i.glyph))).toEqual(new Set([Plus]));
    }
  });

  it("names a section with Settings before it", () => {
    expect(commands(member).find((g) => g.id === "settings")?.items[1].label).toBe("Settings: preferences");
    expect(commands(member, "de").find((g) => g.id === "settings")?.items[1].label).toBe("Einstellungen: preferences");
  });
});

describe("commandScore", () => {
  it("finds every word, in any order, without case or accents", () => {
    expect(commandScore("users set", "Settings: Users")).toBeGreaterThan(0);
    expect(commandScore("ubersicht", "Übersicht")).toBeGreaterThan(0);
    expect(commandScore("users teams", "Settings: Users")).toBe(0);
  });
  it("finds a row by its other words, after the ones whose name has them", () => {
    expect(commandScore("zone", "Settings: Preferences", ["time zone"])).toBeGreaterThan(0);
    expect(commandScore("team", "Teams")).toBeGreaterThan(commandScore("team", "New team"));
    expect(commandScore("team", "New team")).toBeGreaterThan(commandScore("team", "Sales", ["team"]));
  });
});
