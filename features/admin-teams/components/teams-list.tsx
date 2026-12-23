import { Users } from "lucide-react";
import { useTranslations } from "next-intl";
import { ConfigCell, ConfigSearch, ConfigTable, ConfigTableRow, Initials } from "@/components/config-list";
import { ConfigSection } from "@/components/config-page";
import { EmptyState } from "@/components/shell/empty-state";
import type { AdminTeamRow } from "../server/list";

/**
 * Name (the team's public address on a muted line under it), Members, Managers, Event types,
 * Private, the chevron; a phone keeps Name, Members and the chevron. No value is cut: each wraps.
 */
const GRID = "grid-cols-[minmax(0,1fr)_72px_16px] medium:grid-cols-[minmax(0,2fr)_72px_minmax(0,1.5fr)_88px_56px_16px]";
const WIDE = "max-medium:hidden";

/**
 * Administration / Teams (rule 14): a search the column's width, then every team as a row that
 * opens the team's page (the standard empty state while there is none). No Filter and no chips:
 * the list has nothing to filter by but its search.
 * `managed`: a manager's Teams page, the teams they manage (a few, so no search).
 * `organization`: the name of a hosted organization, one of the server's several, named in place of "this server".
 */
export function TeamsList({ rows, query, managed = false, organization }: { rows: AdminTeamRow[]; query?: string; managed?: boolean; organization?: string | null }) {
  const t = useTranslations("adminTeams.list");
  return (
    <ConfigSection
      id="teams-heading"
      title={managed ? t("managed.title") : t("title")}
      description={managed ? t("managed.description") : organization ? t("descriptionIn", { organization }) : t("description")}
    >
      {!managed && <ConfigSearch label={t("searchLabel")} placeholder={t("searchPlaceholder")} defaultValue={query} />}
      {rows.length === 0 && !query ? (
        <EmptyState icon={Users} title={t("emptyTitle")}>
          {managed ? t("managed.empty") : t("empty")}
        </EmptyState>
      ) : (
        <ConfigTable
          label={t("tableLabel")}
          grid={GRID}
          columns={[
            { label: t("columns.name") },
            { label: t("columns.members") },
            { label: t("columns.managers"), className: WIDE },
            { label: t("columns.eventTypes"), className: WIDE },
            { label: t("columns.private"), className: WIDE },
            { label: "" },
          ]}
          empty={rows.length ? undefined : t("emptyFiltered")}
        >
          {rows.map((row) => {
            const managers = row.managers.join(", ");
            const path = `/team/${row.slug}`;
            return (
              <ConfigTableRow key={row.id} grid={GRID} href={`/teams/${row.id}`} label={t("open", { name: row.name })} data-testid={`team-row-${row.slug}`}>
                <span role="cell" className="flex min-w-0 items-center gap-2 py-1.5">
                  <Initials name={row.name} image={row.logoUrl} />
                  <span className="flex min-w-0 flex-col">
                    <span className="break-words">{row.name}</span>
                    <span title={path} className="truncate text-xs text-muted-foreground">{path}</span>
                  </span>
                </span>
                <ConfigCell className="tabular-nums">{row.members}</ConfigCell>
                {managers ? (
                  <span role="cell" className={`${WIDE} min-w-0 py-1.5 break-words`}>
                    {managers}
                  </span>
                ) : (
                  <ConfigCell className={`${WIDE} text-muted-foreground`}>{t("noManagers")}</ConfigCell>
                )}
                <ConfigCell className={`${WIDE} tabular-nums`}>{row.eventTypes}</ConfigCell>
                <ConfigCell className={row.isPrivate ? WIDE : `${WIDE} text-muted-foreground`}>{row.isPrivate ? t("yes") : t("no")}</ConfigCell>
              </ConfigTableRow>
            );
          })}
        </ConfigTable>
      )}
    </ConfigSection>
  );
}
