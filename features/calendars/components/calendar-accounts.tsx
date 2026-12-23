"use client";

import { useTranslations } from "next-intl";
import { useOptimistic, useState, useTransition } from "react";
import Link from "next/link";
import { NameParts } from "@/components/name-parts";
import { RowMenu } from "@/components/overflow-menu";
import { Badge } from "@/components/ui/badge";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/cn";
import type { ConnectionView } from "../server/connections";
import { setDestinationAction, toggleConflictAction } from "../server/actions";
import type { ConnectHow } from "./connect-section";
import { DisconnectDialog } from "./disconnect-button";
import { accountDisplay, CALENDARS_PATH, calendarName, type FeedName } from "./display";
import { useSignInAgain } from "./sign-in-calendar";

type Calendar = ConnectionView["calendars"][number];
type Change = { type: "conflict"; id: string; enabled: boolean } | { type: "destination"; id: string };

function applyChange(connections: ConnectionView[], change: Change): ConnectionView[] {
  return connections.map((conn) => ({
    ...conn,
    calendars: conn.calendars.map((cal) =>
      change.type === "conflict"
        ? cal.id === change.id
          ? { ...cal, checkConflicts: change.enabled }
          : cal
        : { ...cal, isDestination: cal.id === change.id },
    ),
  }));
}

const PRESET_BY_TITLE: Record<string, string> = { iCloud: "icloud", Fastmail: "fastmail", Nextcloud: "nextcloud" };

/** Calendar and account, then the two switches, the provider (from 600 px), the row's ⋮. */
const GRID =
  "grid grid-cols-[minmax(0,1fr)_64px_64px_28px] items-center gap-3 px-2 medium:grid-cols-[minmax(0,1fr)_180px_160px_130px_28px]";

type Handlers = {
  onConflict: (cal: Calendar, enabled: boolean) => void;
  onDestination: (id: string) => void;
};

function ColorDot({ color }: { color: string | null }) {
  return (
    <span
      aria-hidden
      className={cn("size-2.5 shrink-0 rounded-[3px]", !color && "border border-input")}
      // Provider-supplied calendar colour (data, not a design token).
      style={color ? { background: color } : undefined}
    />
  );
}

type Reconnect = { kind: "oauth" } | { kind: "sheet"; href: string } | { kind: "sign-in" };

/** The feed name in the page's language, for `calendarName` and `accountDisplay`. */
function useFeedName(): FeedName {
  const t = useTranslations("settings.accounts");
  return (host) => t("feedName", { host });
}

function reconnectFor(conn: ConnectionView, oauthProviders: string[]): Reconnect {
  if (conn.viaSignIn) return { kind: "sign-in" };
  if (oauthProviders.includes(conn.provider)) return { kind: "oauth" };
  const how: ConnectHow = conn.provider === "ics_feed" ? "feed" : "caldav";
  // Presets match known CalDAV hosts by their title; a feed's title never matches, so its name stays as stored here.
  const preset = how === "caldav" ? (PRESET_BY_TITLE[accountDisplay((host) => host, conn).title] ?? "other") : "other";
  return { kind: "sheet", href: `${CALENDARS_PATH}?sheet=connect&how=${how}&preset=${preset}` };
}

/** The row's ⋮: Reconnect (or Sign in again) when the connection is broken, and Disconnect. */
function ConnectionMenu({ conn, reconnect }: { conn: ConnectionView; reconnect: Reconnect }) {
  const t = useTranslations("settings.accounts");
  const [confirming, setConfirming] = useState(false);
  const signIn = useSignInAgain();
  const title = accountDisplay(useFeedName(), conn).title;
  return (
    <>
      <RowMenu label={title}>
        {conn.invalid && reconnect.kind === "oauth" && (
          <DropdownMenuItem asChild>
            <a href={`/api/integrations/${conn.provider}/connect`}>{t("reconnect")}</a>
          </DropdownMenuItem>
        )}
        {conn.invalid && reconnect.kind === "sheet" && (
          <DropdownMenuItem asChild>
            <Link href={reconnect.href} scroll={false}>
              {t("reconnect")}
            </Link>
          </DropdownMenuItem>
        )}
        {conn.invalid && reconnect.kind === "sign-in" && <DropdownMenuItem onSelect={signIn.run}>{t("signInAgain")}</DropdownMenuItem>}
        <DropdownMenuItem variant="destructive" onSelect={() => setConfirming(true)}>
          {t("disconnect")}
        </DropdownMenuItem>
      </RowMenu>
      <DisconnectDialog
        credentialId={conn.id}
        name={title}
        viaSignIn={conn.viaSignIn}
        open={confirming}
        onOpenChange={setConfirming}
      />
      {signIn.failed && (
        <span role="alert" className="sr-only">
          {t("signInFailed")}
        </span>
      )}
    </>
  );
}

type Row = { key: string; conn: ConnectionView; cal: Calendar | null; first: boolean };

/** One row per calendar; a broken connection, or one with no calendars yet, is one row of its own. */
function rowsOf(connections: ConnectionView[]): Row[] {
  return connections.flatMap<Row>((conn) => {
    if (conn.invalid || conn.calendars.length === 0) return [{ key: conn.id, conn, cal: null, first: true }];
    return conn.calendars.map((cal, i) => ({ key: cal.id, conn, cal, first: i === 0 }));
  });
}

function AccountRow({ row, reconnect, onConflict, onDestination }: { row: Row; reconnect: Reconnect } & Handlers) {
  const t = useTranslations("settings.accounts");
  const { conn, cal } = row;
  const feedName = useFeedName();
  const display = accountDisplay(feedName, conn);
  // The account's address and how it was connected, as parts: the address is never broken inside.
  const subtitle = [
    display.subtitle,
    display.via === "signIn" ? t("viaSignIn") : display.via === "caldav" ? t("viaCaldav") : display.via === "organization" ? t("viaOrganization") : "",
  ];
  const isFeed = conn.provider === "ics_feed";
  const calName = cal && calendarName(feedName, cal.name);
  return (
    <div className={cn(GRID, "min-h-12 border-b border-border py-1.5 text-sm")}>
      <span className="flex min-w-0 items-center gap-2">
        <ColorDot color={cal?.color ?? null} />
        <span className="flex min-w-0 flex-col">
          <span className={cn("flex min-w-0 items-center gap-2", cal?.readOnly && "text-muted-foreground")}>
            {/* A calendar may be named by its account's address (the one that comes with sign-in). */}
            <NameParts parts={[calName ?? display.title]} />
            {cal?.readOnly && !isFeed && <Badge variant="chip">{t("readOnly")}</Badge>}
          </span>
          {conn.invalid || conn.unreadable ? (
            <span className="text-xs break-words text-attention">{conn.invalid ? t("needsAttention") : t("cannotBeRead")}</span>
          ) : (
            <NameParts parts={subtitle} className="text-xs text-muted-foreground" />
          )}
        </span>
      </span>
      <span>
        {cal && (
          <Switch checked={cal.checkConflicts} onCheckedChange={(enabled) => onConflict(cal, enabled)} aria-label={t("checkConflicts", { name: calName ?? cal.name })} />
        )}
      </span>
      <span>
        {cal &&
          (cal.readOnly ? (
            <span className="text-xs text-muted-foreground" aria-label={t("readOnlyNoBookings")}>
              —
            </span>
          ) : (
            // One destination at a time: turning another on moves it, so the one that is on stays on.
            <Switch
              checked={cal.isDestination}
              onCheckedChange={(on) => on && onDestination(cal.id)}
              aria-label={t("addBookingsTo", { name: calName ?? cal.name })}
            />
          ))}
      </span>
      {/* The provider is often a server's address: whole, or cut with its full text as its title, never broken inside. */}
      <span title={isFeed ? undefined : display.title} className="min-w-0 truncate text-xs text-muted-foreground max-medium:hidden">
        {isFeed ? t("calendarFeed") : display.title}
      </span>
      {/* A connection the organization made (INT-020) is not the person's to disconnect or reconnect. */}
      <span>{row.first && !conn.delegated && <ConnectionMenu conn={conn} reconnect={reconnect} />}</span>
    </div>
  );
}

/**
 * The accounts table: calendars (and ICS feeds) one row each, with their switches. Switches
 * update optimistically and call the existing server actions.
 */
export function CalendarAccounts({ connections, oauthProviders }: { connections: ConnectionView[]; oauthProviders: string[] }) {
  const t = useTranslations("settings.accounts");
  const [optimistic, addChange] = useOptimistic(connections, applyChange);
  const [, startTransition] = useTransition();

  const handlers: Handlers = {
    onConflict: (cal, enabled) =>
      startTransition(async () => {
        addChange({ type: "conflict", id: cal.id, enabled });
        await toggleConflictAction(cal.id, enabled);
      }),
    onDestination: (id) =>
      startTransition(async () => {
        addChange({ type: "destination", id });
        await setDestinationAction(id);
      }),
  };

  // Accounts first, then feeds.
  const ordered = [...optimistic.filter((c) => c.provider !== "ics_feed"), ...optimistic.filter((c) => c.provider === "ics_feed")];
  return (
    <section aria-labelledby="accounts-title" className="flex flex-col">
      <h2 id="accounts-title" className="flex h-8 items-center gap-2 text-xs font-medium text-muted-foreground">
        {t("connections")} <span className="tabular-nums">{optimistic.length}</span>
      </h2>
      <div className={cn(GRID, "h-8 border-y border-border text-xs font-medium text-muted-foreground")}>
        <span>{t("columns.calendar")}</span>
        <span>
          <span className="medium:hidden">{t("columns.conflictsShort")}</span>
          <span className="max-medium:hidden">{t("columns.conflictsLong")}</span>
        </span>
        <span>
          <span className="medium:hidden">{t("columns.bookingsShort")}</span>
          <span className="max-medium:hidden">{t("columns.bookingsLong")}</span>
        </span>
        <span className="max-medium:hidden">{t("columns.provider")}</span>
        <span />
      </div>
      {rowsOf(ordered).map((row) => (
        <AccountRow key={row.key} row={row} reconnect={reconnectFor(row.conn, oauthProviders)} {...handlers} />
      ))}
    </section>
  );
}
