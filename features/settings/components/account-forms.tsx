"use client";

import { ExternalLink, LogOut } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { ComboboxSetting, ConfigField, ConfigForm, CONFIG_FIELD_CLASS, DangerZone, SelectSetting, SwitchList, SwitchSetting, TextSetting } from "@/components/config-fields";
import { ConfigSection } from "@/components/config-page";
import { LockedReason } from "@/components/locked-reason";
import { ProfilePicture } from "@/components/shell/profile-picture";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { timeZoneOptions } from "@/components/ui/combobox";
import { CopyButton } from "@/features/dashboard/components/copy-button";
import { authClient } from "@/lib/auth/client";
import { fromActionState, type SaveOutcome } from "@/lib/autosave";
import { isLocale, LOCALE_LABELS } from "@/lib/i18n/config";
import { useServerText } from "@/lib/i18n/server-text-client";
import { useAutosave } from "@/lib/use-autosave";
import { weekdayName } from "../display";
import type { Profile } from "../server/service";
import { saveSettingsAction } from "../server/actions";
import { ThemeTiles, ZoneClock } from "./preference-controls";

const WEEK_START_DAYS = [0, 1, 6] as const;

/** The one reason over a form an admin may only look at; every field points to it. */
const VIEW_ONLY_ID = "view-only-locked";
const viewOnlyReason = (reason?: string) => reason && <LockedReason id={VIEW_ONLY_ID}>{reason}</LockedReason>;

type ProfileValues = { name: string; username: string; allowDynamicGroup: boolean };
type PreferenceValues = { locale: string; timeZone: string; weekStart: string; timeFormat: string; theme: string };

/**
 * One account field saved as it changes. Only the changed field is sent, so a username that is
 * refused (taken, reserved) stays in its field with the reason under it and holds back nothing else.
 */
function useAccountSettings<V extends Record<string, string | boolean>>(saved: V) {
  const serverText = useServerText();
  const router = useRouter();
  return useAutosave<V>(saved, async (values, field): Promise<SaveOutcome> => {
    const state = await saveSettingsAction({ [field]: values[field] });
    // The whole shell follows a new language (and a new name shows in the sidebar), so it is asked again.
    if (state.status === "success" && (field === "locale" || field === "name")) router.refresh();
    const outcome = fromActionState(state);
    if (outcome.ok) return outcome;
    const fieldErrors = outcome.fieldErrors && Object.fromEntries(Object.entries(outcome.fieldErrors).map(([key, text]) => [key, serverText(text)]));
    return { ok: false, message: serverText(outcome.message), fieldErrors };
  });
}

/**
 * Settings > Profile: who you are to the people who book you (picture, name, booking page address,
 * group bookings), the address you sign in with, signing out, and deleting the account.
 */
export function ProfileForm({ profile, image, appUrl, deleteAccount, viewOnly }: {
  profile: Profile;
  image: string | null;
  /** The instance's public origin, e.g. "https://cal.example.com". */
  appUrl: string;
  /** The account's deletion (its own confirm and form). */
  deleteAccount: ReactNode;
  /** Why every field is off: an admin signed in as the member, who allowed looking only. */
  viewOnly?: string;
}) {
  const lockedBy = viewOnly && VIEW_ONLY_ID;
  const t = useTranslations("settings.profile");
  const router = useRouter();
  const origin = appUrl.replace(/\/$/, "");
  const host = origin.replace(/^https?:\/\//, "");
  const form = useAccountSettings<ProfileValues>({ name: profile.name, username: profile.username ?? "", allowDynamicGroup: profile.allowDynamicGroup });
  const savedUsername = profile.username;
  const pageUrl = savedUsername ? `${origin}/${savedUsername}` : null;
  return (
    <>
      <div data-type-exception className="flex items-center gap-3">
        <ProfilePicture name={form.values.name || profile.name} image={image} className="size-12 text-base" />
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-[15px] font-semibold">{form.values.name || profile.name}</span>
          <span title={profile.email} className="truncate text-sm text-muted-foreground">{profile.email}</span>
        </div>
      </div>
      <ConfigForm form={form}>
        {viewOnlyReason(viewOnly)}
        <ConfigSection id="name-heading" title={t("nameTitle")} description={t("nameDescription")}>
          <TextSetting form={form} lockedBy={lockedBy} name="name" label={t("nameLabel")} maxLength={100} required autoComplete="name" />
        </ConfigSection>
        <ConfigSection id="username-heading" title={t("addressTitle")} description={t("addressDescription")}>
          <TextSetting form={form} lockedBy={lockedBy} name="username" label={t("usernameLabel")} prefix={`${host}/`} maxLength={32} required autoComplete="off" spellCheck={false} />
          {pageUrl && (
            <div className="flex flex-wrap gap-2">
              <CopyButton value={pageUrl} variant="outline" iconClassName="size-3.5" copiedMessage={t("linkCopied")}>
                {t("copyLink")}
              </CopyButton>
              <Button asChild variant="outline">
                <a href={`/${savedUsername}`} target="_blank" rel="noopener">
                  <ExternalLink aria-hidden />
                  {t("openPage")}
                </a>
              </Button>
            </div>
          )}
        </ConfigSection>
        <ConfigSection id="group-heading" title={t("groupTitle")} description={t("groupDescription")}>
          <SwitchList>
            <SwitchSetting
              form={form}
              name="allowDynamicGroup"
              lockedBy={lockedBy}
              title={t("groupSwitch")}
              description={t("groupHint", { host, username: form.values.username || t("usernameExample") })}
            />
          </SwitchList>
        </ConfigSection>
        <ConfigSection id="email-heading" title={t("emailTitle")} description={t("emailDescription")}>
          <ConfigField name="email" label={t("emailLabel")} locked={t("emailLocked")}>
            <Input id="email" value={profile.email} disabled readOnly data-locked="" aria-describedby="email-locked" className={CONFIG_FIELD_CLASS} />
          </ConfigField>
        </ConfigSection>
      </ConfigForm>
      <ConfigSection id="sign-out-heading" title={t("signOutTitle")} description={t("signOutDescription")}>
        <div>
          <Button
            type="button"
            variant="outline"
            onClick={async () => {
              await authClient.signOut();
              router.push("/login");
              router.refresh();
            }}
          >
            <LogOut aria-hidden />
            {t("signOut")}
          </Button>
        </div>
      </ConfigSection>
      <DangerZone description={t("dangerDescription")}>{deleteAccount}</DangerZone>
    </>
  );
}

/** Settings > Preferences: how the app reads to you. Language first; each saves as it changes. */
export function PreferencesForm({ profile, timeZones, viewOnly }: {
  profile: Profile;
  timeZones: string[];
  /** Why every field is off, as on Profile. */
  viewOnly?: string;
}) {
  const lockedBy = viewOnly && VIEW_ONLY_ID;
  const t = useTranslations("settings.profile");
  const locale = useLocale();
  // An account that still stores a language the app no longer offers shows the one in use.
  const savedLocale = isLocale(profile.locale) ? profile.locale : locale;
  const form = useAccountSettings<PreferenceValues>({
    locale: savedLocale,
    timeZone: profile.timeZone,
    weekStart: String(profile.weekStart),
    timeFormat: String(profile.timeFormat),
    theme: profile.theme,
  });
  const weekStarts = WEEK_START_DAYS.map((day) => [String(day), weekdayName(day, locale)] as const);
  const timeFormats = [["12", t("format12")], ["24", t("format24")]] as const;
  return (
    // Keyed by the language: Radix keeps the option texts it first saw in a hidden native select.
    <ConfigForm key={locale} form={form}>
      {viewOnlyReason(viewOnly)}
      <ConfigSection id="locale-heading" title={t("languageTitle")} description={t("languageDescription")}>
        <SelectSetting form={form} lockedBy={lockedBy} name="locale" label={t("languageLabel")} options={LOCALE_LABELS} />
      </ConfigSection>
      <ConfigSection id="zone-heading" title={t("zoneTitle")} description={t("zoneDescription")}>
        <ComboboxSetting
          form={form}
          name="timeZone"
          lockedBy={lockedBy}
          label={t("zoneLabel")}
          options={timeZoneOptions(timeZones, form.values.timeZone)}
          searchPlaceholder={t("zoneSearch")}
          emptyText={t("zoneEmpty")}
          className="pr-2 [&>span:first-child]:pr-28"
        >
          <ZoneClock
            timeZone={form.values.timeZone}
            hour12={form.values.timeFormat === "12"}
            // Before the field's chevron, which every list field ends with.
            className="pointer-events-none absolute top-1/2 right-9 -translate-y-1/2 text-xs text-muted-foreground"
          />
        </ComboboxSetting>
      </ConfigSection>
      <div className="grid gap-8 medium:grid-cols-2">
        <ConfigSection id="week-heading" title={t("weekTitle")} description={t("weekDescription")}>
          <SelectSetting form={form} lockedBy={lockedBy} name="weekStart" label={t("weekLabel")} options={weekStarts} />
        </ConfigSection>
        <ConfigSection id="clock-heading" title={t("clockTitle")} description={t("clockDescription")}>
          <SelectSetting form={form} lockedBy={lockedBy} name="timeFormat" label={t("clockLabel")} options={timeFormats} />
        </ConfigSection>
      </div>
      <ConfigSection id="theme-heading" title={t("themeTitle")} description={t("themeDescription")}>
        <ThemeTiles value={form.values.theme} onValueChange={(v) => form.set("theme", v)} labelledBy="theme-heading" invalid={Boolean(form.errors.theme)} lockedBy={lockedBy} />
        {form.errors.theme && <FieldError className="text-xs">{form.errors.theme}</FieldError>}
      </ConfigSection>
    </ConfigForm>
  );
}
