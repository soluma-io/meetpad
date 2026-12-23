"use client";

import { Trash2, Webhook } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { ColorSetting, ConfigForm, DANGER_BUTTON_CLASS, DangerZone, SwitchList, SwitchSetting, TextSetting } from "@/components/config-fields";
import { ConfigSection } from "@/components/config-page";
import { useFooterForm } from "@/components/shell/save-footer";
import { Button } from "@/components/ui/button";
import { type ActionState, idle } from "@/lib/actions";
import { fromActionState, type SaveOutcome } from "@/lib/autosave";
import { useServerText } from "@/lib/i18n/server-text-client";
import type { Autosave } from "@/lib/use-autosave";
import type { SaveFormOutcome } from "@/lib/save-form";
import { useSaveForm } from "@/lib/use-save-form";
import { PayloadForm } from "./payload-form";
import { type LimitValues, limitsToValues, TeamLimitsSection, type TeamLimitsValue, valuesToLimits } from "./team-limits";
import { settingsSections, TEAM_SETTINGS_FORM_ID, type TeamViewer, teamWebhooksHref } from "./team-tabs";

export type TeamIdentity = { name: string; slug: string; logoUrl: string; brandColor: string; isPrivate: boolean };
type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;
type SettingsValues = TeamIdentity & LimitValues;


const HTTPS = /^https:\/\/\S+$/i;
const IDENTITY_KEYS = ["name", "slug", "logoUrl", "brandColor", "isPrivate"] as const;

/** What the team is: name and URL, logo and colour, private. An admin's. */
function TeamIdentitySections({ form, appUrl }: { form: Autosave<SettingsValues>; appUrl: string }) {
  const t = useTranslations("teams.settings");
  const logo = form.values.logoUrl.trim();
  return (
    <>
      <ConfigSection id="team-name-heading" title={t("nameUrlTitle")} description={t("nameUrlDescription")}>
        <TextSetting form={form} name="name" label={t("teamName")} maxLength={100} required />
        <TextSetting form={form} name="slug" label={t("teamUrl")} prefix={`${appUrl.replace(/^https?:\/\//, "")}/team/`} maxLength={64} required spellCheck={false} />
      </ConfigSection>
      <ConfigSection id="team-logo-heading" title={t("logoColourTitle")} description={t("logoColourDescription")}>
        <div className="flex items-start gap-4">
          <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted/40">
            {HTTPS.test(logo) ? (
              // eslint-disable-next-line @next/next/no-img-element -- an address the team gave, shown as it is
              <img src={logo} alt={t("currentLogo")} referrerPolicy="no-referrer" className="max-h-14 max-w-14 object-contain" />
            ) : (
              <span className="text-xs text-muted-foreground">{t("none")}</span>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <TextSetting form={form} name="logoUrl" label={t("logoUrl")} hint={t("logoHint")} maxLength={2000} spellCheck={false} />
          </div>
        </div>
        {/* eslint-disable-next-line no-restricted-syntax -- an example colour, not text: the same in every language */}
        <ColorSetting form={form} name="brandColor" label={t("brandColor")} placeholder="#2563eb" blank={t("colorBlank")} />
      </ConfigSection>
      <ConfigSection id="team-private-heading" title={t("privateTitle")}>
        <SwitchList>
          <SwitchSetting form={form} name="isPrivate" title={t("privateSwitch")} description={t("privateDescription")} />
        </SwitchList>
      </ConfigSection>
    </>
  );
}

/**
 * The team's Settings tab (rule 13), one column, saved like every item's page: Cancel and Save in the
 * page's footer. An admin sees what the team is (name and URL, logo and colour, private), its limits, its
 * member attributes, a link to the team's webhooks under Administration > Integrations, then the Danger
 * zone with Delete. A manager sees the limits and the member attributes only.
 */
export function TeamSettings({ viewer, teamId, identity, limits, update, saveLimits, remove, appUrl, memberAttributes }: {
  viewer: TeamViewer;
  teamId: string;
  identity: TeamIdentity;
  limits: TeamLimitsValue;
  /** Saves the identity: an admin's (absent for a manager). */
  update?: Action;
  saveLimits: Action;
  /** Deletes the team: an admin's (absent for a manager). */
  remove?: (prev: ActionState) => Promise<ActionState>;
  appUrl: string;
  /** The Member attributes section. It is changed in its own sheets and pages, so it stands outside the form. */
  memberAttributes: ReactNode;
}) {
  const t = useTranslations("teams.settings");
  const tl = useTranslations("teams.limits");
  const serverText = useServerText();
  const sections = settingsSections(viewer);
  const has = (section: (typeof sections)[number]) => sections.includes(section);
  const send = async (action: Action, payload: unknown): Promise<SaveOutcome> => {
    const data = new FormData();
    data.set("payload", JSON.stringify(payload));
    const outcome = fromActionState(await action(idle, data));
    if (outcome.ok) return outcome;
    const fieldErrors = outcome.fieldErrors && Object.fromEntries(Object.entries(outcome.fieldErrors).map(([key, text]) => [key, serverText(text)]));
    return { ok: false, message: serverText(outcome.message), fieldErrors };
  };
  // Save sends what changed: the identity (the update takes all of it) and the limits, each to its own action.
  const form = useSaveForm<SettingsValues>({ ...identity, ...limitsToValues(limits) }, async (values, changed): Promise<SaveFormOutcome> => {
    const limitsChanged = changed.some((key) => key.includes("."));
    const identityChanged = changed.some((key) => (IDENTITY_KEYS as readonly string[]).includes(key));
    const parsed = valuesToLimits(values);
    if (limitsChanged && !parsed.ok) return { ok: false, fieldErrors: { [parsed.field]: tl("wholeNumber", { max: parsed.max }) } };
    if (identityChanged && update) {
      const outcome = await send(update, Object.fromEntries(IDENTITY_KEYS.map((key) => [key, values[key]])));
      if (!outcome.ok) return outcome;
    }
    if (limitsChanged && parsed.ok) {
      const outcome = await send(saveLimits, parsed.limits);
      // The identity went through: it is saved even when the limits are refused.
      if (!outcome.ok && identityChanged && update) return { ...outcome, stored: [...IDENTITY_KEYS] };
      return outcome;
    }
    return { ok: true };
  });
  useFooterForm(form);
  return (
    <>
      <ConfigForm form={form} id={TEAM_SETTINGS_FORM_ID}>
        {has("name-url") && update && <TeamIdentitySections form={form} appUrl={appUrl} />}
        {has("limits") && <TeamLimitsSection form={form} />}
      </ConfigForm>
      {has("member-attributes") && memberAttributes}
      {has("webhooks") && (
        <ConfigSection id="team-webhooks-heading" title={t("webhooksTitle")} description={t("webhooksDescription")}>
          <Button asChild variant="outline" className="h-8 self-start">
            <Link href={teamWebhooksHref(teamId)}>
              <Webhook aria-hidden />
              {t("webhooksLink")}
            </Link>
          </Button>
        </ConfigSection>
      )}
      {has("danger") && remove && (
        <DangerZone description={t("dangerDescription")}>
          <PayloadForm
            action={remove}
            payload={{}}
            submitLabel={t("delete")}
            variant="outline"
            buttonClassName={DANGER_BUTTON_CLASS}
            icon={<Trash2 aria-hidden />}
            confirm={{
              title: t("deleteTitle", { name: identity.name }),
              description: t("deleteBody"),
              action: t("delete"),
            }}
          />
        </DangerZone>
      )}
    </>
  );
}
