import { CalendarClock } from "lucide-react";
import { useTranslations } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import { ConfigCell, ConfigTable, ConfigTableRow } from "@/components/config-list";
import { ConfigSection, type Crumb, SectionAdd } from "@/components/config-page";
import { PrimaryAction } from "@/components/shell/primary-action";
import { SheetAction } from "@/components/shell/sheet-shortcut";
import { ShellSheet } from "@/components/shell/shell-sheet";
import { hoursSummary, workingDaysLabel } from "@/features/dashboard/overview";
import { listTimeZones } from "@/features/settings/schemas";
import {
  type TeamPanel,
  type TeamTabContext,
  type TeamTabId,
  teamTabHref,
} from "@/features/teams/components/team-tabs";
import { getTeamScheduleView } from "../server/service";
import { createTeamScheduleAction } from "../server/team-actions";
import { listTeamSchedules } from "../server/team-schedules";
import { NewScheduleForm } from "./new-schedule-form";

/**
 * The Schedules section of the team page's Availability tab, for an admin and the team's managers:
 * the team's own schedules as a rule 14 list, each row opening that schedule's editor; "+ Schedule",
 * on the section's heading and in the top bar, opens the same sheet as a person's own New schedule
 * (`?tab=availability&schedule=new`).
 */

/** A team schedule's editor. */
export const teamScheduleHref = (teamId: string, id: string) => `/teams/${teamId}/schedules/${id}`;

/** What the members' grid below the section is showing; opening and closing the sheet keeps it. */
type GridView = { view?: string; date?: string };

/**
 * The Availability tab: the members' grid on `view` and `date`, with the New schedule sheet open when
 * `schedule` is "new", or a member's time off when `timeOff` names them (their list, or with `entry` an
 * entry of theirs or "new"; `entry` comes last, so an id can be put after `&entry=`). Every link on the tab
 * is built here, so paging the grid keeps an open sheet and opening or closing the sheet keeps the grid
 * where it is.
 */
export function teamAvailabilityHref(
  teamId: string,
  { view, date, schedule, timeOff, entry }: GridView & { schedule?: "new"; timeOff?: string; entry?: string },
): string {
  const query = [
    view && `&view=${encodeURIComponent(view)}`,
    date && `&date=${encodeURIComponent(date)}`,
    schedule && `&schedule=${schedule}`,
    timeOff && `&timeOff=${encodeURIComponent(timeOff)}`,
    timeOff && entry !== undefined && `&entry=${encodeURIComponent(entry)}`,
  ];
  return `${teamTabHref(teamId, "availability")}${query.filter((part) => part !== undefined && part !== false && part !== "").join("")}`;
}

/** The tab with its New schedule sheet open. */
export const newTeamScheduleHref = (teamId: string, grid: GridView = {}) => teamAvailabilityHref(teamId, { ...grid, schedule: "new" });

/**
 * Where a page under a team's page stands (a team schedule, event type or routing form), as the
 * levels PageHeader puts after Teams: the team, linking back to the tab the item lives on (`listHref`).
 * The page adds the item's own name after it.
 */
export function teamEditorPlace(team: { id: string; name: string }, tab: TeamTabId): { crumbs: Crumb[]; listHref: string } {
  const listHref = teamTabHref(team.id, tab);
  return { crumbs: [{ label: team.name, href: listHref }], listHref };
}

export type TeamScheduleRow = { id: string; name: string; timeZone: string; hours: string };

/** Name, Hours, Time zone, the chevron; a phone keeps Name and the chevron. */
const GRID = "grid-cols-[minmax(0,1fr)_16px] medium:grid-cols-[minmax(0,1.5fr)_minmax(0,1.5fr)_minmax(0,1fr)_16px]";
const WIDE = "max-medium:hidden";

export function TeamSchedulesList({ teamId, rows, grid }: { teamId: string; rows: readonly TeamScheduleRow[]; grid?: GridView }) {
  const t = useTranslations("teamSchedules.list");
  const ts = useTranslations("teamSchedules");
  return (
    <ConfigSection
      id="team-schedules-heading"
      title={t("title")}
      description={t("description")}
      action={<SectionAdd href={newTeamScheduleHref(teamId, grid)} label={ts("add")} scroll={false} />}
    >
      <ConfigTable
        label={t("tableLabel")}
        grid={GRID}
        columns={[{ label: t("columns.name") }, { label: t("columns.hours"), className: WIDE }, { label: t("columns.timeZone"), className: WIDE }, { label: "" }]}
        empty={rows.length ? undefined : t("empty")}
      >
        {rows.map((row) => {
          const zone = row.timeZone.replaceAll("_", " ");
          return (
            <ConfigTableRow key={row.id} grid={GRID} href={teamScheduleHref(teamId, row.id)} label={t("open", { name: row.name })}>
              <ConfigCell title={row.name}>{row.name}</ConfigCell>
              <ConfigCell className={WIDE} title={row.hours}>{row.hours}</ConfigCell>
              <ConfigCell className={`${WIDE} text-muted-foreground`} title={zone}>{zone}</ConfigCell>
            </ConfigTableRow>
          );
        })}
      </ConfigTable>
    </ConfigSection>
  );
}

/** The section's loader: the list, "+ Schedule" for the top bar, and its sheet while the address asks for it. */
export async function teamSchedulesSection({ db, actor, team, user, query }: TeamTabContext): Promise<TeamPanel> {
  const schedules = await listTeamSchedules(db, actor, team.id);
  const [t, locale, views] = await Promise.all([
    getTranslations("teamSchedules"),
    getLocale(),
    Promise.all(schedules.map((s) => getTeamScheduleView(db, team.id, s.id))),
  ]);
  const rows = views.flatMap((v) =>
    v
      ? [
          {
            id: v.id,
            name: v.name,
            timeZone: v.timeZone,
            hours: [workingDaysLabel(v.rules, user.weekStart, locale, t("list.noDays")), hoursSummary(v.rules, t("list.hoursVary"))]
              .filter(Boolean)
              .join(" · "),
          },
        ]
      : [],
  );
  const grid = { view: query.view, date: query.date };
  const closeHref = teamAvailabilityHref(team.id, grid);
  return {
    content: <TeamSchedulesList teamId={team.id} rows={rows} grid={grid} />,
    actions: {
      "new-schedule": <PrimaryAction href={newTeamScheduleHref(team.id, grid)} label={t("add")} />,
    },
    sheet:
      query.schedule === "new" ? (
        <ShellSheet
          icon={CalendarClock}
          title={t("newSchedule")}
          closeHref={closeHref}
          footer={{ action: <SheetAction form="new-team-schedule-form">{t("create")}</SheetAction> }}
        >
          <NewScheduleForm
            id="new-team-schedule-form"
            action={createTeamScheduleAction.bind(null, team.id)}
            timeZones={listTimeZones()}
            defaultTimeZone={user.timeZone}
          />
        </ShellSheet>
      ) : undefined,
  };
}
