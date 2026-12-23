import { getTranslations } from "next-intl/server";
import { ConfigCell, ConfigTable, ConfigTableRow, TIME_CELL } from "@/components/config-list";
import { ConfigSection, SectionAdd } from "@/components/config-page";
import type { InstalledApp } from "../server/service";

/**
 * Name, Scopes, Last used, the chevron; a phone keeps Name, Last used and the chevron, the scopes folded under the
 * name. Scopes are never cut: they wrap.
 */
const GRID = "grid-cols-[minmax(0,1fr)_96px_16px] medium:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_150px_16px]";
const WIDE = "max-medium:hidden";
const SCOPES = "font-mono text-xs text-muted-foreground wrap-anywhere";
export const INSTALL_APP_HREF = "/settings/integrations/apps/new";
export const appHref = (id: string) => `/settings/integrations/apps/${id}`;

/**
 * Administration > Integrations > Apps (rule 14's list): the installed apps with their scopes and
 * when each last acted, "Install app" in its heading. A row opens the app's page.
 * `when` writes a time in the viewer's language and zone.
 */
export async function AppsTab({ apps, when }: { apps: readonly InstalledApp[]; when: (at: Date) => string }) {
  const t = await getTranslations("integrations.apps");
  return (
    <ConfigSection id="apps-heading" title={t("title")} description={t("description")} action={<SectionAdd href={INSTALL_APP_HREF} label={t("install")} />}>
      <ConfigTable
        label={t("tableLabel")}
        grid={GRID}
        columns={[
          { label: t("columns.name") },
          { label: t("columns.scopes"), className: WIDE },
          { label: t("columns.lastUsed") },
          { label: "" },
        ]}
        empty={apps.length ? undefined : t("empty")}
      >
        {apps.map((app) => {
          const scopes = app.scopes.join(", ");
          return (
            <ConfigTableRow
              key={app.id}
              grid={GRID}
              href={appHref(app.id)}
              label={t("open", { name: app.name })}
              data-testid={`app-row-${app.id}`}
            >
              {/* On a phone the Scopes column is hidden: they fold under the name, whole, as a muted line. */}
              <span role="cell" className="flex min-w-0 flex-col py-1">
                <span className="truncate" title={app.name}>{app.name}</span>
                <span className={`${SCOPES} medium:hidden`}>{scopes}</span>
              </span>
              <ConfigCell wrap className={`${WIDE} ${SCOPES}`}>
                {scopes}
              </ConfigCell>
              <ConfigCell className={TIME_CELL}>
                {app.lastUsedAt ? when(app.lastUsedAt) : t("never")}
              </ConfigCell>
            </ConfigTableRow>
          );
        })}
      </ConfigTable>
    </ConfigSection>
  );
}
