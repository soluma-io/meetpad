/** Pure view helpers for the Calendars page (no server or browser APIs). */
import type { ConnectionView } from "../server/connections";

export type CalendarsSummary = {
  /** Calendars whose busy times block slots (on working connections). */
  checked: number;
  /** The destination calendar and its account ("Work", "iCloud"), or null when none is set. */
  destination: { calendar: string; account: string } | null;
  connections: number;
  needsAttention: number;
};

export type AccountDisplay = {
  title: string;
  /** The account's address or label (the part that is data, not words). */
  subtitle: string;
  /** What follows the subtitle: how the connection was made, said in words by the component. */
  via: "signIn" | "caldav" | "organization" | null;
  /** Two-letter mark for the logo square. */
  mark: string;
};

const KNOWN_CALDAV_HOSTS: { match: RegExp; title: string; mark: string }[] = [
  { match: /icloud\.com$/i, title: "iCloud", mark: "iC" },
  { match: /fastmail\.com$/i, title: "Fastmail", mark: "Fm" },
  { match: /nextcloud/i, title: "Nextcloud", mark: "Nc" },
];

const PROVIDER_MARKS: Partial<Record<ConnectionView["provider"], string>> = { google: "G", microsoft: "Ms", zoom: "Zm" };

/** Says "<host> (read-only feed)" in the reader's language: `(host) => t("settings.accounts.feedName", { host })`. */
export type FeedName = (host: string) => string;

const FEED_SUFFIX = / \(read-only feed\)$/;

/**
 * A calendar's name as shown. A feed's calendar is stored in English as "<host> (read-only feed)"
 * (lib/integrations/caldav.ts); every screen that shows a calendar name goes through here so it reads
 * in the user's language. Other names are the provider's data and pass through.
 */
export function calendarName(feedName: FeedName, name: string): string {
  const m = FEED_SUFFIX.exec(name);
  return m ? feedName(name.slice(0, m.index)) : name;
}

/** Strips the " · 1a2b3c4d" disambiguation hash the connect actions append to labels. */
const stripHash = (label: string) => label.replace(/ · [0-9a-f]{8}$/, "");

/** Title, subtitle and logo mark for a connected account. */
export function accountDisplay(
  feedName: FeedName,
  conn: Pick<ConnectionView, "provider" | "providerName" | "viaSignIn" | "label" | "calendars"> & { delegated?: boolean },
): AccountDisplay {
  const label = stripHash(conn.label);
  // Connected by an admin's delegation (INT-020): the person's work address, set up for them.
  if (conn.delegated) return { title: conn.providerName, subtitle: label, via: "organization", mark: PROVIDER_MARKS[conn.provider] ?? conn.providerName.slice(0, 2) };
  // Calendars from the sign-in provider (INT-017): say where the connection comes from.
  if (conn.viaSignIn) return { title: conn.providerName, subtitle: label, via: "signIn", mark: conn.providerName.slice(0, 2) };
  if (conn.provider === "caldav") {
    const at = label.lastIndexOf("@");
    const user = at > 0 ? label.slice(0, at) : label;
    const host = at > 0 ? label.slice(at + 1) : "";
    const known = KNOWN_CALDAV_HOSTS.find((h) => h.match.test(host));
    return { title: known?.title ?? (host || "CalDAV"), subtitle: user, via: "caldav", mark: known?.mark ?? "Dv" };
  }
  if (conn.provider === "ics_feed") {
    const name = conn.calendars[0]?.name;
    return { title: name ? calendarName(feedName, name) : label, subtitle: label, via: null, mark: "" };
  }
  return { title: conn.providerName, subtitle: label, via: null, mark: PROVIDER_MARKS[conn.provider] ?? conn.providerName.slice(0, 2) };
}

export function calendarsSummary(feedName: FeedName, connections: readonly ConnectionView[]): CalendarsSummary {
  let destination: CalendarsSummary["destination"] = null;
  let checked = 0;
  for (const conn of connections) {
    for (const cal of conn.calendars) {
      if (cal.checkConflicts && !conn.invalid) checked += 1;
      if (cal.isDestination) destination = { calendar: calendarName(feedName, cal.name), account: accountDisplay(feedName, conn).title };
    }
  }
  return { checked, destination, connections: connections.length, needsAttention: connections.filter((c) => c.invalid || c.unreadable).length };
}

/** How a connection was made, for the "<name> (<kind>) needs attention" line: a key of `settings.calendars.kinds`. */
export function connectionKind(conn: Pick<ConnectionView, "provider" | "viaSignIn"> & { delegated?: boolean }): "organization" | "signIn" | "caldav" | "feed" | "account" {
  if (conn.delegated) return "organization";
  if (conn.viaSignIn) return "signIn";
  if (conn.provider === "caldav") return "caldav";
  if (conn.provider === "ics_feed") return "feed";
  return "account";
}

/** The Calendars page, a view of Availability. */
export const CALENDARS_PATH = "/availability/calendars";
