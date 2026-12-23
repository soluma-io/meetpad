/**
 * Pure helpers behind the event types list: wording for each row, the status filter and the
 * search. Nothing here reads the clock or the database, so the client can filter freely.
 * Words come back as catalog keys (`ListText`); the page translates them.
 */
import type { EmbedTarget } from "@/features/embed/target";
import { LOCATION_LABELS, type LocationKind } from "./schemas";

export type EventTypeStatus = "active" | "hidden" | "off";
export type EventTypeFilter = "all" | EventTypeStatus;
export const EVENT_TYPE_FILTERS: readonly { value: EventTypeFilter }[] = [
  { value: "all" },
  { value: "active" },
  { value: "hidden" },
  { value: "off" },
];

/** A message of `eventTypes.list` with its arguments, or text the host typed: pure code names the words, the page translates them. */
export type ListKey =
  | "filterAll" | "filterActive" | "filterHidden" | "filterOff"
  | "locationInPerson" | "locationVideoCall" | "locationPhone" | "locationLink" | "locationNone"
  | "badgeOff" | "badgeHidden" | "badgeConfirmation" | "badgeLinkOnly" | "badgeWeekly" | "badgeMonthly" | "badgeRecurring" | "badgeSeats"
  | "badgeManaged"
  | "weekNotBookable" | "weekByLink" | "weekThisWeek";
export type ListText = { key: ListKey; values?: Record<string, string | number> } | { text: string };

export const FILTER_KEYS: Record<EventTypeFilter, ListKey> = {
  all: "filterAll",
  active: "filterActive",
  hidden: "filterHidden",
  off: "filterOff",
};

export type BadgeTone = "warning" | "outline" | "muted";
export type BadgeId = "off" | "hidden" | "confirmation" | "linkOnly" | "recurring" | "seats" | "managed";
export type RowBadge = { id: BadgeId; label: ListText; tone: BadgeTone };
/** A badge once translated, as the list shows it. */
export type ShownBadge = { id: BadgeId; label: string; tone: BadgeTone };

/** "Off" wins over "Hidden": a switched-off event type can't be booked at all. */
export const statusOf = (et: { enabled: boolean; hidden: boolean }): EventTypeStatus =>
  !et.enabled ? "off" : et.hidden ? "hidden" : "active";

/** "30 min" or "30 · 45 · 60 min" (the unit follows the language). */
export function durationLabel(minutes: readonly number[], locale = "en"): string {
  const format = new Intl.NumberFormat(locale, { style: "unit", unit: "minute", unitDisplay: "short" });
  if (minutes.length === 1) return format.format(minutes[0]!);
  const unit = format.formatToParts(minutes[minutes.length - 1]!).find((p) => p.type === "unit")?.value ?? "min";
  return `${minutes.join(" · ")} ${unit}`;
}

const LOCATION_KEYS: Partial<Record<LocationKind | "phone", ListKey>> = {
  in_person: "locationInPerson",
  meeting_server: "locationVideoCall",
  phone: "locationPhone",
  phone_host: "locationPhone",
  phone_attendee: "locationPhone",
  link: "locationLink",
};

/** The first location in words ("In person" shows the address), and how many more there are. */
export function locationLabel(locations: readonly { kind: LocationKind | "phone"; value: string | null }[]): {
  main: ListText;
  more: number;
} {
  const [first, ...rest] = locations;
  if (!first) return { main: { key: "locationNone" }, more: 0 };
  const key = LOCATION_KEYS[first.kind];
  const main: ListText =
    first.kind === "in_person" && first.value
      ? { text: first.value }
      : key
        ? { key }
        : // Brand names (Jitsi Meet, Google Meet, ...) read the same in every language.
          { text: LOCATION_LABELS[first.kind as LocationKind] };
  return { main, more: rest.length };
}

const RECURRING: Record<string, ListKey> = { weekly: "badgeWeekly", monthly: "badgeMonthly" };

/** Status and setting chips shown next to the title, most important first. */
export function rowBadges(et: {
  enabled: boolean;
  hidden: boolean;
  requiresConfirmation: boolean;
  recurringFrequency: string | null;
  seatsPerSlot: number | null;
  linkOnly: boolean;
  /** Set on a member's copy of a team's managed event type: the team locks some of its fields. */
  parentId?: string | null;
}): RowBadge[] {
  const badges: RowBadge[] = [];
  if (!et.enabled) badges.push({ id: "off", label: { key: "badgeOff" }, tone: "outline" });
  else if (et.hidden) badges.push({ id: "hidden", label: { key: "badgeHidden" }, tone: "outline" });
  if (et.requiresConfirmation) badges.push({ id: "confirmation", label: { key: "badgeConfirmation" }, tone: "warning" });
  if (et.linkOnly) badges.push({ id: "linkOnly", label: { key: "badgeLinkOnly" }, tone: "muted" });
  if (et.recurringFrequency) {
    badges.push({ id: "recurring", label: { key: RECURRING[et.recurringFrequency] ?? "badgeRecurring" }, tone: "muted" });
  }
  if (et.seatsPerSlot) badges.push({ id: "seats", label: { key: "badgeSeats", values: { count: et.seatsPerSlot } }, tone: "muted" });
  if (et.parentId) badges.push({ id: "managed", label: { key: "badgeManaged" }, tone: "muted" });
  return badges;
}

/** The right-hand figure: this week's bookings, or why there are none. */
export function weekSummary(status: EventTypeStatus, count: number): { value: string; label: ListText } {
  if (status === "off") return { value: "—", label: { key: "weekNotBookable" } };
  return { value: String(count), label: { key: status === "hidden" ? "weekByLink" : "weekThisWeek" } };
}

export function filterCounts(rows: readonly { status: EventTypeStatus }[]): Record<EventTypeFilter, number> {
  const counts: Record<EventTypeFilter, number> = { all: rows.length, active: 0, hidden: 0, off: 0 };
  for (const row of rows) counts[row.status] += 1;
  return counts;
}

/** Rows matching the status filter and a case-insensitive search on title and slug. */
export function filterRows<T extends { status: EventTypeStatus; title: string; slug: string }>(
  rows: readonly T[],
  filter: EventTypeFilter,
  query: string,
): T[] {
  const q = query.trim().toLocaleLowerCase();
  return rows.filter(
    (r) =>
      (filter === "all" || r.status === filter) &&
      (!q || r.title.toLocaleLowerCase().includes(q) || r.slug.toLocaleLowerCase().includes(q)),
  );
}

/**
 * What the viewer may do with a team's event type here. Admins and the team's managers get the row's
 * controls ("manage"); a team member who only hosts it sees it read only, with no control to press.
 * The server checks again on every write.
 */
export type TeamTypeAccess = "manage" | "read";
export const teamAccess = (item: { canEdit: boolean }): TeamTypeAccess => (item.canEdit ? "manage" : "read");

/** A team's event type under the status tabs, as the person's own: bookable, by link only, or switched off. */
export const teamStatus = (item: { enabled: boolean; hidden: boolean }): EventTypeStatus => statusOf(item);

/**
 * The link under a team event type's title: its booking page on the team's page. A managed template
 * has no page of its own (each member's copy is booked under their name), so it shows the slug alone.
 */
export function teamLinkPath(item: { teamSlug: string; slug: string; schedulingType: string }): string {
  return item.schedulingType === "managed" ? `/${item.slug}` : `/team/${item.teamSlug}/${item.slug}`;
}

/**
 * The team event types the list shows. Everything in the teams the viewer runs; elsewhere the ones
 * they host, except a managed template: assigning a member gives them their own copy, which is
 * listed with their event types, so the template would show the same thing twice.
 */
export function visibleTeamTypes<T extends { canEdit: boolean; schedulingType: string }>(items: readonly T[]): T[] {
  return items.filter((item) => item.canEdit || item.schedulingType !== "managed");
}

/** The teams the owner filter offers: each team with a listed event type, once, in list order. */
export function ownerTeams(items: readonly { teamId: string; teamName: string }[]): [id: string, name: string][] {
  const teams = new Map<string, string>();
  for (const item of items) if (!teams.has(item.teamId)) teams.set(item.teamId, item.teamName);
  return [...teams];
}

/** Up to two initials for an avatar. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : parts;
  return letters.map((p) => p[0]!.toLocaleUpperCase()).join("") || "?";
}

/** One row of the list, as the server hands it to the client (strings already formatted). */
export type EventTypeListRow = {
  id: string;
  title: string;
  slug: string;
  status: EventTypeStatus;
  durations: string;
  location: string;
  badges: ShownBadge[];
  week: { value: string; label: string };
  /** The public booking link, when the host has a username. */
  url: string | null;
  /** What the "Embed" action embeds (built on the server); null without a username. */
  embed: EmbedTarget | null;
  /**
   * A team's managed copy that this person may not delete or duplicate: the team's name, for the
   * reason beside those controls (`lockedCopies`). Null otherwise.
   */
  lockedBy?: string | null;
};
