import { getTranslations } from "next-intl/server";
import { brandStyle } from "@/features/instance/theme/brand-style";
import { cn } from "@/lib/cn";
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
    <main
      className={cn("flex flex-1 flex-col items-center", embed ? "bg-background p-4 text-foreground" : "bg-muted medium:px-4 medium:py-12", theme)}
      style={brandStyle(embed?.brand)}
    >
      {embed && <EmbedReady />}
      <div
        data-public-card={embed ? undefined : true}
        className={cn(
          "flex w-full max-w-[560px] flex-col gap-2 bg-card p-6",
          embed ? "rounded-none" : "rounded-xl border border-border max-medium:flex-1 max-medium:rounded-none max-medium:border-x-0",
        )}
      >
        <h1 data-type-exception className="text-xl font-semibold">
          {t("paused.heading")}
        </h1>
        <p className="whitespace-pre-line text-muted-foreground">{getEnv().selfServe?.pausedText ?? t("server.paused")}</p>
      </div>
    </main>
  );
}
