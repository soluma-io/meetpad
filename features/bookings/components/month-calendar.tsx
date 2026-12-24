"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { formatDate, type LocalDate, wallToUtc, weekdayOf } from "@/lib/availability/tz";
import { cn } from "@/lib/cn";
import { type FormatPrefs, formatDateLong } from "@/lib/format";
import { type Month, monthDays, type Slot } from "./booker-view";
import { revealBehavior, shouldReveal } from "./reveal";
import { SlotButton } from "./slot-button";

type Props = {
  month: Month;
  today: LocalDate;
  /** Week start for the grid, 0 = Sunday. */
  weekStart: number;
  prefs: FormatPrefs;
  byDate: Map<string, Slot[]>;
  selectedDate: string | null;
  busy: boolean;
  loading: boolean;
  loadError: string | null;
  empty: boolean;
  seated: boolean;
  /** Column layout: times below the calendar at every width. */
  stacked: boolean;
  nowMs: number;
  onChangeMonth: (delta: number) => void;
  /** `picked` is false when the day strip opens on its first bookable day by itself. */
  onSelectDate: (key: string, picked: boolean) => void;
  onChooseSlot: (slot: Slot) => void;
  /** The start of the time picked so far, drawn pressed (a host's "+ Booking", where the times stay in view). */
  chosen?: number | null;
};

/**
 * Month grid plus the chosen day's times (BKG-002). E2E tests rely on this DOM: the "Choose a
 * date" section with aria-busy, the "Days" group, day buttons with aria-pressed and "no times
 * available", "Next month", and slot buttons named by their time.
 */
export function MonthCalendar(props: Props) {
  const { month, prefs, byDate, selectedDate, today } = props;
  const t = useTranslations("booking");
  const common = useTranslations("common");
  const locale = prefs.locale;
  const days = monthDays(month);
  const leading = (weekdayOf(days[0]) - props.weekStart + 7) % 7;
  const weekdayNames = Array.from({ length: 7 }, (_, i) =>
    new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(
      Date.UTC(2026, 0, 4 + ((props.weekStart + i) % 7)),
    ),
  );
  const monthLabel = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(
    Date.UTC(month.year, month.month - 1, 1),
  );
  const weekdayName = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
  const canGoBack = month.year > today.year || (month.year === today.year && month.month > today.month);

  // When the times sit below the calendar (phones, narrow embeds, column layout), picking a day
  // brings them into view; otherwise they would appear off screen with nothing visibly changing.
  const timesRef = useRef<HTMLElement>(null);
  // In the phone's day strip, the first bookable day (or the chosen one) starts the visible row.
  const stripRef = useRef<HTMLDivElement>(null);
  const revealPending = useRef(false);
  useEffect(() => {
    const el = timesRef.current;
    if (!revealPending.current || !el || !selectedDate) return;
    revealPending.current = false;
    if (shouldReveal(el.getBoundingClientRect(), window.innerHeight))
      el.scrollIntoView({ block: "start", behavior: revealBehavior() });
  }, [selectedDate]);

  useEffect(() => {
    const strip = stripRef.current;
    if (!strip || props.busy || getComputedStyle(strip).overflowX !== "auto") return;
    const target =
      strip.querySelector<HTMLElement>('[aria-pressed="true"]') ??
      strip.querySelector<HTMLElement>("button:not([disabled])");
    if (target) strip.scrollTo({ left: target.offsetLeft - strip.offsetLeft - 16 });
  }, [props.busy, month, selectedDate]);

  // The calendar shows a day's times, never an empty prompt: with no day chosen it opens on the
  // first bookable one of the month.
  const { onSelectDate } = props;
  useEffect(() => {
    if (props.busy || selectedDate) return;
    const first = monthDays(month).map(formatDate).find((key) => (byDate.get(key)?.length ?? 0) > 0);
    if (first) onSelectDate(first, false);
  }, [props.busy, month, selectedDate, byDate, onSelectDate]);

  return (
    // Side by side once the panel (not the window) is wide enough; see BookingWidget.
    <div className={cn("grid gap-4 @max-2xl/booker:gap-3 @xl/panel:gap-6", !props.stacked && "@xl/panel:grid-cols-[minmax(0,1fr)_220px]")}>
      <section
        aria-label={t("calendar.chooseDate")}
        aria-busy={props.busy}
        className="min-w-0 @max-2xl/booker:border-b @max-2xl/booker:border-border @max-2xl/booker:px-4 @max-2xl/booker:py-3"
      >
        <div className="mb-2 flex items-center @xl/panel:mb-4">
          <h2 className="flex-1 font-semibold" aria-live="polite">
            {monthLabel}
          </h2>
          <div className="flex gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon-bar"
              aria-label={t("calendar.previousMonth")}
              disabled={!canGoBack}
              onClick={() => props.onChangeMonth(-1)}
            >
              <ChevronLeft className="size-4" aria-hidden />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-bar"
              aria-label={t("calendar.nextMonth")}
              onClick={() => props.onChangeMonth(1)}
            >
              <ChevronRight className="size-4" aria-hidden />
            </Button>
          </div>
        </div>
        <div
          className="grid grid-cols-7 gap-1.5 text-center text-xs text-muted-foreground @max-2xl/booker:hidden"
          aria-hidden
        >
          {weekdayNames.map((w) => (
            <div key={w}>{w}</div>
          ))}
        </div>
        <div
          ref={stripRef}
          className="mt-1.5 grid grid-cols-7 content-start gap-1.5 @2xl/booker:min-h-[294px] @max-2xl/booker:mt-0 @max-2xl/booker:flex @max-2xl/booker:snap-x @max-2xl/booker:gap-2 @max-2xl/booker:overflow-x-auto @max-2xl/booker:pb-1"
          role="group"
          aria-label={t("calendar.days")}
        >
          {Array.from({ length: leading }, (_, i) => (
            <div key={`pad-${i}`} className="@max-2xl/booker:hidden" />
          ))}
          {days.map((d) => {
            const key = formatDate(d);
            const available = (byDate.get(key)?.length ?? 0) > 0;
            const selected = key === selectedDate;
            const noon = wallToUtc(d, 12 * 60, "UTC");
            const label = formatDateLong(noon, { ...prefs, timeZone: "UTC" });
            return (
              <Button
                key={key}
                type="button"
                variant={selected ? "default" : "ghost"}
                disabled={!available}
                aria-pressed={selected}
                aria-label={available ? t("calendar.day", { date: label }) : t("calendar.dayEmpty", { date: label })}
                onClick={() => {
                  revealPending.current = true;
                  props.onSelectDate(key, true);
                }}
                // No transition: axe must never sample a day mid-fade from the dimmed loading state.
                // Below the booker's 2xl width the same buttons form a scrolling strip of 52 x 60 cards.
                className={cn(
                  "h-11 w-full rounded-lg text-sm transition-none",
                  "@max-2xl/booker:h-[60px] @max-2xl/booker:w-[52px] @max-2xl/booker:shrink-0 @max-2xl/booker:snap-start @max-2xl/booker:flex-col @max-2xl/booker:gap-0.5 @max-2xl/booker:rounded-[10px]",
                  available && !selected && "bg-muted font-semibold text-foreground hover:bg-accent",
                  !available && "text-faint @max-2xl/booker:hidden",
                )}
              >
                <span aria-hidden className="hidden text-xs font-normal @max-2xl/booker:block">
                  {weekdayName.format(noon)}
                </span>
                <span data-type-exception className="@max-2xl/booker:text-base @max-2xl/booker:font-semibold">
                  {d.day}
                </span>
              </Button>
            );
          })}
        </div>
        {props.loading && (
          <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
            <Spinner /> {common("loading")}
          </p>
        )}
        {props.loadError && (
          <Alert variant="destructive" className="mt-3">
            <AlertDescription>{props.loadError}</AlertDescription>
          </Alert>
        )}
        {!props.loading && !props.loadError && props.empty && (
          <p className="mt-3 text-sm text-muted-foreground">{t("calendar.emptyMonth")}</p>
        )}
      </section>
      <section ref={timesRef} aria-label={t("calendar.chooseTime")} className="scroll-mt-4 @max-2xl/booker:px-4 @max-2xl/booker:pb-4">
        {selectedDate ? (
          <>
            {/* In the strip the chosen day is the dark card above, so its name is only spoken. */}
            <h2 className="mb-3 text-sm font-semibold @max-2xl/booker:sr-only">
              {formatDateLong(byDate.get(selectedDate)?.[0]?.start ?? props.nowMs, prefs)}
            </h2>
            {/* Below the calendar: a compact grid, no scroll box inside the scrolling page.
                Beside it: a column that scrolls within the calendar's height. */}
            <ul
              className={cn(
                "grid grid-cols-2 gap-2 @2xl/booker:grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))]",
                !props.stacked && "@xl/panel:flex @xl/panel:max-h-80 @xl/panel:flex-col @xl/panel:overflow-y-auto",
              )}
            >
              {(byDate.get(selectedDate) ?? []).map((s) => (
                <li key={s.start}>
                  <SlotButton
                    slot={s}
                    prefs={prefs}
                    seated={props.seated}
                    className="w-full"
                    pressed={props.chosen === undefined ? undefined : props.chosen === s.start}
                    onChoose={props.onChooseSlot}
                  />
                </li>
              ))}
            </ul>
          </>
        ) : null /* No prompt: the first bookable day is chosen once times load, and a month without any says so above. */}
      </section>
    </div>
  );
}
