import { getTranslations } from "next-intl/server";
import { ConfigCell, ConfigTable, ConfigTableRow } from "@/components/config-list";
import { ConfigSection, SectionAdd } from "@/components/config-page";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { dateTimeIn } from "@/features/apps/components/viewer-time";
import type { FormatPrefs } from "@/lib/format";
import { DOMAIN_PARAM, DOMAINS_SHEET_PARAM, type DomainsSectionData } from "../server/loader";
import { GRACE_MS, MAX_CUSTOM_DOMAINS, PENDING_TTL_MS } from "../server/service";
import { AddDomainSheet } from "./add-domain-sheet";
import { DomainBadges } from "./domain-badges";
import { DomainRowMenu } from "./domain-row-menu";
import { DomainSheet } from "./domain-sheet";
import { domainRowView } from "./view";

/** `path` with the section's own query value, or without any (the list). */
export function domainsHref(path: string, param?: { [DOMAINS_SHEET_PARAM]: "add" } | { [DOMAIN_PARAM]: string }): string {
  const query = new URLSearchParams(param).toString();
  return query ? `${path}?${query}` : path;
}

/** Domain, Kind, Status, ⋮; a phone keeps Domain, Status and ⋮. */
const GRID = "grid-cols-[minmax(0,1fr)_minmax(0,1fr)_32px_0px] medium:grid-cols-[minmax(0,1.4fr)_96px_minmax(0,1fr)_32px_0px]";
const WIDE = "max-medium:hidden";

/**
 * Settings > General > Domains (ADR-0023, Stage 7), on a server with several organizations: the
 * organization's own subdomain and its custom domains, "Add domain" in the heading (unless its
 * plan has none, or it has as many as it may), each row's ⋮, and the Add and domain sheets
 * addressed on the hosting page (`path`). Times are written here, in the viewer's language and zone.
 */
export async function DomainsSection({ data, prefs, path }: { data: DomainsSectionData; prefs: FormatPrefs; path: string }) {
  const t = await getTranslations("domains");
  const options = { when: dateTimeIn(prefs), now: new Date().getTime(), graceMs: GRACE_MS, pendingTtlMs: PENDING_TTL_MS };
  const rows = data.domains.map((domain) => domainRowView(domain, options));
  const canAdd = data.allowed && !data.full;
  const signIn = data.cnameTarget;
  const failing = rows.filter((row) => row.failing);
  const sheet = data.sheet;
  return (
    <>
      <ConfigSection
        id="domains-heading"
        title={t("title")}
        description={t("description")}
        action={canAdd && <SectionAdd href={domainsHref(path, { [DOMAINS_SHEET_PARAM]: "add" })} label={t("add")} scroll={false} />}
      >
        {!data.allowed && <p className="text-sm text-muted-foreground">{t("notAllowed")}</p>}
        {data.allowed && data.full && <p className="text-sm text-muted-foreground">{t("full", { max: MAX_CUSTOM_DOMAINS })}</p>}
        {failing.map((row) => (
          <Alert key={row.host}>
            <AlertDescription>{t("failing", { host: row.host, since: row.failing!.since, until: row.failing!.until, hours: data.graceHours })}</AlertDescription>
          </Alert>
        ))}
        <ConfigTable
          label={t("tableLabel")}
          grid={GRID}
          columns={[
            { label: t("columns.host") },
            { label: t("columns.kind"), className: WIDE },
            { label: t("columns.status") },
            { label: t("columns.actions"), className: "sr-only" },
          ]}
          empty={rows.length ? undefined : t("empty")}
        >
          {rows.map((row) => (
            <ConfigTableRow key={row.host} grid={GRID} data-testid={`domain-row-${row.host}`}>
              <ConfigCell title={row.host} className="font-mono text-xs">{row.host}</ConfigCell>
              <ConfigCell className={`${WIDE} text-muted-foreground`}>{row.kind === "custom" ? t("kind.custom") : t("kind.subdomain")}</ConfigCell>
              <span role="cell" className="min-w-0 py-1">
                <DomainBadges domain={row} />
              </span>
              <span role="cell" className="flex justify-end">
                <DomainRowMenu domain={row} recordsHref={domainsHref(path, { [DOMAIN_PARAM]: row.host })} signIn={signIn} />
              </span>
            </ConfigTableRow>
          ))}
        </ConfigTable>
      </ConfigSection>
      {sheet?.kind === "add" && canAdd && <AddDomainSheet closeHref={path} recordsHrefPrefix={`${path}?${DOMAIN_PARAM}=`} />}
      {sheet?.kind === "domain" && (
        <DomainSheet
          key={sheet.domain.host}
          domain={domainRowView(sheet.domain, options)}
          records={sheet.records}
          closeHref={path}
          signIn={signIn}
          graceHours={data.graceHours}
          allowed={data.allowed}
        />
      )}
    </>
  );
}
