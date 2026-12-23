import { Clock, LayoutGrid, type LucideIcon, Route, Settings, UsersRound, Workflow } from "lucide-react";
import type { ReactNode } from "react";
import type { Database } from "@/db/client";
import type { TeamRow } from "../server/service";
import type { TeamActor } from "../server/access";

/**
 * The team page's registry (rules 13 and 14): its tabs, the top-bar actions each tab offers, the
 * Settings sections, and the path, for the two kinds of people who open it. Only an admin (in the
 * team or not) and the team's managers reach the page; anyone else gets the 404 page. Pure, so
 * the client view and the tests read the same rules; the server checks every action again.
 */

/** The work, then the people, then the configuration. */
export const TEAM_TABS = ["event-types", "routing-forms", "workflows", "members", "availability", "settings"] as const;
export type TeamTabId = (typeof TEAM_TABS)[number];

/** The id of the Settings tab's Member attributes section, which links to it end in. */
export const MEMBER_ATTRIBUTES_SECTION = "member-attributes";

/** Tabs that were folded into another one: the tab that holds their content now, and its section there. */
const MOVED_TABS: Readonly<Record<string, { tab: TeamTabId; section?: string }>> = {
  schedules: { tab: "availability" },
  attributes: { tab: "settings", section: MEMBER_ATTRIBUTES_SECTION },
};

/** Who is looking. `admin` is a server admin acting as one; `manager` manages this team; `inTeam` is a team member. */
export type TeamViewer = { admin: boolean; manager: boolean; inTeam: boolean };

/** The words of each tab: keys of `teams.page.tabs`. */
export const TAB_KEYS = {
  "event-types": "eventTypes",
  members: "members",
  availability: "availability",
  "routing-forms": "routingForms",
  workflows: "workflows",
  settings: "settings",
} as const satisfies Record<TeamTabId, string>;

/** Event types, Availability and Routing forms use the menu's glyphs for the same things. */
export const TAB_ICONS: Record<TeamTabId, LucideIcon> = {
  "event-types": LayoutGrid,
  members: UsersRound,
  availability: Clock,
  "routing-forms": Route,
  workflows: Workflow,
  settings: Settings,
};

/** Admins and managers see the same tabs; what differs is inside them. */
export function teamTabs(viewer: TeamViewer): readonly TeamTabId[] {
  return viewer.admin || viewer.manager ? TEAM_TABS : [];
}

const movedTab = (value: string | undefined) => (value !== undefined && Object.hasOwn(MOVED_TABS, value) ? MOVED_TABS[value] : undefined);

/** The tab an address names (`?tab=`), an old name for the tab that holds its content now, else Event types. */
export function tabFrom(value: string | undefined): TeamTabId {
  return TEAM_TABS.find((tab) => tab === value) ?? movedTab(value)?.tab ?? "event-types";
}

/**
 * Where an old address (a bookmark, a link in an email) opens now: the tab that holds the content,
 * at its section, with the rest of the query kept. Null for an address that needs no move. The page
 * redirects there, so the row of tabs, which reads the address, lights the same tab.
 */
export function movedTabHref(teamId: string, query: Readonly<Record<string, string | undefined>>): string | null {
  const moved = movedTab(query.tab);
  if (!moved) return null;
  const params = new URLSearchParams({ tab: moved.tab });
  for (const [key, value] of Object.entries(query)) if (key !== "tab" && value !== undefined) params.set(key, value);
  return `/teams/${encodeURIComponent(teamId)}?${params}${moved.section ? `#${moved.section}` : ""}`;
}

/** A tab's own address: Event types is the team's bare address. */
export function teamTabHref(teamId: string, tab: TeamTabId): string {
  return tab === "event-types" ? `/teams/${teamId}` : `/teams/${teamId}?tab=${tab}`;
}

/** The actions a tab may put in the top bar, in their order. */
export type TeamAction =
  | "new-event-type"
  | "add-member"
  | "new-schedule"
  | "new-form"
  | "new-workflow";

/**
 * What each tab offers in the top bar: at most its one "+ <object>" (other actions go in the
 * team's ⋮). Adding people to the team ("+ Member", and Invite in the ⋮) is an admin's;
 * everything else runs how the team works, so managers have it too.
 */
export function tabActions(viewer: TeamViewer, tab: TeamTabId): readonly TeamAction[] {
  switch (tab) {
    case "event-types":
      return ["new-event-type"];
    case "members":
      return viewer.admin ? ["add-member"] : [];
    case "availability":
      return ["new-schedule"];
    case "routing-forms":
      return ["new-form"];
    case "workflows":
      return ["new-workflow"];
    default:
      return [];
  }
}

/** The Settings tab's sections, top to bottom. */
export type SettingsSection = "name-url" | "logo-colour" | "private" | "limits" | typeof MEMBER_ATTRIBUTES_SECTION | "webhooks" | "danger";

/**
 * An admin decides what the team is and where its data may go: name and URL, logo and colour,
 * private, limits, member attributes, the team's webhooks, then the Danger zone. A manager sets
 * how the team works: the limits and the member attributes only.
 */
export function settingsSections(viewer: TeamViewer): readonly SettingsSection[] {
  if (viewer.admin) return ["name-url", "logo-colour", "private", "limits", MEMBER_ATTRIBUTES_SECTION, "webhooks", "danger"];
  return viewer.manager ? ["limits", MEMBER_ATTRIBUTES_SECTION] : [];
}

/** Where the team's webhooks are kept: Settings > Integrations > Webhooks, filtered to the team. */
export const teamWebhooksHref = (teamId: string) => `/settings/integrations?tab=webhooks&scope=team:${teamId}`;

/** An admin who is not in the team gets one quiet line with Add me. */
export const showsJoinLine = (viewer: TeamViewer) => viewer.admin && !viewer.inTeam;

// ------------------------------------------------------------------ what each tab hands the page

/** What every tab's loader gets: the team, who is looking and how they act, and the address's query. */
export type TeamTabContext = {
  db: Database;
  actor: TeamActor;
  viewer: TeamViewer;
  team: TeamRow;
  user: { id: string; timeZone: string; weekStart: number };
  query: Readonly<Record<string, string | undefined>>;
  appUrl: string;
};

/**
 * A tab's part of the page: its column, the top-bar actions it implements (only those
 * `tabActions` grants are drawn) and a sheet of its own, shown while the tab is open.
 * `menuItems`: items the tab puts at the top of the team's ⋮ while it is open.
 */
/** The Settings tab's form, for the page's save footer (a plain module, so the server page can name it too). */
export const TEAM_SETTINGS_FORM_ID = "team-settings-form";

export type TeamPanel = {
  content: ReactNode;
  actions?: Partial<Record<TeamAction, ReactNode>>;
  menuItems?: ReactNode;
  sheet?: ReactNode;
  /** A tab that is a form (Settings): its save footer, pinned to the page's foot. */
  footer?: ReactNode;
};
