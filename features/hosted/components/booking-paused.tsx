import { getTranslations } from "next-intl/server";
import { Notice } from "@/components/notice";
import type { EmbedOptions } from "@/lib/embed/protocol";
import { getEnv } from "@/lib/env";

/**
 * What a public page shows in place of its booking form while the organization is paused
 * (ADR-0024): one card that says whom to turn to, and never why. The operator's own text is shown as
 * written, as plain text.
 */
export async function BookingPaused({ embed = null }: { embed?: EmbedOptions | null }) {
  const t = await getTranslations("booking");
  return (
    <Notice heading={t("paused.heading")} lines={[getEnv().selfServe?.pausedText ?? t("server.paused")]} embed={embed} />
  );
}
