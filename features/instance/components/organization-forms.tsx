"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { ComboboxSetting, ConfigForm, SelectSetting, SwitchList, SwitchSetting, TextSetting } from "@/components/config-fields";
import { ConfigSection } from "@/components/config-page";
import { timeZoneOptions } from "@/components/ui/combobox";
import type { SignupMode } from "@/lib/auth/policy";
import { weekdayName } from "@/features/settings/display";
import { LOCALE_LABELS, type Locale, SUPPORTED_LOCALES } from "@/lib/i18n/config";
import type { CaptchaMode, ResolvedSettings } from "../defaults";
import { saveAccessAction, saveDefaultsAction, saveSecurityAction } from "../server/actions";
import { useAdminSettings } from "./admin-form";

/**
 * Settings > General (admins): what a new account starts with. Language first: it is also what a
 * signed-out booker's pages fall back to when their browser asks for a language MeetPad lacks.
 * Each person changes their own in Preferences.
 */
export function GeneralForm({ settings, timeZones, serverDefaultLocale }: {
  settings: ResolvedSettings;
  timeZones: string[];
  /** The language an unset choice falls back to (DEFAULT_LOCALE, else English), computed on the server. */
  serverDefaultLocale: Locale;
}) {
  const t = useTranslations("admin.platform");
  const s = useTranslations("admin.signups");
  const locale = useLocale();
  const form = useAdminSettings(
    {
      defaultLocale: settings.defaultLocale ?? "default",
      defaultTimeZone: settings.defaultTimeZone ?? "default",
      defaultWeekStart: String(settings.defaultWeekStart ?? "default"),
      defaultTimeFormat: String(settings.defaultTimeFormat ?? "default"),
    },
    saveDefaultsAction,
  );
  const withDefault = (value: string) => s("withDefault", { value });
  return (
    <ConfigForm key={locale} form={form}>
      <ConfigSection id="language-heading" title={t("defaultLanguage")} description={t("defaultLanguageHint")}>
        <SelectSetting
          form={form}
          name="defaultLocale"
          label={t("defaultLanguage")}
          options={[["default", t("serverDefault", { language: LOCALE_LABELS[serverDefaultLocale] })], ...SUPPORTED_LOCALES.map((l): [string, string] => [l, LOCALE_LABELS[l]])]}
        />
      </ConfigSection>
      <ConfigSection id="defaults-heading" title={s("defaultsTitle")} description={s("defaultsDescription")}>
        <ComboboxSetting
          form={form}
          name="defaultTimeZone"
          label={s("timeZone")}
          options={[{ value: "default", label: withDefault("UTC") }, ...timeZoneOptions(timeZones, settings.defaultTimeZone)]}
          searchPlaceholder={s("timeZoneSearch")}
          emptyText={s("timeZoneEmpty")}
        />
        <div className="grid gap-3 medium:grid-cols-2">
          <SelectSetting form={form} name="defaultWeekStart" label={s("weekStart")} options={[["default", withDefault(weekdayName(1, locale))], ["0", weekdayName(0, locale)], ["1", weekdayName(1, locale)], ["6", weekdayName(6, locale)]]} />
          <SelectSetting form={form} name="defaultTimeFormat" label={s("timeFormat")} options={[["default", withDefault(s("hour24"))], ["12", s("hour12")], ["24", s("hour24")]]} />
        </div>
      </ConfigSection>
    </ConfigForm>
  );
}

/**
 * The server's values (its environment variables), which apply to every setting the
 * organization has not chosen: each such control shows "Server default (…)".
 */
export type ServerAccessDefaults = {
  signupMode: SignupMode;
  captcha: CaptchaMode;
  oidcOnly: boolean;
  /** EMBED_ALLOWED_ORIGINS as parsed: `*` for any website, `'none'` for none. */
  embedAllowedOrigins: readonly string[];
  /** The server's identity provider (OIDC_ISSUER …), by its button label; null without one. */
  oidcProvider: string | null;
  /** The operator fixed sign-in to that provider only: the organization's choice does not count. */
  oidcLocked: boolean;
};

export type AccessFormProps = {
  settings: ResolvedSettings;
  server: ServerAccessDefaults;
  providers: ("google" | "microsoft")[];
  /** Accounts made since the first of this month. */
  signupsThisMonth: number;
  /** Active accounts that have not set up two-factor. */
  withoutTwoFactor: number;
  /** OIDC-only in effect: the identity provider owns the second factor and the switch has no effect. */
  oidcOnly: boolean;
};

const envChoice = (value: boolean | null) => (value === null ? "env" : value ? "on" : "off");

/** What the Access form holds and saves. */
export function accessValues(settings: ResolvedSettings, server: ServerAccessDefaults) {
  return {
    signupMode: settings.signupMode ?? "env",
    // Only with the server's identity provider: without it the choice can't be made (or kept).
    // Nor while the operator has fixed it: the control is drawn off and nothing is sent.
    ...(server.oidcProvider !== null && !server.oidcLocked && { oidcOnly: envChoice(settings.oidcOnly) }),
    oauthGoogleHidden: settings.oauthGoogleHidden,
    oauthMicrosoftHidden: settings.oauthMicrosoftHidden,
    captcha: settings.captcha ?? "env",
    embedAllowedOrigins: settings.embedAllowedOrigins ?? "",
  };
}

/**
 * Settings > Access (admins): who may make an account, how people sign in (the buttons, the
 * identity provider only), the check on booking pages, which websites may embed them, and whether
 * everyone must set up two-factor sign-in. Saved on change. A setting the organization has not
 * chosen follows the server's variable, shown as "Server default (…)".
 */
export function AccessForm({ settings, server, providers, signupsThisMonth, withoutTwoFactor, oidcOnly }: AccessFormProps) {
  const s = useTranslations("admin.signups");
  const ta = useTranslations("admin.access");
  const tf = useTranslations("twoFactor.admin");
  const locale = useLocale();
  const envSignupMode = server.signupMode;
  const provider = server.oidcProvider;
  const form = useAdminSettings(accessValues(settings, server), saveAccessAction);
  const security = useAdminSettings({ requireTwoFactor: settings.requireTwoFactor }, saveSecurityAction);
  const modeLabels: Record<SignupMode, string> = { open: s("modes.open"), invite_only: s("modes.inviteOnly"), disabled: s("modes.disabled") };
  const modeInline: Record<SignupMode, string> = { open: s("modesInline.open"), invite_only: s("modesInline.inviteOnly"), disabled: s("modesInline.disabled") };
  // The hint says what the picked choice does (the server default's when that is picked).
  const modeHints: Record<SignupMode, string> = { open: s("hints.open"), invite_only: s("hints.inviteOnly"), disabled: s("hints.disabled") };
  const picked = form.values.signupMode === "env" ? envSignupMode : (form.values.signupMode as SignupMode);
  const onOff = (on: boolean) => (on ? ta("on") : ta("off"));
  const oidcPicked = form.values.oidcOnly === undefined || form.values.oidcOnly === "env" ? server.oidcOnly : form.values.oidcOnly === "on";
  const captchaLabels: Record<CaptchaMode, string> = { off: ta("captcha.modes.off"), altcha: ta("captcha.modes.altcha") };
  const captchaPicked = form.values.captcha === "env" ? server.captcha : (form.values.captcha as CaptchaMode);
  const serverOrigins = server.embedAllowedOrigins.includes("*")
    ? ta("embed.anyWebsite")
    : server.embedAllowedOrigins.includes("'none'")
      ? ta("embed.noWebsite")
      : server.embedAllowedOrigins.join(" ");
  return (
    <>
      <ConfigForm key={locale} form={form}>
        <ConfigSection id="signup-heading" title={s("title")} description={s("description", { count: signupsThisMonth, mode: modeInline[envSignupMode] })}>
          <SelectSetting form={form} name="signupMode" label={s("label")} options={{ env: s("serverDefaultMode", { mode: modeLabels[envSignupMode] }), ...modeLabels }} hint={modeHints[picked]} />
        </ConfigSection>
        {(providers.length > 0 || provider !== null) && (
          <ConfigSection id="oauth-heading" title={s("oauthTitle")} description={s("oauthDescription")}>
            {provider !== null && (
              <SelectSetting
                form={form}
                name="oidcOnly"
                label={ta("oidcOnly.label", { provider })}
                options={[
                  ["env", s("serverDefaultMode", { mode: onOff(server.oidcOnly) })],
                  ["on", ta("on")],
                  ["off", ta("off")],
                ]}
                hint={oidcPicked ? ta("oidcOnly.hints.on", { provider }) : ta("oidcOnly.hints.off")}
                {...(server.oidcLocked && { shown: "on", locked: ta("oidcOnly.locked", { provider }) })}
              />
            )}
            {providers.length > 0 && (
              <SwitchList>
                {providers.includes("google") && <SwitchSetting form={form} name="oauthGoogleHidden" title={s("hideGoogle")} />}
                {providers.includes("microsoft") && <SwitchSetting form={form} name="oauthMicrosoftHidden" title={s("hideMicrosoft")} />}
              </SwitchList>
            )}
          </ConfigSection>
        )}
        <ConfigSection id="captcha-heading" title={ta("captcha.title")} description={ta("captcha.description")}>
          <SelectSetting
            form={form}
            name="captcha"
            label={ta("captcha.label")}
            options={{ env: s("serverDefaultMode", { mode: captchaLabels[server.captcha] }), ...captchaLabels }}
            hint={ta(`captcha.hints.${captchaPicked}`)}
          />
        </ConfigSection>
        <ConfigSection id="embed-heading" title={ta("embed.title")} description={ta("embed.description")}>
          <TextSetting
            form={form}
            name="embedAllowedOrigins"
            label={ta("embed.label")}
            placeholder={ta("embed.placeholder")}
            maxLength={2000}
            spellCheck={false}
            autoComplete="off"
            hint={ta("embed.hint", { value: serverOrigins })}
          />
        </ConfigSection>
      </ConfigForm>
      <ConfigForm form={security}>
        <ConfigSection id="two-factor-heading" title={tf("sectionTitle")} description={tf("sectionDescription", { count: withoutTwoFactor })}>
          <SwitchList>
            <SwitchSetting form={security} name="requireTwoFactor" title={tf("require")} description={oidcOnly ? tf("requireHintOidc") : tf("requireHint")} />
          </SwitchList>
        </ConfigSection>
      </ConfigForm>
      <p className="text-sm text-muted-foreground">
        {s.rich("brandingNote", {
          link: (chunks) => <Link href="/settings/branding?tab=pages" className="underline hover:text-foreground">{chunks}</Link>,
        })}
      </p>
    </>
  );
}
