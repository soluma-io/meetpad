"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { type FormatPrefs, formatTime } from "@/lib/format";
import type { Slot } from "./booker-view";

type Props = {
  slot: Slot;
  prefs: FormatPrefs;
  seated: boolean;
  compact?: boolean;
  className?: string;
  /** Where the picked time stays on screen: whether this is it. */
  pressed?: boolean;
  onChoose: (slot: Slot) => void;
};

/** One bookable time, named by its start time (E2E and screen readers rely on the name). */
export function SlotButton({ slot, prefs, seated, compact, className, pressed, onChoose }: Props) {
  const t = useTranslations("booking");
  const seats = seated && slot.seats !== undefined ? t("slot.seatsLeft", { count: slot.seats }) : null;
  return (
    <Button
      type="button"
      variant={pressed ? "default" : "outline"}
      aria-pressed={pressed}
      className={cn(
        "rounded-lg tabular-nums",
        !pressed && "bg-background hover:bg-accent",
        compact ? "h-auto min-h-10 flex-col gap-0 px-1 py-1" : "h-11 @2xl/booker:h-10",
        className,
      )}
      onClick={() => onChoose(slot)}
    >
      {formatTime(slot.start, prefs)}
      {seats && <span className={cn("text-xs text-muted-foreground", !compact && "ml-2")}>{seats}</span>}
    </Button>
  );
}
