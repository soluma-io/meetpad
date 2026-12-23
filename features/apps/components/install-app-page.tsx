"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useActionState, useState } from "react";
import { CONFIG_FIELD_CLASS, ConfigField } from "@/components/config-fields";
import { ConfigSection } from "@/components/config-page";
import { SettingsFrame } from "@/features/settings/components/settings-frame";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { SaveFooter } from "@/components/shell/save-footer";
import { scopeLabel } from "@/features/api/components/scopes";
import { useServerText } from "@/lib/i18n/server-text-client";
import { installAppAction } from "../server/actions";
import type { AppActionState } from "../server/service";
import { ShownOnceSecret } from "./shown-once-secret";

export const APPS_HREF = "/settings/integrations?tab=apps";
/** APP_NAME_MAX of the server, which a client page cannot import. */
export const NAME_MAX = 60;
const idle: AppActionState = { status: "idle" };

/** What the app may do: each scope as a checkbox, its name and what it allows. */
export function ScopeList({
  scopes,
  checked,
  onToggle,
}: {
  scopes: readonly string[];
  checked?: ReadonlySet<string>;
  onToggle?: (scope: string, on: boolean) => void;
}) {
  const t = useTranslations("settings");
  const label = (scope: string) => scopeLabel((key) => t(`scopes.${key}`), scope);
  return (
    <ul data-pick-list className="flex flex-col divide-y divide-border rounded-lg border border-border">
      {scopes.map((scope) => {
        const id = `scope-${scope.replace(/[^a-z0-9]+/gi, "-")}`;
        return (
          <li key={scope} className="flex min-h-11 items-start gap-3 px-3 py-2.5">
            {onToggle && (
              <Checkbox
                id={id}
                checked={checked?.has(scope) ?? false}
                onCheckedChange={(on) => onToggle(scope, on === true)}
                className="mt-0.5"
              />
            )}
            <label htmlFor={onToggle ? id : undefined} className="flex min-w-0 flex-col gap-0.5">
              <span className="font-mono text-xs">{scope}</span>
              <span className="text-xs text-muted-foreground">{label(scope)}</span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Install app (Administration / Integrations / New): a name and the scopes, none ticked at
 * first; Install stays disabled until there is a name and one scope. The answer shows the
 * secret once; Done then opens the app's page.
 */
export function InstallAppPage({ scopes }: { scopes: readonly string[] }) {
  const a = useTranslations("integrations.app");
  const serverText = useServerText();
  const [state, install, installing] = useActionState<AppActionState, FormData>(installAppAction, idle);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const ready = name.trim() !== "" && picked.size > 0 && !installing;
  const made =
    state.status === "success" && state.appId && state.secret ? { id: state.appId, secret: state.secret } : null;
  const errors = state.fieldErrors ?? {};

  const footer = made ? (
    <div data-shell="save-footer" className="sticky bottom-0 -mx-4 flex min-h-12 items-center justify-end border-t border-border bg-background px-4 py-2 medium:-mx-8 medium:px-8">
      <Button size="primary" asChild>
        <Link href={`/settings/integrations/apps/${made.id}`}>{a("done")}</Link>
      </Button>
    </div>
  ) : (
    <SaveFooter form="install-app-form" label={a("install")} dirty={name.trim() !== "" || picked.size > 0} disabled={!ready} saving={installing} cancel={{ href: APPS_HREF, label: a("cancel") }} />
  );

  return (
    <SettingsFrame
      crumbs={[{ label: a("newTitle") }]}
      sectionHref="/settings/integrations?tab=apps"
      footer={footer}
    >
      {made ? (
        <ConfigSection id="secret-heading" title={a("secretTitle")} description={a("installed")}>
          <ShownOnceSecret
            id="app-secret"
            label={a("secretLabel")}
            secret={made.secret}
            hint={a("secretDescription")}
          />
        </ConfigSection>
      ) : (
        <form
          id="install-app-form"
          action={install}
          noValidate
          onSubmit={(e) => !ready && e.preventDefault()}
          className="flex min-w-0 flex-col gap-8"
        >
          <ConfigSection id="name-heading" title={a("nameTitle")} description={a("nameDescription")}>
            <ConfigField name="app-name" label={a("nameLabel")} error={serverText(errors.name)}>
              <Input
                id="app-name"
                name="name"
                value={name}
                maxLength={NAME_MAX}
                autoComplete="off"
                onChange={(e) => setName(e.target.value)}
                aria-invalid={errors.name ? true : undefined}
                aria-describedby={errors.name ? "app-name-error" : undefined}
                className={CONFIG_FIELD_CLASS}
              />
            </ConfigField>
          </ConfigSection>
          <ConfigSection id="scopes-heading" title={a("scopesTitle")} description={a("scopesDescription")}>
            {[...picked].map((scope) => (
              <input key={scope} type="hidden" name="scopes" value={scope} />
            ))}
            <ScopeList
              scopes={scopes}
              checked={picked}
              onToggle={(scope, on) =>
                setPicked((prev) => {
                  const next = new Set(prev);
                  if (on) next.add(scope);
                  else next.delete(scope);
                  return next;
                })
              }
            />
          </ConfigSection>
          {state.status === "error" && state.message && (
            <p role="alert" className="text-sm text-destructive">
              {serverText(state.message)}
            </p>
          )}
        </form>
      )}
    </SettingsFrame>
  );
}
