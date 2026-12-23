import { getTranslations } from "next-intl/server";
import { ConfigCell, ConfigSearch, ConfigTable, ConfigTableRow } from "@/components/config-list";
import { ConfigSection, SectionAdd } from "@/components/config-page";
import { dateIn } from "@/features/apps/components/viewer-time";
import { BLOCKLIST_SEARCH_PARAM, BLOCKLIST_SHEET_PARAM, type BlocklistSectionData } from "../server/loader";
import { AddBlocklistSheet } from "./add-blocklist-sheet";
import { RemoveBlocklistEntry } from "./remove-blocklist-entry";

/** Where the section sits: the page's path and the query values it keeps (e.g. `{ tab: "blocklist" }`). */
export type BlocklistPlace = { path: string; keep?: Record<string, string> };

export function blocklistHref(place: BlocklistPlace, extra: Record<string, string | undefined> = {}): string {
  const params = new URLSearchParams(place.keep);
  for (const [key, value] of Object.entries(extra)) if (value) params.set(key, value);
  const query = params.toString();
  return query ? `${place.path}?${query}` : place.path;
}

/** Value, Kind, Reason, Added by, Added on, Remove; a phone keeps Value and Remove. */
const GRID =
  "grid-cols-[minmax(0,1fr)_32px] medium:grid-cols-[minmax(0,1.3fr)_72px_minmax(0,1fr)_minmax(0,1fr)_96px_32px]";
const WIDE = "max-medium:hidden";

/**
 * The server's blocklist (ADM-015) as one self-contained section: heading, search, the entries
 * table, and "Add" in its heading, which opens the Add panel beside the page. A page places it with its loader's
 * data and its own address; nothing here assumes which page that is.
 */
export async function BlocklistSection({ data, place }: { data: BlocklistSectionData; place: BlocklistPlace }) {
  const t = await getTranslations("blocklist");
  const when = dateIn(data.prefs);
  const list = blocklistHref(place, { [BLOCKLIST_SEARCH_PARAM]: data.query || undefined });
  const addHref = blocklistHref(place, { [BLOCKLIST_SEARCH_PARAM]: data.query || undefined, [BLOCKLIST_SHEET_PARAM]: "add" });
  return (
    <>
      <ConfigSection id="blocklist-heading" title={t("title")} description={t("description")} action={<SectionAdd href={addHref} label={t("add")} scroll={false} />}>
        <ConfigSearch name={BLOCKLIST_SEARCH_PARAM} label={t("search")} placeholder={t("searchPlaceholder")} defaultValue={data.query} hidden={place.keep} />
        <ConfigTable
          label={t("tableLabel")}
          grid={GRID}
          columns={[
            { label: t("columns.value") },
            { label: t("columns.kind"), className: WIDE },
            { label: t("columns.reason"), className: WIDE },
            { label: t("columns.addedBy"), className: WIDE },
            { label: t("columns.addedOn"), className: WIDE },
            { label: t("columns.actions"), className: "sr-only" },
          ]}
          empty={data.rows.length ? undefined : data.query ? t("noMatches") : t("empty")}
        >
          {data.rows.map((row) => (
            <ConfigTableRow key={row.id} grid={GRID} data-testid={`blocklist-row-${row.value}`}>
              <ConfigCell title={row.value} className="font-mono text-xs">{row.value}</ConfigCell>
              <ConfigCell className={`${WIDE} text-muted-foreground`}>{row.kind === "email" ? t("kind.email") : t("kind.domain")}</ConfigCell>
              <ConfigCell title={row.reason ?? undefined} className={`${WIDE} text-muted-foreground`}>{row.reason ?? ""}</ConfigCell>
              <ConfigCell title={row.addedBy?.email} className={`${WIDE} text-muted-foreground`}>{row.addedBy?.name ?? t("removedAccount")}</ConfigCell>
              <ConfigCell className={`${WIDE} tabular-nums text-muted-foreground`}>{when(row.createdAt)}</ConfigCell>
              <span role="cell" className="flex justify-end">
                <RemoveBlocklistEntry id={row.id} value={row.value} />
              </span>
            </ConfigTableRow>
          ))}
        </ConfigTable>
        {data.total > data.rows.length && <p className="text-xs text-muted-foreground">{t("showing", { shown: data.rows.length, total: data.total })}</p>}
      </ConfigSection>
      {data.adding && <AddBlocklistSheet closeHref={list} />}
    </>
  );
}
