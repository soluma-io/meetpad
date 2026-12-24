import { useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { addDays, formatDate, type LocalDate, wallToUtc } from "@/lib/availability/tz";
import type { Interval } from "@/lib/availability/types";
import type { MemberAvailability } from "../server/availability";

/**
 * Team availability (TEAM-010): one bare row per member, one bar per day, in the viewer's time
 * zone. Tinted = working hours, dark = busy, hatched = time off (nothing is offered then; only "Time off",
 * never its reason), striped = a calendar that cannot be read (its time counts as busy).
 * A member whose calendar waits to be connected again is marked "Calendar not checked":
 * their time looks free though bookings may overlap that calendar. Server-rendered; a CSS grid with table roles.
 */

const HOURS = [0, 6, 12, 18];

/**
 * Fewer labels where a day's column has no room for four (a week on a phone): 06 and 18 go first, then 12. The
 * label row is the container, so the day and week views and every width follow the same widths.
 */
const FEWER: Record<number, string> = { 6: "@max-[6.5rem]:hidden", 12: "@max-[3.5rem]:hidden", 18: "@max-[6.5rem]:hidden" };

/** A calendar that cannot be read: striped in the attention colour, so it reads apart from busy time. */
const UNREADABLE = "bg-[repeating-linear-gradient(135deg,var(--attention)_0_3px,transparent_3px_7px)] opacity-70";

/** Time off: the whole bar's height hatched in the muted ink, the other way from a calendar that can't be read. */
const TIME_OFF = "bg-[repeating-linear-gradient(45deg,var(--muted-foreground)_0_2px,transparent_2px_6px)] opacity-60";

function segments(intervals: Interval[], dayStart: number, dayEnd: number) {
  const length = dayEnd - dayStart;
  return intervals
    .map((i) => ({ start: Math.max(i.start, dayStart), end: Math.min(i.end, dayEnd) }))
    .filter((i) => i.end > i.start)
    .map((i) => ({ left: ((i.start - dayStart) / length) * 100, width: ((i.end - i.start) / length) * 100 }));
}

/** The hour labels of one day, each at its share of that day's length, as the bars are drawn. */
function hourMarks(day: LocalDate, timeZone: string) {
  const dayStart = wallToUtc(day, 0, timeZone);
  const length = wallToUtc(addDays(day, 1), 0, timeZone) - dayStart;
  return HOURS.map((hour) => ({ hour, left: Math.round(((wallToUtc(day, hour * 60, timeZone) - dayStart) / length) * 1e6) / 1e4 }));
}

function timeLabel(ms: number, timeZone: string, locale: string) {
  return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(ms);
}

export function AvailabilityGrid({
  members,
  firstDay,
  days,
  timeZone,
  rowMenu,
}: {
  members: MemberAvailability[];
  firstDay: LocalDate;
  days: number;
  timeZone: string;
  /** A member's ⋮, by their name: what the viewer may do for them (their time off), or null for nothing. */
  rowMenu?: (member: MemberAvailability) => ReactNode;
}) {
  const t = useTranslations("teams.availability");
  const locale = useLocale();
  const dayList = Array.from({ length: days }, (_, i) => addDays(firstDay, i));
  const columns = { gridTemplateColumns: `160px repeat(${days}, minmax(0, 1fr))` };
  return (
    // On a phone a week is wider than the page: the grid scrolls sideways in this box, the page does not.
    <div data-scroll-box className="flex flex-col gap-2 overflow-x-auto">
      <div className="flex items-center gap-4 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="inline-block size-3 rounded-sm bg-success/30" aria-hidden /> {t("workingHours")}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block size-3 rounded-sm bg-foreground/70" aria-hidden /> {t("busy")}
        </span>
        {members.some((m) => m.timeOff.length > 0) && (
          <span className="flex items-center gap-1.5">
            <span className={`inline-block size-3 rounded-sm ${TIME_OFF}`} aria-hidden /> {t("timeOff")}
          </span>
        )}
        {members.some((m) => m.unreadable.length > 0) && (
          <span className="flex items-center gap-1.5">
            <span className={`inline-block size-3 rounded-sm ${UNREADABLE}`} aria-hidden /> {t("unreadable")}
          </span>
        )}
      </div>
      {/* Wide enough that a day's heading and a member's name are never cut: a week needs more than a day. */}
      <div role="table" aria-label={t("aria")} className={days > 1 ? "min-w-[54rem]" : "min-w-[40rem]"}>
        <div role="row" className="grid items-end gap-x-2 border-b border-border px-2 pb-1 text-xs font-medium text-muted-foreground" style={columns}>
          <span role="columnheader">{t("member")}</span>
          {dayList.map((d) => (
            <span key={formatDate(d)} role="columnheader" className="flex min-w-0 flex-col">
              <span className="whitespace-nowrap">
                {new Intl.DateTimeFormat(locale, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(
                  Date.UTC(d.year, d.month - 1, d.day),
                )}
              </span>
              {/* Each label sits where its hour sits on the bars below (a day the clocks change is 23 or 25 hours long). */}
              <span className="@container relative block h-4 font-normal" aria-hidden>
                {hourMarks(d, timeZone).map(({ hour, left }) => (
                  <span key={hour} data-hour={hour} className={cn("absolute", hour !== 0 && "-translate-x-1/2", FEWER[hour])} style={{ left: `${left}%` }}>
                    {String(hour).padStart(2, "0")}
                  </span>
                ))}
              </span>
            </span>
          ))}
        </div>
        {members.map((m) => {
          const menu = rowMenu?.(m);
          return (
          <div key={m.userId} role="row" className="grid min-h-10 items-center gap-x-2 border-b border-border px-2" style={columns}>
            <span role="rowheader" className="flex min-w-0 items-start gap-1 py-1 text-sm">
              <span className="min-w-0 flex-1 break-words">
                {m.name}
                {!m.timeZone && <span className="block text-xs text-muted-foreground">{t("noSchedule")}</span>}
                {m.unchecked && <span className="block text-xs text-attention">{t("unchecked")}</span>}
              </span>
              {/* The ⋮ stays on the name's first line, at the column's end. */}
              {menu && <span data-row-menu className="-my-1 shrink-0">{menu}</span>}
            </span>
            {dayList.map((d) => {
              const dayStart = wallToUtc(d, 0, timeZone);
              const dayEnd = wallToUtc(addDays(d, 1), 0, timeZone);
              const within = (list: Interval[]) => list.filter((b) => b.end > dayStart && b.start < dayEnd);
              const ranges = (list: Interval[]) =>
                list.map((b) => `${timeLabel(Math.max(b.start, dayStart), timeZone, locale)}–${timeLabel(Math.min(b.end, dayEnd), timeZone, locale)}`).join(", ");
              const busy = within(m.busy);
              const unreadable = within(m.unreadable);
              const away = within(m.timeOff);
              const awayAllDay = away.some((b) => b.start <= dayStart && b.end >= dayEnd);
              const label = [
                awayAllDay ? t("timeOffAllDay") : away.length ? t("timeOffRanges", { ranges: ranges(away) }) : null,
                busy.length ? t("busyRanges", { ranges: ranges(busy) }) : unreadable.length || awayAllDay ? null : t("noBusy"),
                unreadable.length ? t("unreadableRanges", { ranges: ranges(unreadable) }) : null,
              ]
                .filter(Boolean)
                .join("; ");
              return (
                <span key={formatDate(d)} role="cell">
                  <span className="relative block h-5 rounded-sm bg-muted" role="img" aria-label={t("cell", { name: m.name, date: formatDate(d), label })}>
                    {segments(m.working, dayStart, dayEnd).map((s, i) => (
                      <span key={`w${i}`} className="absolute inset-y-0 bg-success/30" style={{ left: `${s.left}%`, width: `${s.width}%` }} />
                    ))}
                    {segments(m.timeOff, dayStart, dayEnd).map((s, i) => (
                      <span key={`o${i}`} data-time-off className={`absolute inset-y-0 ${TIME_OFF}`} style={{ left: `${s.left}%`, width: `${s.width}%` }} />
                    ))}
                    {segments(m.unreadable, dayStart, dayEnd).map((s, i) => (
                      <span key={`u${i}`} data-unreadable className={`absolute inset-y-1 rounded-sm ${UNREADABLE}`} style={{ left: `${s.left}%`, width: `${s.width}%` }} />
                    ))}
                    {segments(m.busy, dayStart, dayEnd).map((s, i) => (
                      <span key={`b${i}`} className="absolute inset-y-1 rounded-sm bg-foreground/70" style={{ left: `${s.left}%`, width: `${s.width}%` }} />
                    ))}
                  </span>
                </span>
              );
            })}
          </div>
          );
        })}
      </div>
    </div>
  );
}
