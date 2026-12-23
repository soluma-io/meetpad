"use client";

import { useLocale, useTranslations } from "next-intl";
import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { zoneClock } from "../display";

const MINUTE_MS = 60_000;

/**
 * "GMT+3 · 21:30 now" for the chosen zone, in the page's language. Rendered only after mount (the server and the
 * browser would disagree on the current minute) and refreshed every minute.
 */
export function ZoneClock({ timeZone, hour12, className }: { timeZone: string; hour12: boolean; className?: string }) {
  const t = useTranslations("settings.profile");
  const locale = useLocale();
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const timer = window.setInterval(tick, MINUTE_MS);
    return () => window.clearInterval(timer);
  }, []);
  if (!now) return null;
  const clock = zoneClock(timeZone, now, hour12, locale);
  return <span className={className}>{clock ? t("zoneNow", clock) : ""}</span>;
}

// Theme previews show the light and dark surfaces whatever the current theme is: the `light` and
// `dark` classes switch the tokens inside them, the instance theme included.
const bar = "h-1.5 rounded-[3px]";

function SystemPreview() {
  return (
    <span className="flex h-[76px] overflow-hidden rounded-md border border-border" aria-hidden>
      <span className="light flex w-1/2 flex-col gap-1.5 bg-background p-2.5">
        <span className={cn(bar, "w-3/5 bg-foreground")} />
        <span className={cn(bar, "w-4/5 bg-input")} />
      </span>
      <span className="dark flex w-1/2 flex-col gap-1.5 bg-background p-2.5">
        <span className={cn(bar, "w-3/5 bg-foreground")} />
        <span className={cn(bar, "w-4/5 bg-input")} />
      </span>
    </span>
  );
}

function PlainPreview({ dark }: { dark?: boolean }) {
  return (
    <span
      className={cn("flex h-[76px] flex-col gap-1.5 rounded-md border border-border bg-background p-2.5", dark ? "dark" : "light")}
      aria-hidden
    >
      <span className={cn(bar, "w-2/5 bg-foreground")} />
      <span className={cn(bar, "w-[70%] bg-input")} />
      <span className={cn(bar, "w-[55%] bg-input")} />
    </span>
  );
}

const THEME_TILES = [
  { value: "system", preview: <SystemPreview /> },
  { value: "light", preview: <PlainPreview /> },
  { value: "dark", preview: <PlainPreview dark /> },
] as const;

/** System / Light / Dark tiles with mini previews (a radio group). `lockedBy`: off, for the reason with that id. */
export function ThemeTiles({ value, onValueChange, labelledBy, invalid, lockedBy }: {
  value: string; onValueChange: (value: string) => void; labelledBy: string; invalid?: boolean; lockedBy?: string;
}) {
  const t = useTranslations("settings.profile.theme");
  const labels = { system: t("system"), light: t("light"), dark: t("dark") };
  return (
    <RadioGroupPrimitive.Root
      value={value}
      onValueChange={onValueChange}
      aria-labelledby={labelledBy}
      aria-invalid={invalid || undefined}
      className="grid grid-cols-3 gap-3"
    >
      {THEME_TILES.map((tile) => (
        <RadioGroupPrimitive.Item
          key={tile.value}
          value={tile.value}
          {...(lockedBy && { disabled: true, "data-locked": "", "aria-describedby": lockedBy })}
          className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border p-1.5 text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=checked]:border-foreground data-[state=checked]:font-semibold disabled:cursor-not-allowed disabled:opacity-50 sm:p-2.5"
        >
          {tile.preview}
          <span className="px-0.5">{labels[tile.value]}</span>
        </RadioGroupPrimitive.Item>
      ))}
    </RadioGroupPrimitive.Root>
  );
}
