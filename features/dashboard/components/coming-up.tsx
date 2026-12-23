import { CalendarDays } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { EmptyState } from "@/components/shell/empty-state";
import { Badge } from "@/components/ui/badge";
import { groupByDay } from "@/features/bookings/host-list";
import { TeamBadge } from "@/features/teams/components/team-badge";
import { formatDate, wallToUtc } from "@/lib/availability/tz";
import { type FormatPrefs, formatTime, formatWeekdayDate } from "@/lib/format";
import type { OverviewBooking } from "../overview";

/** One booking: start time, title, who booked it. The row opens the booking on Bookings. */
function BookingRow({ b, prefs, now }: { b: OverviewBooking; prefs: FormatPrefs; now: number }) {
  const t = useTranslations("shell.home.comingUp");
  const live = b.startAt <= now && b.endAt > now;
  return (
    <li>
      <Link
        href={`/bookings?booking=${b.uid}`}
        className="flex min-h-11 items-center gap-3 border-b border-border px-2 py-2 text-sm hover:bg-accent/60"
      >
        <span className="w-[4.75rem] shrink-0 tabular-nums text-muted-foreground">{formatTime(b.startAt, prefs)}</span>
        <span className="min-w-0 flex-1 break-words">
          <span className="font-medium">{b.eventTitle}</span>
          {b.attendeeName && <span className="text-muted-foreground"> · {b.attendeeName}</span>}
        </span>
        {(live || b.status !== "accepted" || b.teamName) && (
          <span className="flex shrink-0 gap-1">
            {live && <Badge variant="chip">{t("now")}</Badge>}
            {b.status === "pending" && <Badge variant="warning">{t("unconfirmed")}</Badge>}
            {b.status === "awaiting_payment" && <Badge variant="warning">{t("awaitingPayment")}</Badge>}
            {b.teamName && <TeamBadge name={b.teamName} className="max-medium:hidden" />}
          </span>
        )}
      </Link>
    </li>
  );
}

/** Home's "Coming up": the next seven days of bookings by local day ("Today", "Tomorrow", then weekday and date). */
export function ComingUp({ bookings, prefs, now }: { bookings: readonly OverviewBooking[]; prefs: FormatPrefs; now: number }) {
  const t = useTranslations("shell.home.comingUp");
  const days = groupByDay(bookings, (b) => b.startAt, now, prefs.timeZone);
  return (
    <section aria-labelledby="coming-up-title" data-home="coming-up" className="flex flex-col">
      <div className="flex h-8 items-center justify-between gap-3">
        <h2 id="coming-up-title" className="text-[13px] font-semibold">
          {t("title")}
        </h2>
        <Link href="/bookings" className="text-[13px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
          {t("all")}
        </Link>
      </div>
      {days.length === 0 ? (
        <EmptyState icon={CalendarDays} title={t("emptyTitle")} className="border-t border-border py-10">
          {t("empty")}
        </EmptyState>
      ) : (
        days.map((day) => {
          const label = day.relative === "today" || day.relative === "tomorrow" ? t(day.relative) : formatWeekdayDate(wallToUtc(day.date, 12 * 60, prefs.timeZone), prefs);
          const id = `day-${formatDate(day.date)}`;
          return (
            <div key={id} role="group" aria-labelledby={id}>
              <h3 id={id} className="flex h-8 items-end pb-1 text-xs font-medium text-muted-foreground">
                {label}
              </h3>
              <ul className="border-t border-border">
                {day.rows.map((b) => (
                  <BookingRow key={b.id} b={b} prefs={prefs} now={now} />
                ))}
              </ul>
            </div>
          );
        })
      )}
    </section>
  );
}
