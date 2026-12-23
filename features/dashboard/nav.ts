/**
 * The sidebar's places (the layout standard's A2) and its pinned Settings row (A3). Pure: icons are names,
 * mapped to glyphs in components/shell/nav-icons.ts. One flat list, no nested items: a place's own
 * records (schedules, teams) are on its page. A count means "needs you", never a total; zero shows nothing.
 */
import type { SectionKey } from "@/features/event-types/editor/sections";
import type { AvailabilityView } from "@/features/schedules/views";
import { sectionAt, SETTINGS_SECTIONS, type SettingsSectionId } from "@/features/settings/sections";

/**
 * The app's places and, inside Settings, each section: every sidebar row and every top bar has one. Those
 * of Availability's views and the troubleshooter, and `new` (whatever is made), are the command menu's.
 */
export type NavIcon = "home" | "bookings" | "event-types" | "routing-forms" | "availability" | "teams"
  | AvailabilityView | "troubleshooter" | "new" | "settings" | SettingsSectionId | `section-${SectionKey}`;
export type NavNode = {
  href: string; label: string; icon: NavIcon;
  /** What needs this person here; the label after it is spoken ("3 to confirm"). */
  count?: number; countLabel?: string;
  /** Also current on these paths and everything under them. */
  alsoUnder?: string[];
  /** Something here needs fixing (an editor section holding a field with an error): a red dot, this label spoken. */
  alert?: string;
};
export type NavInput = {
  /** Requests waiting for this person's confirmation, and their calendar connections that must be reconnected. */
  needs: { toConfirm: number; calendarsToReconnect: number };
  /** Whether this person is in a team, managing it or not; an admin always sees Teams (every team). */
  inTeam: boolean;
  isAdmin: boolean;
};

/** The words of the sidebar: keys of `shell.nav`. The caller passes its translator, so this stays pure. */
export type NavKey =
  | "home" | "bookings" | "eventTypes" | "routingForms" | "availability" | "teams" | "settings"
  | "countToConfirm" | "countToReconnect";
export type NavText = (key: NavKey) => string;

const pathMatch = (href: string, pathname: string) => pathname === href || pathname.startsWith(`${href}/`);
const counted = (n: number, label: string) => (n > 0 ? { count: n, countLabel: label } : {});

type PlaceKey = Exclude<NavKey, "settings" | "countToConfirm" | "countToReconnect">;
/** The app's places, in sidebar order. */
const PLACES = [
  { href: "/home", key: "home", icon: "home" },
  { href: "/bookings", key: "bookings", icon: "bookings" },
  { href: "/event-types", key: "eventTypes", icon: "event-types" },
  { href: "/routing-forms", key: "routingForms", icon: "routing-forms" },
  { href: "/availability", key: "availability", icon: "availability" },
  { href: "/teams", key: "teams", icon: "teams" },
] as const satisfies readonly { href: string; key: PlaceKey; icon: NavIcon }[];

/** Home first, then the work, at most six places. Availability counts the calendars to connect again: Calendars is one of its views. */
export function buildNav(i: NavInput, t: NavText): NavNode[] {
  const needs = (key: PlaceKey) =>
    key === "bookings" ? counted(i.needs.toConfirm, t("countToConfirm"))
      : key === "availability" ? counted(i.needs.calendarsToReconnect, t("countToReconnect"))
        : {};
  return PLACES.filter((p) => p.key !== "teams" || i.isAdmin || i.inTeam).map((p) => ({
    href: p.href, label: t(p.key), icon: p.icon, ...needs(p.key),
  }));
}

/**
 * The place a page belongs to: the sidebar row it lights up, and what its top bar names with that row's
 * icon. In the app it is one of the places; inside Settings, where the sidebar is the Settings nav, it is
 * the section. `key` is the label's key: of `shell.nav` in the app, of `settings.nav.sections` in Settings.
 */
export type Place =
  | { in: "app"; key: PlaceKey; icon: NavIcon; href: string }
  | { in: "settings"; key: SettingsSectionId; icon: NavIcon; href: string };

/** Whether the sidebar is the Settings nav: on /settings and every page below it. */
export const inSettings = (pathname: string) => pathMatch("/settings", pathname);

export function placeAt(pathname: string): Place | null {
  if (inSettings(pathname)) {
    const id = sectionAt(pathname);
    const section = SETTINGS_SECTIONS.find((s) => s.id === id);
    return section ? { in: "settings", key: section.id, icon: section.id, href: section.href } : null;
  }
  const place = PLACES.find((p) => pathMatch(p.href, pathname));
  return place ? { in: "app", key: place.key, icon: place.icon, href: place.href } : null;
}

/** The pinned row under the places. */
export const settingsNode = (t: NavText): NavNode => ({ href: "/settings", label: t("settings"), icon: "settings" });

type At = { pathname: string };

/** A place is current on its path and below it. */
export function isCurrent(node: NavNode, at: At): boolean {
  return pathMatch(node.href, at.pathname) || !!node.alsoUnder?.some((p) => pathMatch(p, at.pathname));
}

/** The picked place: what the top bar names. */
export function currentNode(nodes: NavNode[], at: At): NavNode | null {
  return nodes.find((n) => isCurrent(n, at)) ?? null;
}
