"use client";

import { useTranslations } from "next-intl";
import { ConfigForm, SelectSetting } from "@/components/config-fields";
import { ConfigSection } from "@/components/config-page";
import { fromActionState } from "@/lib/autosave";
import type { ImpersonationConsent, ImpersonationMode } from "@/lib/auth/impersonation-policy";
import { useAutosave } from "@/lib/use-autosave";
import { saveImpersonationConsentAction } from "../server/actions";

/** One past impersonation, with its time already written out in the member's zone and format. */
export type ImpersonationHistoryItem = { at: string; admin: string; mode: ImpersonationMode; reason: string | null };

/**
 * ADM-016, Settings > Security: whether admins may sign in as this member (Off, View only, View and
 * make changes; saved on change), and the latest times one did. Self-contained: needs only the
 * current consent and the history. `locked`: why the choice is off (an admin is signed in as the member).
 */
export function ConsentSettings({ consent, history, locked }: { consent: ImpersonationConsent; history: readonly ImpersonationHistoryItem[]; locked?: string }) {
  const t = useTranslations("impersonation.consent");
  const form = useAutosave({ consent: consent as string }, async (values) => fromActionState(await saveImpersonationConsentAction(values.consent)));
  return (
    <>
      <ConfigForm form={form}>
        <ConfigSection id="impersonation-heading" title={t("title")} description={t("description")}>
          <SelectSetting form={form} name="consent" locked={locked} label={t("label")} options={[["none", t("none")], ["read", t("read")], ["write", t("write")]]} />
        </ConfigSection>
      </ConfigForm>
      <ConfigSection id="impersonation-history-heading" title={t("historyTitle")} description={history.length ? t("historyDescription") : t("historyEmpty")}>
        {history.length > 0 && (
          <ul aria-labelledby="impersonation-history-heading" className="flex flex-col divide-y rounded-md border text-sm">
            {history.map((item, index) => (
              // A fixed snapshot, newest first; two entries can share a minute.
              <li key={`${item.at}-${index}`} className="flex flex-col gap-0.5 px-3 py-2">
                <span className="font-medium">{t("historyEntry", { admin: item.admin, mode: item.mode })}</span>
                <span className="text-muted-foreground">{item.at}</span>
                {item.reason && <span className="text-muted-foreground">{t("historyReason", { reason: item.reason })}</span>}
              </li>
            ))}
          </ul>
        )}
      </ConfigSection>
    </>
  );
}
