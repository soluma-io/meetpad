import { getLocale, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { ConfigCell, ConfigTable, TIME_CELL } from "@/components/config-list";
import { ConfigSection } from "@/components/config-page";
import { getDb } from "@/db/client";
import { cn } from "@/lib/cn";
import { type ReachScope, settingsApps } from "../server/apps";

/** App, Last used. */
const APP_GRID = "grid-cols-[minmax(0,1fr)_120px] medium:grid-cols-[minmax(0,1fr)_170px]";
/** Scope, the host it sends to. */
const HOOK_GRID = "grid-cols-[minmax(0,1fr)_minmax(0,1fr)]";

/** A plain row of the list (rule 14's 32 high, 44 for a finger): it opens nothing, so it has no chevron cell. */
function Row({ grid, children, ...rest }: { grid: string; children: ReactNode; "data-testid"?: string }) {
  return (
    <div role="row" className={cn("grid min-h-8 items-center gap-3 border-b border-border px-2 pointer-coarse:min-h-11", grid)} {...rest}>
      {children}
    </div>
  );
}

/**
 * Settings > Apps, read only: the apps an admin installed that may act for the person (with when
 * each last did), then the webhooks whose scope covers their bookings, by scope and the host of
 * their address. Neither list links anywhere: only an admin changes them.
 */
export async function AppsTab({ userId, timeZone, hour12 }: { userId: string; timeZone: string; hour12: boolean }) {
  const t = await getTranslations("apps.settings");
  const locale = await getLocale();
  const { apps, webhooks } = await settingsApps(getDb(), userId);
  const when = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone, hour12 });
  const scopeText = (scope: ReachScope) =>
    scope.kind === "team" ? t("scope.team", { name: scope.name })
    : scope.kind === "eventType" ? t("scope.eventType", { title: scope.title })
    : t(`scope.${scope.kind}`);

  return (
    <>
      <ConfigSection id="apps-heading" title={t("appsTitle")} description={t("appsDescription")}>
        <ConfigTable
          label={t("appsTable")}
          grid={APP_GRID}
          columns={[{ label: t("appColumns.name") }, { label: t("appColumns.lastUsed") }]}
          empty={apps.length ? undefined : t("appsEmpty")}
        >
          {apps.map((app) => (
            <Row key={app.id} grid={APP_GRID} data-testid="settings-app">
              <ConfigCell title={app.name}>{app.name}</ConfigCell>
              <ConfigCell className={TIME_CELL}>{app.lastUsedAt ? when.format(app.lastUsedAt) : t("never")}</ConfigCell>
            </Row>
          ))}
        </ConfigTable>
      </ConfigSection>
      <ConfigSection id="webhooks-heading" title={t("webhooksTitle")} description={t("webhooksDescription")}>
        <ConfigTable
          label={t("webhooksTable")}
          grid={HOOK_GRID}
          columns={[{ label: t("webhookColumns.scope") }, { label: t("webhookColumns.host") }]}
          empty={webhooks.length ? undefined : t("webhooksEmpty")}
        >
          {webhooks.map((hook) => {
            const scope = scopeText(hook.scope);
            return (
              <Row key={hook.id} grid={HOOK_GRID} data-testid="settings-webhook">
                <ConfigCell title={scope}>{scope}</ConfigCell>
                <ConfigCell title={hook.host} className="font-mono text-xs text-muted-foreground">
                  {hook.host}
                </ConfigCell>
              </Row>
            );
          })}
        </ConfigTable>
      </ConfigSection>
      <p className="text-xs text-muted-foreground">{t("readOnly")}</p>
    </>
  );
}
