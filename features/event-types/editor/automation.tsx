import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { ConfigCell, ConfigTable, ConfigTableRow } from "@/components/config-list";
import { Badge } from "@/components/ui/badge";
import { CALENDARS_PATH } from "@/features/calendars/components/display";
import type { CoveringWebhook } from "@/features/webhooks/server/emit";
import { SectionHeading } from "./editor-sections";
import type { ConnectionOption } from "./state";

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/**
 * Account, Status, then the row's chevron cell (`ConfigTableRow` always draws it), 0 wide: these rows open nothing.
 * Without its column the cell drops to a blank second line.
 */
const APP_GRID = "grid-cols-[minmax(0,1fr)_110px_0px]";
/**
 * Address host, Where it was made, Status, the empty chevron cell. A phone keeps Host and Status, where it was made
 * folded under the host.
 */
const HOOK_GRID = "grid-cols-[minmax(0,1fr)_110px_0px] medium:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_110px_0px]";
const WIDE = "max-medium:hidden";

/**
 * Apps: the accounts this event type's bookings use, its calendars and video meetings. They are
 * connected once for every event type (in Calendars); there are no per-event-type app settings.
 */
export async function AppsSection({ connections, team }: { connections: ConnectionOption[] | null; team: boolean }) {
  const t = await getTranslations("eventTypes.apps");
  return (
    <section aria-labelledby="apps-title" className="flex flex-col gap-4">
      <SectionHeading id="apps" />
      {team || !connections ? (
        <p className="text-sm text-muted-foreground">{t("team")}</p>
      ) : (
        <ConfigTable
          label={t("table")}
          grid={APP_GRID}
          columns={[{ label: t("columns.account") }, { label: t("columns.status") }, { label: "" }]}
          empty={connections.length ? undefined : t("empty")}
        >
          {connections.map((c) => (
            <ConfigTableRow key={c.id} grid={APP_GRID} data-testid="editor-app">
              <ConfigCell title={c.label}>
                <span className="font-medium">{c.providerName}</span> <span className="text-muted-foreground">{c.label}</span>
              </ConfigCell>
              <ConfigCell>
                <Badge variant={c.invalid ? "attention" : "chip"}>{c.invalid ? t("broken") : t("connected")}</Badge>
              </ConfigCell>
            </ConfigTableRow>
          ))}
        </ConfigTable>
      )}
      <Link href={CALENDARS_PATH} className="self-start text-sm underline underline-offset-4">
        {t("manage")}
      </Link>
    </section>
  );
}

/**
 * Webhooks: every webhook a booking of this event type reaches, wherever it was made (for the whole
 * organization, its team, its owner, this event type). Only an admin makes and changes them, in
 * Settings > Integrations; the list names the host of each address, never the whole address.
 */
export async function WebhooksSection({ hooks, manageHref }: { hooks: CoveringWebhook[]; manageHref: string | null }) {
  const t = await getTranslations("eventTypes.webhooks");
  return (
    <section aria-labelledby="webhooks-title" className="flex flex-col gap-4">
      <SectionHeading id="webhooks" />
      <ConfigTable
        label={t("table")}
        grid={HOOK_GRID}
        columns={[{ label: t("columns.host") }, { label: t("columns.scope"), className: WIDE }, { label: t("columns.status") }, { label: "" }]}
        empty={hooks.length ? undefined : t("empty")}
      >
        {hooks.map((h) => (
          <ConfigTableRow key={h.id} grid={HOOK_GRID} data-testid="editor-webhook">
            <span role="cell" className="flex min-w-0 flex-col py-1">
              <span title={hostOf(h.url)} className="truncate font-mono text-xs">
                {hostOf(h.url)}
              </span>
              <span className="text-xs text-muted-foreground medium:hidden">{t("scopeLine", { scope: t(`scope.${h.scope}`) })}</span>
            </span>
            <ConfigCell className={`text-muted-foreground ${WIDE}`}>{t(`scope.${h.scope}`)}</ConfigCell>
            <ConfigCell>
              <Badge variant="chip">{h.active ? t("active") : t("paused")}</Badge>
            </ConfigCell>
          </ConfigTableRow>
        ))}
      </ConfigTable>
      {manageHref ? (
        <Link href={manageHref} className="self-start text-sm underline underline-offset-4">
          {t("manage")}
        </Link>
      ) : (
        <p className="text-xs text-muted-foreground">{t("readOnly")}</p>
      )}
    </section>
  );
}
