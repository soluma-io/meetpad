"use client";

import { CalendarDays, Code2, Copy, Download, ExternalLink, LayoutGrid, Pencil } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Fragment, type ReactNode, useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import { PageHeader } from "@/components/page-header";
import { PageFrame } from "@/components/shell/page-frame";
import { FooterFormSlot } from "@/components/shell/save-footer";
import { type ConfigTab, ConfigTabs, useConfigTab } from "@/components/config-tabs";
import { RowMenu, TopBarMenu } from "@/components/overflow-menu";
import { EmptyState } from "@/components/shell/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { type ActionState, idle } from "@/lib/actions";
import { cn } from "@/lib/cn";
import { useServerText } from "@/lib/i18n/server-text-client";
import { initials } from "../overview";
import { LeaveTeamDialog, LeaveTeamItem } from "./leave-team";
import type { SchedulingType } from "../schemas";
import { TAB_ICONS, TAB_KEYS, tabActions, type TeamPanel, type TeamTabId, teamTabs, type TeamViewer } from "./team-tabs";

/** A team's logo: its own image when it has one, otherwise its initials. Decorative, so no text of its own. */
export function TeamLogo({ name, logoUrl, className }: { name: string; logoUrl: string | null; className?: string }) {
  const base = cn("flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-md", className);
  if (logoUrl)
    // A team's own https logo URL (validated on save); next/image would need every host allow-listed.
    return (
      // eslint-disable-next-line @next/next/no-img-element, no-restricted-syntax -- empty alt: the logo only decorates the name beside it
      <img src={logoUrl} alt="" className={cn(base, "object-cover")} referrerPolicy="no-referrer" />
    );
  return (
    <span aria-hidden className={cn(base, "bg-muted text-xs font-medium text-muted-foreground")}>
      {initials(name)}
    </span>
  );
}

export const copyText = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Clipboard access denied (insecure context or permissions): nothing to confirm.
  }
};

// ------------------------------------------------------------------ the team's Event types tab

export type TeamTypeRow = {
  id: string;
  title: string;
  slug: string;
  enabled: boolean;
  schedulingType: SchedulingType;
  /** "All team members", "3 hosts, weighted", or "1 host" (private teams: only the viewer's own row), already in the viewer's language. */
  hostsLine: string;
  noHosts: boolean;
  embeddable: boolean;
};

const TYPE_ROW = "grid items-center gap-x-3 px-2 grid-cols-[minmax(0,1fr)_auto_28px] medium:grid-cols-[minmax(0,1fr)_130px_160px_60px_28px]";

function TeamTypeSwitch({
  teamId,
  row,
  toggle,
  onError,
}: {
  teamId: string;
  row: TeamTypeRow;
  toggle: (teamId: string, id: string, enabled: boolean) => Promise<ActionState>;
  onError: (message: string | null) => void;
}) {
  const t = useTranslations("teams.types");
  const st = useServerText();
  const [optimistic, setOptimistic] = useOptimistic(row.enabled);
  const [pending, startTransition] = useTransition();
  return (
    <span className="flex h-7 items-center">
      <Switch
        checked={optimistic}
        disabled={pending}
        aria-label={t("canBeBooked", { title: row.title })}
        onCheckedChange={(checked) =>
          startTransition(async () => {
            setOptimistic(checked);
            const state = await toggle(teamId, row.id, checked);
            onError(state.status === "error" ? st(state.message ?? t("toggleError")) : null);
          })
        }
      />
    </span>
  );
}

/** The team's event types: name and link, kind, hosts, the on switch, ⋮. Members see the state, admins flip it. */
export function TeamTypeRows({
  teamId,
  teamSlug,
  appUrl,
  rows,
  canManage,
  toggle,
  embedBase,
}: {
  teamId: string;
  teamSlug: string;
  appUrl: string;
  rows: TeamTypeRow[];
  canManage: boolean;
  toggle: (teamId: string, id: string, enabled: boolean) => Promise<ActionState>;
  /** The page address ending in the Embed parameter; the event type's id follows it. */
  embedBase: string;
}) {
  const t = useTranslations("teams.types");
  const tk = useTranslations("teams.kinds");
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (rows.length === 0) {
    return (
      <EmptyState icon={LayoutGrid} title={t("emptyTitle")}>
        {t("empty")}
      </EmptyState>
    );
  }
  return (
    <section aria-label={t("aria")}>
      {error && (
        <p role="alert" className="px-2 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <div aria-hidden className={cn(TYPE_ROW, "hidden h-8 border-b border-border text-xs font-medium text-muted-foreground medium:grid")}>
        <span>{t("nameAndLink")}</span>
        <span>{t("kind")}</span>
        <span>{t("hosts")}</span>
        <span>{t("on")}</span>
        <span />
      </div>
      <ul>
        {rows.map((et) => {
          const bookable = et.schedulingType !== "managed";
          const url = `${appUrl}/team/${teamSlug}/${et.slug}`;
          return (
            <li key={et.id} className={cn(TYPE_ROW, "min-h-14 gap-y-1 border-b border-border py-2 medium:gap-y-0")}>
              <div className={cn("flex min-w-0 flex-col gap-0.5", !et.enabled && "text-muted-foreground")}>
                {canManage ? (
                  <Link href={`/teams/${teamId}/event-types/${et.id}`} className="w-fit max-w-full text-sm font-medium break-words hover:underline">
                    {et.title}
                  </Link>
                ) : (
                  <span className="text-sm font-medium break-words">{et.title}</span>
                )}
                {bookable && <span className="truncate font-mono text-xs text-muted-foreground">{`/team/${teamSlug}/${et.slug}`}</span>}
              </div>
              <div className="col-span-3 row-start-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground medium:contents medium:text-sm medium:text-foreground">
                <span>
                  <Badge variant="chip">{tk(et.schedulingType)}</Badge>
                </span>
                <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="min-w-0 break-words">{et.hostsLine}</span>
                  {et.noHosts && (
                    // Without hosts the booking page shows no times at all.
                    <Badge variant="attention">{t("noHosts")}</Badge>
                  )}
                </span>
              </div>
              <span className="col-start-2 row-start-1 flex h-7 items-center medium:col-start-auto medium:row-start-auto">
                {canManage ? (
                  <TeamTypeSwitch teamId={teamId} row={et} toggle={toggle} onError={setError} />
                ) : (
                  !et.enabled && <Badge variant="chip">{t("off")}</Badge>
                )}
              </span>
              <span className="col-start-3 row-start-1 medium:col-start-auto medium:row-start-auto">
                <RowMenu label={et.title}>
                  {canManage && (
                    <DropdownMenuItem asChild>
                      <Link href={`/teams/${teamId}/event-types/${et.id}`}>
                        <Pencil aria-hidden />
                        {t("edit")}
                      </Link>
                    </DropdownMenuItem>
                  )}
                  {bookable && (
                    <DropdownMenuItem
                      onSelect={async () => {
                        await copyText(url);
                        setCopied(et.id);
                      }}
                    >
                      <Copy aria-hidden />
                      {copied === et.id ? t("linkCopied") : t("copyLink")}
                    </DropdownMenuItem>
                  )}
                  {et.embeddable && (
                    <DropdownMenuItem asChild>
                      <Link href={`${embedBase}${et.id}`} scroll={false}>
                        <Code2 aria-hidden />
                        {t("embed")}
                      </Link>
                    </DropdownMenuItem>
                  )}
                  {bookable && (
                    <DropdownMenuItem asChild>
                      <a href={url}>
                        <ExternalLink aria-hidden />
                        {t("openBookingPage")}
                      </a>
                    </DropdownMenuItem>
                  )}
                </RowMenu>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ------------------------------------------------------------------ the team page

/**
 * The ⋮ at the top bar's end: the team's Bookings (every host's, in the Bookings list's team view),
 * Download a report (the team's bookings as CSV), Embed (the team's booking page on another site) and Copy
 * link, after the open tab's own items (`items`). The report and embed sheets open on the tab that is showing.
 */
export function TeamMenu({ teamId, publicUrl, embeddable, items, leave }: {
  teamId: string;
  publicUrl: string;
  embeddable: boolean;
  items?: ReactNode;
  /** The viewer is in the team (not as an admin): Leave team ends the menu. */
  leave?: { teamName: string };
}) {
  const t = useTranslations("teams.menu");
  const [leaving, setLeaving] = useState(false);
  const pathname = usePathname();
  const params = useSearchParams();
  const embed = new URLSearchParams(params);
  embed.set("embed", `team:${teamId}`);
  embed.delete("report");
  const report = new URLSearchParams(params);
  report.delete("embed");
  report.set("report", "1");
  return (
    <>
      <TopBarMenu>
        {items}
        {items ? <DropdownMenuSeparator /> : null}
        <DropdownMenuItem asChild>
          <Link href={`/bookings?team=${encodeURIComponent(teamId)}`}>
            <CalendarDays aria-hidden />
            {t("bookings")}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href={`${pathname}?${report}`} scroll={false}>
            <Download aria-hidden />
            {t("report")}
          </Link>
        </DropdownMenuItem>
        {embeddable && (
          <DropdownMenuItem asChild>
            <Link href={`${pathname}?${embed}`} scroll={false}>
              <Code2 aria-hidden />
              {t("embed")}
            </Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => copyText(publicUrl)}>
          <Copy aria-hidden />
          {t("copyPublicLink")}
        </DropdownMenuItem>
        {leave && (
          <>
            <DropdownMenuSeparator />
            <LeaveTeamItem onSelect={() => setLeaving(true)} />
          </>
        )}
      </TopBarMenu>
      {leave && <LeaveTeamDialog teamId={teamId} teamName={leave.teamName} open={leaving} onOpenChange={setLeaving} />}
    </>
  );
}

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/** An admin who is not in the team: one quiet line, with Add me (joins at once, as a team member). */
export function JoinLine({ selfId, add }: { selfId: string; add: Action }) {
  const t = useTranslations("teams.page");
  const serverText = useServerText();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const join = () =>
    startTransition(async () => {
      const data = new FormData();
      data.set("payload", JSON.stringify({ userId: selfId, isManager: false }));
      const state = await add(idle, data);
      setError(state.status === "error" ? (serverText(state.message) ?? t("addMeFailed")) : null);
    });
  return (
    <div className="flex flex-col gap-1">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
        {t("notInTeam")}
        <Button type="button" variant="outline" size="bar" disabled={pending} onClick={join}>
          {t("addMe")}
        </Button>
      </p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * The team page (rules 13 and 14): the path on the left (Administration / Teams / <name> for an
 * admin, Teams / <name> for a manager), the team's name centred, the tab's actions and the ⋮ at
 * the end; the centred icon tabs that fold into "+N More"; one centred column. The tabs' columns
 * come from the server at once, so switching tabs needs no trip to it; a tab the server leaves
 * out (one that is costly to load) is asked for when it is opened, with one quiet line until it
 * comes (rule 12). A tab's sheet shows only while that tab is open.
 */
export function TeamPageView({ name, viewer, panels, menu, sheet, join }: {
  name: string;
  viewer: TeamViewer;
  panels: Partial<Record<TeamTabId, TeamPanel>>;
  /** The top bar's ⋮ (TeamMenu), with the open tab's items first. */
  menu: { teamId: string; publicUrl: string; embeddable: boolean; leave?: { teamName: string } };
  /** A sheet for the whole page (the team's embed code), whatever the tab. */
  sheet?: ReactNode;
  /** The not-in-the-team line, at the top of every tab's column. */
  join?: ReactNode;
}) {
  const t = useTranslations("teams.page");
  const tabs: ConfigTab<TeamTabId>[] = teamTabs(viewer).map((id) => ({ id, label: t(`tabs.${TAB_KEYS[id]}`), icon: TAB_ICONS[id] }));
  const tab = useConfigTab(tabs);
  const panel = panels[tab];
  const router = useRouter();
  const asked = useRef<TeamTabId | null>(null);
  useEffect(() => {
    // Cleared whenever the tab's panel is here, so a refresh that drops it asks again later.
    if (panel) {
      asked.current = null;
      return;
    }
    if (asked.current === tab) return;
    asked.current = tab;
    router.replace(`${window.location.pathname}${window.location.search}`, { scroll: false });
  }, [panel, tab, router]);
  const actions = tabActions(viewer, tab).flatMap((action) => {
    const node = panel?.actions?.[action];
    return node ? [<Fragment key={action}>{node}</Fragment>] : [];
  });
  return (
    // A tab's form (Settings) reports itself to the footer the page draws.
    <FooterFormSlot>
      <PageFrame
        // The team's Settings tab is its configuration; every other tab is a list.
        kind={tab === "settings" ? "form" : "list"}
        header={
          <PageHeader
            crumbs={[{ label: name }]}
            actions={
              <>
                {actions}
                <TeamMenu {...menu} items={panel?.menuItems} />
              </>
            }
          />
        }
        tabs={<ConfigTabs label={name} tabs={tabs} current={tab} />}
        footer={panel?.footer}
        sheet={sheet ?? panel?.sheet}
      >
        {join}
        {panel ? panel.content : <p className="text-sm text-muted-foreground">{t("loading")}</p>}
      </PageFrame>
    </FooterFormSlot>
  );
}
