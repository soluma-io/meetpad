"use client";

import { useTranslations } from "next-intl";
import { ConfigForm } from "@/components/config-fields";
import { type LimitValues, limitsToValues, TeamLimitsSection, type TeamLimitsValue, valuesToLimits } from "@/features/teams/components/team-limits";
import type { ActionState } from "@/lib/actions";
import { fromActionState, type SaveOutcome } from "@/lib/autosave";
import { useServerText } from "@/lib/i18n/server-text-client";
import { useAutosave } from "@/lib/use-autosave";
import { saveLimitsAction } from "../server/actions";

/**
 * Saves the fields as the person's limits: an empty field is left out (no limit), and a value the
 * server would refuse is refused at its own field, which the server's answer does not name.
 */
export function limitsSaver(
  save: (limits: TeamLimitsValue) => Promise<ActionState>,
  text: { wholeNumber: (max: number) => string; offline: string; serverText: (text: string | undefined) => string | undefined },
) {
  return async (values: LimitValues): Promise<SaveOutcome> => {
    const parsed = valuesToLimits(values);
    if (!parsed.ok) return { ok: false, fieldErrors: { [parsed.field]: text.wholeNumber(parsed.max) } };
    try {
      const outcome = fromActionState(await save(parsed.limits));
      return outcome.ok ? outcome : { ok: false, message: text.serverText(outcome.message) };
    } catch {
      return { ok: false, message: text.offline };
    }
  };
}

/** Availability > Limits: the person's own limits (TEAM-017), a team's eight fields, each saved as it changes. */
export function PersonalLimits({ limits }: { limits: TeamLimitsValue }) {
  const t = useTranslations("availability.limits");
  const offline = useTranslations("ui.saveFooter")("offline");
  const serverText = useServerText();
  const form = useAutosave(limitsToValues(limits), limitsSaver(saveLimitsAction, { wholeNumber: (max) => t("wholeNumber", { max }), offline, serverText }));
  return (
    <ConfigForm form={form}>
      <TeamLimitsSection form={form} namespace="availability.limits" headingId="my-limits-heading" />
    </ConfigForm>
  );
}
