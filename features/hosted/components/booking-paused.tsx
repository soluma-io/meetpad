import { getTranslations } from "next-intl/server";
import { Notice } from "@/components/notice";
import { brandStyle } from "@/features/instance/theme/brand-style";
import type { EmbedOptions } from "@/lib/embed/protocol";
import { getEnv } from "@/lib/env";
import { EmbedReady } from "./embed-ready";

/**
 * What a public page shows in place of its booking form while the organization is paused
 * (ADR-0024): one card that says whom to turn to, and never why. The operator's own text is shown as
 * written, as plain text.
 */
export async function BookingPaused({ embed = null }: { embed?: EmbedOptions | null }) {
  const t = await getTranslations("booking");
  const theme = embed?.theme === "dark" ? "dark" : embed?.theme === "light" ? "light" : undefined;
  return (
    <Notice
      frame={embed ? "embed" : "public"}
      heading={t("paused.heading")}
      lines={[getEnv().selfServe?.pausedText ?? t("server.paused")]}
      className={theme}
      style={brandStyle(embed?.brand)}
      before={embed ? <EmbedReady /> : undefined}
    />
  );
}
