import { Tags } from "lucide-react";
import { useTranslations } from "next-intl";
import { ConfigTable, ConfigTableRow, EmptyMark } from "@/components/config-list";
import { ConfigSection, SectionAdd } from "@/components/config-page";
import { RowMenu } from "@/components/overflow-menu";
import { EmptyState } from "@/components/shell/empty-state";
import { Badge } from "@/components/ui/badge";
import { MEMBER_ATTRIBUTES_SECTION } from "@/features/teams/components/team-tabs";
import { type AttributeDef, isSelectType } from "./attribute-draft";
import { AttributesCsvItems, AttributesExportError } from "./attributes-menu";

/** Name, Key, Type, Options, the chevron; a phone keeps Name, Type and the chevron. Every value wraps; none is cut. */
const GRID = "grid-cols-[minmax(0,1fr)_128px_16px] medium:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_128px_minmax(0,1.4fr)_16px]";
const WIDE = "max-medium:hidden";

/**
 * Team page > Settings > Member attributes (rule 14's table in rule 13's column): the team's
 * attributes in their order. A row opens the attribute (`hrefFor`); "+ Attribute" and the section's
 * ⋮ with Import CSV and Export CSV are on the heading's line. Members' values are set on the Members tab.
 */
export function AttributesList({ teamId, attributes, hrefFor, newHref, importHref }: {
  teamId: string;
  attributes: readonly AttributeDef[];
  hrefFor: (id: string) => string;
  newHref: string;
  importHref: string;
}) {
  const t = useTranslations("attributes");
  return (
    <ConfigSection
      id={MEMBER_ATTRIBUTES_SECTION}
      title={t("tab.title")}
      description={t("tab.description")}
      action={
        <div className="flex shrink-0 items-center gap-1">
          <SectionAdd href={newHref} label={t("tab.add")} scroll={false} />
          <RowMenu label={t("tab.title")}>
            <AttributesCsvItems teamId={teamId} importHref={importHref} />
          </RowMenu>
        </div>
      }
    >
      <AttributesExportError />
      {attributes.length === 0 ? (
        <EmptyState icon={Tags} title={t("tab.emptyTitle")}>
          {t("tab.empty")}
        </EmptyState>
      ) : (
        <ConfigTable
          label={t("tab.tableLabel")}
          grid={GRID}
          columns={[
            { label: t("tab.columns.name") },
            { label: t("tab.columns.key"), className: WIDE },
            { label: t("tab.columns.type") },
            { label: t("tab.columns.options"), className: WIDE },
            { label: "" },
          ]}
        >
          {attributes.map((a) => {
            const options = isSelectType(a.type) ? a.options.map((o) => o.value).join(", ") : "";
            return (
              <ConfigTableRow key={a.id} grid={GRID} href={hrefFor(a.id)} label={t("tab.open", { name: a.name })} data-testid={`attribute-row-${a.slug}`}>
                <span role="cell" className="min-w-0 py-1.5 break-words">
                  {a.name}
                </span>
                <span role="cell" className={`${WIDE} min-w-0 py-1.5 font-mono text-xs break-all text-muted-foreground`}>
                  {a.slug}
                </span>
                <span role="cell" className="min-w-0">
                  <Badge variant="chip">{t(`types.${a.type}`)}</Badge>
                </span>
                <span role="cell" className={`${WIDE} min-w-0 py-1.5 break-words`}>
                  {options || <EmptyMark />}
                </span>
              </ConfigTableRow>
            );
          })}
        </ConfigTable>
      )}
    </ConfigSection>
  );
}
