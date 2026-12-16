"use client";

import { KeyRound } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, useTransition } from "react";
import { CONFIG_FIELD_CLASS, ConfigField } from "@/components/config-fields";
import { TopBarMenu } from "@/components/overflow-menu";
import { ShellSheet } from "@/components/shell/shell-sheet";
import { SheetAction } from "@/components/shell/sheet-shortcut";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { CopyButton } from "@/features/dashboard/components/copy-button";
import { idle } from "@/lib/actions";
import { useServerText } from "@/lib/i18n/server-text-client";
import { submitWithoutReset } from "@/lib/submit-without-reset";
import type { IdpSource } from "../schemas";
import { removeSsoProviderAction, saveSsoProviderAction, type SsoActionState } from "../server/actions";
import type { SsoSectionData } from "../server/load";

const FORM_ID = "sso-provider-form";
/** Examples of the format, the same in every language. */
const EXAMPLES = { domain: "example.com", metadata: '<md:EntityDescriptor entityID="…">', url: "https://", certificate: "-----BEGIN CERTIFICATE-----" };
type Sheet = NonNullable<SsoSectionData["sheet"]>;

/** MeetPad's side, to enter at the identity provider: each value with a copy button. */
function ServiceProviderValues({ sp, saved }: { sp: { entityId: string; acsUrl: string; metadataUrl: string }; saved: boolean }) {
  const t = useTranslations("sso.sheet.sp");
  const rows = [
    { id: "entity-id", label: t("entityId"), value: sp.entityId },
    { id: "acs-url", label: t("acsUrl"), value: sp.acsUrl },
    { id: "metadata-url", label: t("metadataUrl"), value: sp.metadataUrl },
  ];
  return (
    <section aria-labelledby="sso-sp-heading" className="flex flex-col gap-3 rounded-md border border-border p-3">
      <div className="flex flex-col gap-1">
        <h3 id="sso-sp-heading" className="text-sm font-semibold">{t("title")}</h3>
        <p className="text-xs text-muted-foreground">{saved ? t("description") : t("descriptionNew")}</p>
      </div>
      {rows.map((row) => (
        <div key={row.id} className="flex min-w-0 flex-col gap-1">
          <span id={`sso-sp-${row.id}`} className="text-xs text-muted-foreground">{row.label}</span>
          <div className="flex min-w-0 items-center gap-1">
            <code aria-labelledby={`sso-sp-${row.id}`} data-testid={`sso-sp-${row.id}`} className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 font-mono text-xs" title={row.value}>
              {row.value}
            </code>
            <CopyButton value={row.value} variant="ghost" size="icon-sm" aria-label={t("copy", { label: row.label })} />
          </div>
        </div>
      ))}
    </section>
  );
}

/**
 * A SAML identity provider in the sheet (AUTH-007): name, email domains, and the identity provider
 * as metadata XML or as entity ID, sign-in URL and certificate; MeetPad's values to copy across;
 * Save in the footer, Remove in its ⋮ behind a confirmation. Saving and removing return to the list.
 */
export function SsoProviderSheet({ sheet, closeHref }: { sheet: Sheet; closeHref: string }) {
  const t = useTranslations("sso.sheet");
  const st = useServerText();
  const format = useFormatter();
  const router = useRouter();
  const provider = sheet.kind === "provider" ? sheet.provider : null;
  const providerId = provider?.providerId ?? (sheet.kind === "new" ? sheet.providerId : "");
  const sp = provider?.sp ?? (sheet.kind === "new" ? sheet.sp : { entityId: "", acsUrl: "", metadataUrl: "" });
  const [state, action] = useActionState<SsoActionState, FormData>(saveSsoProviderAction, idle);
  const [values, setValues] = useState({
    name: provider?.name ?? "",
    domains: provider?.domains.join(", ") ?? "",
    source: (provider?.source ?? "metadata") as IdpSource,
    metadataXml: provider?.metadataXml ?? "",
    entityId: provider?.source === "manual" ? provider.idp.entityId : "",
    ssoUrl: provider?.source === "manual" ? provider.idp.ssoUrl : "",
    certificate: provider?.certificate ?? "",
    idpInitiated: provider?.idpInitiated ?? false,
  });
  const [confirming, setConfirming] = useState(false);
  const [removeError, setRemoveError] = useState<string>();
  const [removing, startRemove] = useTransition();
  const close = () => router.replace(closeHref, { scroll: false });

  useEffect(() => {
    if (state.status === "success") router.replace(closeHref, { scroll: false });
  }, [state, closeHref, router]);

  const errors = state.fieldErrors ?? {};
  const error = (key: string) => (errors[key] ? st(errors[key]) : undefined);
  const invalid = (key: string) => ({
    "aria-invalid": errors[key] ? true : undefined,
    "aria-describedby": errors[key] ? `sso-${key}-error` : undefined,
  });
  const set = (key: Exclude<keyof typeof values, "idpInitiated">) => (e: { target: { value: string } }) => setValues((v) => ({ ...v, [key]: e.target.value }));
  const payload = { ...values, providerId, isNew: provider === null };

  const remove = () =>
    startRemove(async () => {
      const form = new FormData();
      form.set("providerId", providerId);
      const result = await removeSsoProviderAction(idle, form);
      if (result.status === "success") close();
      else setRemoveError(result.message);
    });

  return (
    <ShellSheet
      icon={KeyRound}
      title={provider?.name ?? t("newTitle")}
      closeHref={closeHref}
      footer={{
        menu: provider && (
          <TopBarMenu label={t("moreActions")}>
            <DropdownMenuItem variant="destructive" disabled={removing} onSelect={() => setConfirming(true)}>
              {t("remove")}
            </DropdownMenuItem>
          </TopBarMenu>
        ),
        action: <SheetAction form={FORM_ID}>{t("save")}</SheetAction>,
      }}
    >
      <form id={FORM_ID} action={action} onSubmit={submitWithoutReset(action)} className="flex flex-col gap-4">
        <input type="hidden" name="payload" value={JSON.stringify(payload)} />
        <ConfigField name="sso-name" label={t("name")} error={error("name")}>
          <Input id="sso-name" value={values.name} required maxLength={100} autoFocus={!provider} className={CONFIG_FIELD_CLASS} onChange={set("name")} {...invalid("name")} />
        </ConfigField>
        <ConfigField name="sso-domains" label={t("domains")} hint={t("domainsHint")} error={error("domains")}>
          <Input
            id="sso-domains"
            value={values.domains}
            required
            placeholder={EXAMPLES.domain}
            autoComplete="off"
            spellCheck={false}
            className={CONFIG_FIELD_CLASS}
            onChange={set("domains")}
            {...invalid("domains")}
            aria-describedby={errors.domains ? "sso-domains-error" : "sso-domains-hint"}
          />
        </ConfigField>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-xs text-muted-foreground">{t("source")}</legend>
          <RadioGroup value={values.source} onValueChange={(source) => setValues((v) => ({ ...v, source: source as IdpSource }))} className="gap-2">
            {(["metadata", "manual"] as const).map((source) => (
              <label key={source} htmlFor={`sso-source-${source}`} className="flex items-center gap-2 text-sm">
                <RadioGroupItem id={`sso-source-${source}`} value={source} />
                {t(`sources.${source}`)}
              </label>
            ))}
          </RadioGroup>
        </fieldset>

        {values.source === "metadata" ? (
          <ConfigField name="sso-metadataXml" label={t("metadataXml")} hint={t("metadataXmlHint")} error={error("metadataXml")}>
            <Textarea
              id="sso-metadataXml"
              value={values.metadataXml}
              rows={8}
              spellCheck={false}
              className="font-mono text-xs"
              placeholder={EXAMPLES.metadata}
              onChange={set("metadataXml")}
              {...invalid("metadataXml")}
            />
          </ConfigField>
        ) : (
          <>
            <ConfigField name="sso-entityId" label={t("entityId")} error={error("entityId")}>
              <Input id="sso-entityId" value={values.entityId} spellCheck={false} className={`${CONFIG_FIELD_CLASS} font-mono text-xs`} onChange={set("entityId")} {...invalid("entityId")} />
            </ConfigField>
            <ConfigField name="sso-ssoUrl" label={t("ssoUrl")} hint={t("ssoUrlHint")} error={error("ssoUrl")}>
              <Input
                id="sso-ssoUrl"
                type="url"
                value={values.ssoUrl}
                placeholder={EXAMPLES.url}
                className={`${CONFIG_FIELD_CLASS} font-mono text-xs`}
                onChange={set("ssoUrl")}
                {...invalid("ssoUrl")}
                aria-describedby={errors.ssoUrl ? "sso-ssoUrl-error" : "sso-ssoUrl-hint"}
              />
            </ConfigField>
            <ConfigField name="sso-certificate" label={t("certificate")} hint={t("certificateHint")} error={error("certificate")}>
              <Textarea
                id="sso-certificate"
                value={values.certificate}
                rows={6}
                spellCheck={false}
                className="font-mono text-xs"
                placeholder={EXAMPLES.certificate}
                onChange={set("certificate")}
                {...invalid("certificate")}
                aria-describedby={errors.certificate ? "sso-certificate-error" : "sso-certificate-hint"}
              />
            </ConfigField>
          </>
        )}

        {provider && provider.idp.certificates.length > 0 && (
          <ul className="flex flex-col gap-1 text-xs text-muted-foreground" aria-label={t("certificates")}>
            {provider.idp.certificates.map((cert) => (
              <li key={cert.fingerprint} title={cert.fingerprint}>
                {t("certificateValidUntil", { date: format.dateTime(new Date(cert.notAfter), { dateStyle: "medium" }) })}
              </li>
            ))}
          </ul>
        )}

        <div className="flex min-h-14 items-center gap-3 rounded-lg border border-border px-3 py-2">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <label htmlFor="sso-idpInitiated" className="text-sm font-medium">{t("idpInitiated")}</label>
            <span id="sso-idpInitiated-hint" className="text-xs text-muted-foreground">{t("idpInitiatedHint")}</span>
          </div>
          <Switch
            id="sso-idpInitiated"
            checked={values.idpInitiated}
            onCheckedChange={(idpInitiated) => setValues((v) => ({ ...v, idpInitiated }))}
            aria-describedby="sso-idpInitiated-hint"
          />
        </div>

        <ServiceProviderValues sp={sp} saved={provider !== null} />

        {state.status === "error" && state.message && !Object.keys(errors).length && (
          <Alert variant="destructive">
            <AlertDescription>{st(state.message)}</AlertDescription>
          </Alert>
        )}
        {removeError && (
          <Alert variant="destructive">
            <AlertDescription>{st(removeError)}</AlertDescription>
          </Alert>
        )}
      </form>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("removeTitle", { name: provider?.name ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t("removeBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-8 rounded-md">{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" className="h-8 rounded-md" onClick={remove}>
              {t("removeConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ShellSheet>
  );
}
