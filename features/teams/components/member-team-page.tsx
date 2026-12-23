"use client";

import { CalendarRange, Copy, ExternalLink } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { ConfigCell, ConfigTable, ConfigTableRow, Initials } from "@/components/config-list";
import { ConfigSection } from "@/components/config-page";
import { TopBarMenu } from "@/components/overflow-menu";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/shell/empty-state";
import { PageFrame } from "@/components/shell/page-frame";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import type { MemberTeamRow, MemberTeamView } from "../server/member-view";
import { LeaveTeamDialog, LeaveTeamItem } from "./leave-team";
import { copyText } from "./team-cards";

/** Team (its public address under it), the chevron. */
const LIST_GRID = "grid-cols-[minmax(0,1fr)_16px]";

/**
 * Teams, the teams someone is in without managing them (TEAM-022): by name and public address, no
 * counts. Each row opens the team's page. `alongside`: the person also manages teams, listed above
 * with their counts, so this list has a heading of its own.
 */
export function MemberTeamsList({ rows, alongside }: { rows: MemberTeamRow[]; alongside: boolean }) {
  const t = useTranslations("teams.memberView");
  return (
    <ConfigSection id="member-teams-heading" title={alongside ? t("listAlsoTitle") : t("listTitle")} description={t("listIntro")}>
      <ConfigTable label={t("listTitle")} grid={LIST_GRID} columns={[{ label: t("columns.team") }, { label: "" }]}>
        {rows.map((row) => {
          const path = `/team/${row.slug}`;
          return (
            <ConfigTableRow key={row.id} grid={LIST_GRID} href={`/teams/${row.id}`} label={t("open", { name: row.name })} data-testid={`team-row-${row.slug}`}>
              <span role="cell" className="flex min-w-0 items-center gap-2 py-1.5">
                <Initials name={row.name} image={row.logoUrl} />
                <span className="flex min-w-0 flex-col">
                  <span className="break-words">{row.name}</span>
                  <span title={path} className="truncate text-xs text-muted-foreground">
                    {path}
                  </span>
                </span>
              </span>
            </ConfigTableRow>
          );
        })}
      </ConfigTable>
    </ConfigSection>
  );
}

/** Event type (its public address under it), length: a phone keeps both. */
const TYPES_GRID = "grid-cols-[minmax(0,1fr)_auto]";
/** Name, role. */
const PEOPLE_GRID = "grid-cols-[minmax(0,1fr)_auto]";

/**
 * A team's page for someone in it who does not manage it (TEAM-022): read only, one column, no tabs.
 * The team's event types as its public page lists them, each with its public address, then who is in
 * the team by name and role (no email address: the server sends none). The ⋮ copies the team's public
 * link and holds Leave team.
 */
export function MemberTeamPage({ view, appUrl, selfId }: { view: MemberTeamView; appUrl: string; selfId: string }) {
  const t = useTranslations("teams.memberView");
  const [leaving, setLeaving] = useState(false);
  const { team } = view;
  const publicPath = `/team/${team.slug}`;
  return (
    <PageFrame
      kind="list"
      header={
        <PageHeader
          crumbs={[{ label: team.name }]}
          actions={
            <>
              <TopBarMenu>
                <DropdownMenuItem onSelect={() => copyText(`${appUrl}${publicPath}`)}>
                  <Copy aria-hidden />
                  {t("copyPublicLink")}
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <a href={`${appUrl}${publicPath}`}>
                    <ExternalLink aria-hidden />
                    {t("openPublicPage")}
                  </a>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <LeaveTeamItem onSelect={() => setLeaving(true)} />
              </TopBarMenu>
              <LeaveTeamDialog teamId={team.id} teamName={team.name} open={leaving} onOpenChange={setLeaving} />
            </>
          }
        />
      }
    >
      <ConfigSection id="team-event-types" title={t("eventTypes")} description={t("eventTypesIntro")}>
        {view.eventTypes.length === 0 ? (
          <EmptyState icon={CalendarRange} title={t("noEventTypesTitle")}>
            {t("noEventTypes")}
          </EmptyState>
        ) : (
          <ConfigTable label={t("eventTypes")} grid={TYPES_GRID} columns={[{ label: t("columns.eventType") }, { label: t("columns.length") }]}>
            {view.eventTypes.map((et) => {
              const path = `${publicPath}/${et.slug}`;
              return (
                <ConfigTableRow key={et.id} grid={TYPES_GRID} data-testid={`member-type-${et.slug}`}>
                  <span role="cell" className="flex min-w-0 flex-col py-1.5">
                    <span className="break-words">{et.title}</span>
                    <a href={`${appUrl}${path}`} className="truncate font-mono text-xs text-muted-foreground underline-offset-2 hover:underline" title={path}>
                      {path}
                    </a>
                  </span>
                  <ConfigCell className="tabular-nums text-muted-foreground">{t("minutes", { count: et.durationMinutes })}</ConfigCell>
                </ConfigTableRow>
              );
            })}
          </ConfigTable>
        )}
      </ConfigSection>
      <ConfigSection id="team-people" title={t("people")} description={team.isPrivate ? t("privateIntro") : undefined}>
        <ConfigTable label={t("people")} grid={PEOPLE_GRID} columns={[{ label: t("columns.name") }, { label: t("columns.role") }]}>
          {view.people.map((p) => (
            <ConfigTableRow key={p.userId} grid={PEOPLE_GRID} data-testid={`member-person-${p.userId}`}>
              <span role="cell" className="flex min-w-0 items-center gap-2 py-1.5">
                <Initials name={p.name} image={p.image} />
                <span className="break-words">
                  {p.name}
                  {p.userId === selfId && <span className="text-muted-foreground"> {t("you")}</span>}
                </span>
              </span>
              <ConfigCell className={p.isManager ? undefined : "text-muted-foreground"}>{p.isManager ? t("manager") : t("member")}</ConfigCell>
            </ConfigTableRow>
          ))}
        </ConfigTable>
      </ConfigSection>
    </PageFrame>
  );
}
