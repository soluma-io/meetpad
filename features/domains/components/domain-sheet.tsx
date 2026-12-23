"use client";

import { Globe } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";
import { TopBarMenu } from "@/components/overflow-menu";
import { LockedReason } from "@/components/locked-reason";
import { ShellSheet } from "@/components/shell/shell-sheet";
import { SheetAction } from "@/components/shell/sheet-shortcut";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { CopyButton } from "@/features/dashboard/components/copy-button";
import { idle } from "@/lib/actions";
import { useServerText } from "@/lib/i18n/server-text-client";
import { submitWithoutReset } from "@/lib/submit-without-reset";
import type { DomainRecords } from "../server/loader";
import { type DomainActionState, verifyDomainAction } from "../server/actions";
import { DomainBadges } from "./domain-badges";
import { MakePrimaryDialog, RemoveDomainDialog } from "./domain-dialogs";
import type { DomainRowView } from "./view";

const FORM_ID = "verify-domain-form";
const LOCKED_ID = "verify-domain-locked";
/** DNS record types: the same in every language. */
const TYPES = { txt: "TXT", cname: "CNAME" } as const;

/** One DNS record to create: its type, name and value, the name and value with a copy button. */
function DnsRecord({ kind, record }: { kind: keyof typeof TYPES; record: { name: string; value: string } }) {
  const t = useTranslations("domains.sheet");
  const rows = [
    { id: "type", label: t("type"), value: TYPES[kind], copy: false },
    { id: "name", label: t("name"), value: record.name, copy: true },
    { id: "value", label: t("value"), value: record.value, copy: true },
  ];
  return (
    <section aria-labelledby={`domain-${kind}-heading`} data-testid={`domain-record-${kind}`} className="flex flex-col gap-3 rounded-md border border-border p-3">
      <div className="flex flex-col gap-1">
        <h3 id={`domain-${kind}-heading`} className="text-sm font-semibold">{t(`${kind}.title`)}</h3>
        <p className="text-xs text-muted-foreground">{t(`${kind}.hint`)}</p>
      </div>
      {rows.map((row) => (
        <div key={row.id} className="flex min-w-0 flex-col gap-1">
          <span id={`domain-${kind}-${row.id}`} className="text-xs text-muted-foreground">{row.label}</span>
          <div className="flex min-w-0 items-center gap-1">
            <code
              aria-labelledby={`domain-${kind}-${row.id}`}
              data-testid={`domain-${kind}-${row.id}`}
              className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 font-mono text-xs"
              title={row.value}
            >
              {row.value}
            </code>
            {row.copy ? (
              <CopyButton value={row.value} variant="ghost" size="icon-sm" aria-label={t("copy", { label: `${TYPES[kind]} ${row.label}` })} />
            ) : (
              // The type is not copied: its box keeps the width of the others.
              <span aria-hidden className="size-7 shrink-0" />
            )}
          </div>
        </div>
      ))}
    </section>
  );
}

/**
 * A domain's sheet (ADR-0023, Stage 7), opened by `?domain={host}`: its status and last check, the
 * two DNS records a custom domain needs (each value to copy), how verification works, and
 * "Verify now" in the footer, which looks the TXT record up at once. Make primary and Remove are in
 * its ⋮. The organization's own subdomain needs no records: the sheet says so.
 */
export function DomainSheet({ domain, records, closeHref, signIn, graceHours, allowed }: {
  domain: DomainRowView;
  records: DomainRecords | null;
  closeHref: string;
  /** The organization's own subdomain (sign-in, and the fallback primary). */
  signIn: string | null;
  graceHours: number;
  /** Whether the organization's plan has own domains: without them a new one is not verified. */
  allowed: boolean;
}) {
  const t = useTranslations("domains.sheet");
  const td = useTranslations("domains");
  const st = useServerText();
  const router = useRouter();
  const [state, action, verifying] = useActionState<DomainActionState, FormData>(verifyDomainAction, idle);
  const [dialog, setDialog] = useState<"primary" | "remove" | null>(null);
  const custom = domain.kind === "custom";
  // A domain verified before the plan changed can still be checked, as the server allows.
  const locked = custom && domain.state === "pending" && !allowed;
  const canMakePrimary = domain.serving && !domain.isPrimary;

  // A check changes the status and the last check shown: read them again.
  useEffect(() => {
    if (state.status !== "idle") router.refresh();
  }, [state, router]);

  const menu = (canMakePrimary || custom) && (
    <TopBarMenu label={t("moreActions")}>
      {canMakePrimary && <DropdownMenuItem onSelect={() => setDialog("primary")}>{t("makePrimary")}</DropdownMenuItem>}
      {custom && (
        <DropdownMenuItem variant="destructive" onSelect={() => setDialog("remove")}>
          {t("remove")}
        </DropdownMenuItem>
      )}
    </TopBarMenu>
  );

  return (
    <ShellSheet
      icon={Globe}
      title={domain.host}
      closeHref={closeHref}
      footer={{
        dismiss: "close",
        action: custom ? (
          <SheetAction form={FORM_ID} disabled={verifying} lockedBy={locked ? LOCKED_ID : undefined}>
            {domain.state === "pending" ? t("verify") : t("check")}
          </SheetAction>
        ) : null,
        menu,
      }}
    >
      <div className="flex flex-col gap-4">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2 text-sm">
          <dt className="text-xs text-muted-foreground">{t("status")}</dt>
          <dd className="min-w-0" data-testid="domain-status">
            <DomainBadges domain={domain} />
          </dd>
          <dt className="text-xs text-muted-foreground">{t("kind")}</dt>
          <dd className="min-w-0">{custom ? t("kindCustom") : t("kindSubdomain")}</dd>
          <dt className="text-xs text-muted-foreground">{t("added")}</dt>
          <dd className="min-w-0 tabular-nums">{domain.added}</dd>
          {custom && (
            <>
              <dt className="text-xs text-muted-foreground">{t("lastCheck")}</dt>
              <dd className="min-w-0" data-testid="domain-last-check">
                {domain.checked && domain.checkResult ? (
                  <>
                    <span className="tabular-nums">{domain.checked}</span>
                    <span className="text-muted-foreground"> · {t(`result.${domain.checkResult}`)}</span>
                  </>
                ) : (
                  <span className="text-muted-foreground">{t("neverChecked")}</span>
                )}
              </dd>
            </>
          )}
        </dl>

        {locked && <LockedReason id={LOCKED_ID}>{td("notAllowed")}</LockedReason>}

        {domain.failing && (
          <Alert>
            <AlertDescription>{t("failing", { since: domain.failing.since, until: domain.failing.until, hours: graceHours })}</AlertDescription>
          </Alert>
        )}

        {!custom && <p className="text-sm text-muted-foreground">{t("subdomainIntro")}</p>}

        {custom && (
          <>
            <form id={FORM_ID} action={action} onSubmit={submitWithoutReset(action)} className="contents">
              <input type="hidden" name="host" value={domain.host} />
            </form>
            {state.status !== "idle" && state.message && (
              <Alert variant={state.status === "success" ? "success" : "destructive"}>
                <AlertDescription>{st(state.message)}</AlertDescription>
              </Alert>
            )}
            <section aria-labelledby="domain-records-heading" className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <h3 id="domain-records-heading" className="text-sm font-semibold">{t("recordsTitle")}</h3>
                <p className="text-sm text-muted-foreground">{t("recordsIntro")}</p>
              </div>
              {records && <DnsRecord kind="txt" record={records.txt} />}
              {records?.cname && <DnsRecord kind="cname" record={records.cname} />}
              <p className="text-xs text-muted-foreground">{t("relativeNames")}</p>
            </section>
            <section aria-labelledby="domain-how-heading" className="flex flex-col gap-1">
              <h3 id="domain-how-heading" className="text-sm font-semibold">{t("howTitle")}</h3>
              <p className="text-sm text-muted-foreground">{domain.expired ? t("expired") : t("how")}</p>
              <p className="text-sm text-muted-foreground">{t("keep", { hours: graceHours })}</p>
              {signIn && <p className="text-sm text-muted-foreground">{t("signIn", { host: signIn })}</p>}
            </section>
          </>
        )}
      </div>

      {canMakePrimary && (
        <MakePrimaryDialog
          host={domain.host}
          signIn={signIn}
          open={dialog === "primary"}
          onOpenChange={(open) => setDialog(open ? "primary" : null)}
          onDone={() => {
            setDialog(null);
            router.refresh();
          }}
        />
      )}
      {custom && (
        <RemoveDomainDialog
          host={domain.host}
          isPrimary={domain.isPrimary}
          fallback={signIn}
          open={dialog === "remove"}
          onOpenChange={(open) => setDialog(open ? "remove" : null)}
          onDone={() => {
            setDialog(null);
            router.replace(closeHref, { scroll: false });
          }}
        />
      )}
    </ShellSheet>
  );
}
