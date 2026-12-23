import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { ConfigCell, ConfigTable, ConfigTableRow, TIME_CELL } from "@/components/config-list";
import { ConfigSection } from "@/components/config-page";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isAuditAction } from "../actions";
import { detailText } from "../details";
import { auditFilterHref } from "../filters";
import { ACTION_LABEL_KEYS } from "../labels";
import type { AuditLogViewData } from "../server/load";
import { AuditFilters } from "./audit-filters";

/** Time, Action, Person, Target, IP, Details; a phone keeps Time, Action and Person. Rows open nothing. */
const GRID =
  "grid-cols-[110px_minmax(0,1fr)_minmax(0,1fr)] medium:grid-cols-[180px_minmax(0,1.1fr)_minmax(0,1.2fr)_minmax(0,1.2fr)_120px_minmax(0,1.4fr)]";
const WIDE = "max-medium:hidden";
/** The CSV download of the same filtered view (app/api/admin/audit-log). */
const EXPORT_PATH = "/api/admin/audit-log";

/**
 * The audit log (ADM-010): filters, then a full-width table of events newest first, one page at a
 * time by cursor, and a CSV download of the filtered view. Self-contained: give it the loader's data and the page's address (`path`, plus
 * `keep` for query values such as the tab), so it can sit on any page.
 */
export async function AuditLog({ data, path, keep = {} }: { data: AuditLogViewData; path: string; keep?: Record<string, string> }) {
  const t = await getTranslations("audit.log");
  const { filter, rows, next } = data;
  const filtered = Boolean(filter.action || filter.category || filter.actor || filter.from || filter.to || filter.q || filter.targetType);
  const label = (action: string) => (isAuditAction(action) ? t(`actions.${ACTION_LABEL_KEYS[action]}`) : action);
  return (
    <ConfigSection id="audit-log-heading" title={t("title")} description={t("description")}>
      <AuditFilters filter={filter} people={data.people} path={path} keep={keep} weekStart={data.weekStart} />
      <ConfigTable
        label={t("tableLabel")}
        grid={GRID}
        columns={[
          { label: t("columns.time") },
          { label: t("columns.action") },
          { label: t("columns.actor") },
          { label: t("columns.target"), className: WIDE },
          { label: t("columns.ip"), className: WIDE },
          { label: t("columns.details"), className: WIDE },
        ]}
        empty={rows.length ? undefined : filtered || filter.cursor ? t("empty") : t("emptyAll")}
      >
        {rows.map((row) => {
          const actor = row.actorLabel || row.actorId || t("system");
          const target = row.targetLabel || row.targetId || "";
          const details = detailText(row.data);
          return (
            <ConfigTableRow key={row.id} grid={GRID} data-testid={`audit-row-${row.id}`}>
              {/* A time is never cut: on a phone it wraps under its date instead. */}
              <ConfigCell title={row.at.toISOString()} className={TIME_CELL}>{row.when}</ConfigCell>
              <ConfigCell title={row.action}>{label(row.action)}</ConfigCell>
              <ConfigCell title={actor}>
                {actor}
                {row.impersonatorId && <span className="ml-1 text-xs text-muted-foreground">{t("impersonated")}</span>}
              </ConfigCell>
              <ConfigCell title={target} className={WIDE}>{target}</ConfigCell>
              <ConfigCell title={row.userAgent ?? undefined} className={`${WIDE} font-mono text-xs text-muted-foreground`}>{row.ip ?? ""}</ConfigCell>
              <ConfigCell title={details} className={`${WIDE} font-mono text-xs text-muted-foreground`}>{details}</ConfigCell>
            </ConfigTableRow>
          );
        })}
      </ConfigTable>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {rows.length > 0 && (
          <Button asChild variant="ghost" className="mr-auto h-8 font-normal max-medium:h-10">
            <a href={auditFilterHref(EXPORT_PATH, { ...filter, cursor: undefined })} download>
              <Download aria-hidden />
              {t("export")}
            </a>
          </Button>
        )}
        <nav aria-label={t("pages")} className="flex gap-2">
          {filter.cursor && (
            <Button asChild variant="outline" className="h-8 font-normal max-medium:h-10">
              <Link href={auditFilterHref(path, { ...filter, cursor: undefined }, keep)} scroll={false}>{t("newest")}</Link>
            </Button>
          )}
          {next && (
            <Button asChild variant="outline" className="h-8 font-normal max-medium:h-10">
              <Link href={auditFilterHref(path, { ...filter, cursor: next }, keep)} scroll={false}>{t("older")}</Link>
            </Button>
          )}
        </nav>
      </div>
    </ConfigSection>
  );
}
