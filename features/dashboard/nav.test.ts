import { describe, expect, it } from "vitest";
import { NAV_ICONS } from "@/components/shell/nav-icons";
import { buildNav, currentNode, inSettings, isCurrent, type NavInput, type NavKey, type NavNode, placeAt, settingsNode } from "./nav";

const words: Record<NavKey, string> = {
  home: "Home", bookings: "Bookings", eventTypes: "Event types", routingForms: "Routing forms", availability: "Availability",
  teams: "Teams", settings: "Settings", countToConfirm: "to confirm", countToReconnect: "to connect again",
};
const t = (key: NavKey) => words[key];
const base: NavInput = { needs: { toConfirm: 0, calendarsToReconnect: 0 }, inTeam: false, isAdmin: false };
const member = base;
/** In a team: managing it or not, Teams is theirs (TEAM-022). */
const manager: NavInput = { ...base, inTeam: true };
const admin: NavInput = { ...base, isAdmin: true };
const build = (i: NavInput) => buildNav(i, t);
const at = (url: string) => ({ pathname: new URL(url, "http://x").pathname });
const find = (label: string, nodes: NavNode[]) => nodes.find((n) => n.label === label)!;

describe("buildNav (layout standard A2)", () => {
  it("gives a member the five places, flat, Home first; Calendars is a view of Availability, not a place", () => {
    expect(build(member).map((n) => n.label)).toEqual(["Home", "Bookings", "Event types", "Routing forms", "Availability"]);
  });
  it("adds Teams for someone in a team (managing it or not) and for an admin, never more than six places", () => {
    expect(build(manager).map((n) => n.label)).toContain("Teams");
    expect(build(admin).map((n) => n.label)).toContain("Teams");
    for (const i of [member, manager, admin]) expect(build(i).length).toBeLessThanOrEqual(6);
  });
  it("has an icon for every place and for Settings", () => {
    for (const node of [...build(admin), settingsNode(t)]) expect(NAV_ICONS[node.icon]).toBeDefined();
  });
  it("counts only what needs the person: requests to confirm and calendars to connect again", () => {
    const nav = build({ ...base, needs: { toConfirm: 3, calendarsToReconnect: 1 } });
    expect([find("Bookings", nav).count, find("Bookings", nav).countLabel]).toEqual([3, "to confirm"]);
    expect([find("Availability", nav).count, find("Availability", nav).countLabel]).toEqual([1, "to connect again"]);
    expect(nav.filter((n) => n.count !== undefined)).toHaveLength(2);
  });
  it("shows nothing for zero", () => {
    expect(build(member).some((n) => n.count !== undefined)).toBe(false);
  });
});

describe("isCurrent and currentNode", () => {
  it("marks a place on its path and below it, whatever the query", () => {
    const nav = build(admin);
    expect(isCurrent(find("Bookings", nav), at("/bookings?tab=past"))).toBe(true);
    expect(isCurrent(find("Availability", nav), at("/availability/s1"))).toBe(true);
    expect(isCurrent(find("Availability", nav), at("/availability/troubleshoot"))).toBe(true);
    for (const url of ["/teams", "/teams/t1", "/teams/t1/event-types/e1"]) expect(isCurrent(find("Teams", nav), at(url))).toBe(true);
    expect(isCurrent(find("Home", nav), at("/homework"))).toBe(false);
  });
  it("marks Settings on every settings page, the Organization ones too", () => {
    for (const url of ["/settings", "/settings/preferences", "/settings/users/u1", "/settings/integrations/webhooks/new"]) {
      expect(isCurrent(settingsNode(t), at(url))).toBe(true);
    }
    expect(isCurrent(settingsNode(t), at("/home"))).toBe(false);
  });
  it("names the place the top bar shows", () => {
    expect(currentNode(build(member), at("/routing-forms/f1"))?.label).toBe("Routing forms");
    expect(currentNode(build(member), at("/settings"))).toBeNull();
  });
});

describe("placeAt (the top bar's place)", () => {
  it("names the main place of a page and of every page below it", () => {
    expect(placeAt("/home")).toEqual({ in: "app", key: "home", icon: "home", href: "/home" });
    expect(placeAt("/event-types/e1")).toMatchObject({ in: "app", key: "eventTypes", icon: "event-types", href: "/event-types" });
    for (const path of ["/availability/troubleshoot", "/availability/calendars", "/availability/time-off", "/availability/limits"]) {
      expect(placeAt(path), path).toMatchObject({ key: "availability", icon: "availability", href: "/availability" });
    }
    expect(placeAt("/calendars")).toBeNull();
    expect(placeAt("/teams/t1/routing-forms/f1")).toMatchObject({ key: "teams", icon: "teams" });
    expect(placeAt("/homework")).toBeNull();
  });
  it("names the Settings section inside Settings, with the section's own icon", () => {
    expect(placeAt("/settings")).toEqual({ in: "settings", key: "profile", icon: "profile", href: "/settings" });
    expect(placeAt("/settings/users/u1")).toEqual({ in: "settings", key: "users", icon: "users", href: "/settings/users" });
    expect(placeAt("/settings/integrations/apps/new")).toMatchObject({ key: "integrations", icon: "integrations" });
  });
  it("has a glyph for every place it can name", () => {
    for (const path of ["/home", "/bookings", "/event-types", "/routing-forms", "/availability", "/availability/calendars", "/teams",
      "/settings", "/settings/preferences", "/settings/security", "/settings/integrations", "/settings/help", "/settings/general",
      "/settings/users", "/settings/access", "/settings/branding", "/settings/payments", "/settings/billing", "/settings/audit-log"]) {
      expect(NAV_ICONS[placeAt(path)!.icon], path).toBeDefined();
    }
  });
  it("knows when the sidebar is the Settings nav", () => {
    for (const url of ["/settings", "/settings/users/u1"]) expect(inSettings(url)).toBe(true);
    for (const url of ["/home", "/settingsx", "/teams/t1?tab=settings"]) expect(inSettings(new URL(url, "http://x").pathname)).toBe(false);
  });
});
