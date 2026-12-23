/**
 * The command menu's list: where this person can go and what they can make. Pure, and built on the
 * server from what the sidebar already got for this person (their places, their Settings groups, the
 * teams they run), so the menu in the browser knows nothing about roles. Every address here is a
 * sidebar row, a view of one, a "+" button or a page's own ⋮ entry of the same person; the page behind
 * it checks access as always.
 */
import { AVAILABILITY_VIEWS, type AvailabilityViewLabel } from "@/features/schedules/views";
import type { NavIcon, NavNode } from "./nav";

/** `keywords`: other words a search finds the row by. */
export type CommandItem = { id: string; label: string; href: string; icon: NavIcon; keywords?: string };
export type CommandGroupId = "places" | "create" | "teams" | "settings" | "help";
/** The Settings groups all have the id "settings"; their labels tell them apart. */
export type CommandGroup = { id: CommandGroupId; label: string; items: CommandItem[] };
export type CommandInput = {
  /** The sidebar's places for this person (buildNav). */
  places: NavNode[];
  /** The Settings groups this person gets, labelled. */
  settings: { label: string; nodes: NavNode[] }[];
  /** Help, the row at the foot of the Settings nav. */
  foot: NavNode;
  /** The teams this person runs: a manager's own, an admin's every team (at most MAX_TEAMS). */
  teams: { id: string; name: string }[];
  isAdmin: boolean;
};

/** How many teams the layout loads for an admin's menu; the Teams page has them all. */
export const MAX_TEAMS = 50;

type CreateKey = "newEventType" | "newSchedule" | "newRoutingForm" | "connectCalendar" | "invite" | "newTeam";
/** The menu's words, from `shell.commands`; the caller passes its translator, so this stays pure. */
export type CommandText = {
  word: (key: "groups.places" | "groups.create" | "groups.teams" | "groups.help" | "troubleshooter" | `views.${AvailabilityViewLabel}` | CreateKey) => string;
  /** "Settings: Users". */
  section: (name: string) => string;
};

/** What each place's "+" makes, at the address that button uses. */
const CREATE = [
  { key: "newEventType", href: "/event-types/new", icon: "event-types" },
  { key: "newSchedule", href: "/availability?sheet=new", icon: "availability" },
  { key: "newRoutingForm", href: "/routing-forms/new", icon: "routing-forms" },
  { key: "connectCalendar", href: "/availability/calendars?sheet=connect", icon: "calendars" },
  { key: "invite", href: "/settings/users?sheet=invite", icon: "users", admin: true },
  { key: "newTeam", href: "/teams?sheet=new", icon: "teams", admin: true },
] as const satisfies readonly { key: CreateKey; href: string; icon: NavIcon; admin?: true }[];

export function buildCommands(i: CommandInput, t: CommandText): CommandGroup[] {
  // The views have no sidebar row of their own; the place's name finds them too.
  const availability = i.places.find((p) => p.href === "/availability")?.label;
  const groups: CommandGroup[] = [
    {
      id: "places",
      label: t.word("groups.places"),
      items: [
        ...i.places.map((p) => ({ id: `place:${p.href}`, label: p.label, href: p.href, icon: p.icon })),
        ...AVAILABILITY_VIEWS.map((v): CommandItem => ({
          id: `view:${v.href}`, label: t.word(`views.${v.label}`), href: v.href, icon: v.id === "calendars" ? "calendars" : "availability", keywords: availability,
        })),
        { id: "place:troubleshooter", label: t.word("troubleshooter"), href: "/availability/troubleshoot", icon: "availability" },
      ],
    },
    {
      id: "create",
      label: t.word("groups.create"),
      items: CREATE.filter((c) => i.isAdmin || !("admin" in c)).map((c) => ({ id: `create:${c.key}`, label: t.word(c.key), href: c.href, icon: c.icon })),
    },
    {
      id: "teams",
      label: t.word("groups.teams"),
      items: i.teams.map((team) => ({ id: `team:${team.id}`, label: team.name, href: `/teams/${team.id}`, icon: "teams", keywords: t.word("groups.teams") })),
    },
    ...i.settings.map((group): CommandGroup => ({
      id: "settings",
      label: group.label,
      items: group.nodes.map((n) => ({ id: `settings:${n.href}`, label: t.section(n.label), href: n.href, icon: n.icon })),
    })),
    { id: "help", label: t.word("groups.help"), items: [{ id: "help", label: i.foot.label, href: i.foot.href, icon: i.foot.icon }] },
  ];
  return groups.filter((g) => g.items.length > 0);
}

/** Lower case without accents, so "Übersicht" matches "ubersicht". */
const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * How well a row answers a search, 0 when it does not: every word typed must be in the row's label or
 * its keywords. Inside its group a label starting with the search comes first, then a label holding it
 * all, then the rest; the groups themselves keep the menu's order.
 */
export function commandScore(search: string, label: string, keywords: readonly string[] = []): number {
  const words = fold(search).split(/\s+/).filter(Boolean);
  const name = fold(label);
  const all = `${name} ${fold(keywords.join(" "))}`;
  if (!words.every((w) => all.includes(w))) return 0;
  if (name.startsWith(words.join(" "))) return 1;
  return words.every((w) => name.includes(w)) ? 0.75 : 0.5;
}
