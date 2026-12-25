import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { PageFrame } from "@/components/shell/page-frame";
import { TroubleshootControls } from "@/features/schedules/components/troubleshoot-controls";
import { getDb } from "@/db/client";
import { explainDay } from "@/features/bookings/server/explain";
import { calendarName } from "@/features/calendars/components/display";
import { requestFeedName } from "@/features/calendars/server/feed-name";
import { externalBusyFor } from "@/features/calendars/server/runtime";
import { listEventTypes } from "@/features/event-types/server/service";
import { troubleshootableTeamEventTypes } from "@/features/teams/server/troubleshoot";
import { user as userTable } from "@/db/schema";
import { eq } from "drizzle-orm";
import { formatDate, localDateOf, parseDate } from "@/lib/availability/tz";
import { requireUser } from "@/lib/auth/session";
import { cn } from "@/lib/cn";
import { requestTime } from "@/lib/clock";
import { formatDay, formatTime } from "@/lib/format";
import type { ExclusionReason } from "@/lib/availability/types";
import { sessionActor } from "@/features/teams/server/actor";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("availability.page");
  return { title: t("troubleshooterTitle") };
}

/** The message under `availability.troubleshoot.reasons` for each reason a time is not offered. */
const REASON_KEYS = {
  min_notice: "minNotice",
  beyond_horizon: "beyondHorizon",
  outside_working_hours: "outsideWorkingHours",
  date_override: "dateOverride",
  ooo: "ooo",
  booking_conflict: "bookingConflict",
  external_calendar_busy: "externalCalendarBusy",
  buffer: "buffer",
  slot_held: "slotHeld",
  limit_reached: "limitReached",
  seats_full: "seatsFull",
  not_first_slot: "notFirstSlot",
} as const satisfies Record<ExclusionReason, string>;

function validDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    parseDate(value);
    return value;
  } catch {
    return null;
  }
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * AVL-008: why is (or isn't) each time bookable on a given day? For your own event types, and —
 * for team admins — for any host of their teams' event types (without the host's meeting titles).
 * It sits under Availability: the top bar reads "Availability / Troubleshooter".
 */
export default async function TroubleshootPage({ searchParams }: PageProps<"/availability/troubleshoot">) {
  const user = await requireUser();
  const [t, words] = await Promise.all([getTranslations("availability.troubleshoot"), getTranslations("bookings")]);
  const language = await getLocale();
  const feedName = await requestFeedName();
  const params = await searchParams;
  const db = getDb();
  const [eventTypes, teamTypes] = await Promise.all([
    listEventTypes(db, user.id),
    troubleshootableTeamEventTypes(db, sessionActor(user)),
  ]);
  const now = requestTime();
  const tz = user.timeZone ?? "UTC";
  const date = validDate(params.date) ?? formatDate(localDateOf(now, tz));
  const selected = one(params.eventType);
  const personal = eventTypes.find((e) => e.id === selected);
  const teamType = personal ? undefined : (teamTypes.find((e) => e.id === selected) ?? (eventTypes.length ? undefined : teamTypes[0]));
  const eventType = personal ?? teamType ?? eventTypes[0];
  const me = { id: user.id, name: user.name, email: user.email, username: user.username ?? "", timeZone: tz, locale: user.locale ?? "en", timeFormat: user.timeFormat ?? 24, image: null };
  // Team event types: the chosen host (default: the first), checked against the type's hosts.
  const hosts = teamType?.hosts ?? [];
  const hostRow = hosts.find((h) => h.userId === one(params.host)) ?? hosts[0];
  const [hostUser] = hostRow ? await db.select().from(userTable).where(eq(userTable.id, hostRow.userId)) : [];
  const host = hostUser
    ? { id: hostUser.id, name: hostUser.name, email: hostUser.email, username: hostUser.username ?? "", timeZone: hostUser.timeZone, locale: hostUser.locale, timeFormat: hostUser.timeFormat, image: null }
    : me;
  const isTeam = Boolean(hostRow);
  const result = eventType
    ? await explainDay(db, {
        host,
        eventType,
        date,
        now,
        externalBusy: externalBusyFor(host, eventType.id, Number.POSITIVE_INFINITY),
        words,
        ...(isTeam && { scheduleId: hostRow!.scheduleId, revealSources: host.id === user.id }),
      })
    : null;
  const prefs = { locale: user.locale ?? "en", timeZone: result?.timeZone ?? tz, hour12: user.timeFormat === 12 };

  const typeOptions = [
    ...eventTypes.map((et) => ({ id: et.id, label: et.title })),
    ...teamTypes.map((et) => ({ id: et.id, label: `${et.teamName}: ${et.title}` })),
  ];

  return (
    <PageFrame
      kind="list"
      header={<PageHeader crumbs={[{ label: t("title") }]} />}
    >
      {!eventType ? (
        <p className="py-8 text-center text-muted-foreground">
          {t.rich("createFirst", {
            link: (chunks) => (
              <Link href="/event-types/new" className="text-foreground underline underline-offset-4">
                {chunks}
              </Link>
            ),
          })}
        </p>
      ) : (
        <section aria-label={t("timesLabel")} className="flex flex-col gap-3">
          <TroubleshootControls
            eventTypes={typeOptions}
            eventTypeId={eventType.id}
            hosts={isTeam ? hosts.map((h) => ({ id: h.userId, label: h.name })) : null}
            hostId={isTeam ? host.id : undefined}
            date={date}
            weekStart={user.weekStart ?? 1}
          />
          <h2 className="flex h-8 items-center text-xs font-medium text-muted-foreground">
            {t(isTeam ? "summaryHost" : "summary", {
              // The date as the picker above writes it: the app's one way of writing a day, in the page's language.
              date: formatDay(date, language),
              zone: prefs.timeZone.replaceAll("_", " "),
              minutes: eventType.durationMinutes,
              host: host.name,
            })}
          </h2>
          {/* On a phone "Because of" folds under the status, so no column is squeezed (ui-shell.md §5). */}
          <table className="w-full table-fixed border-collapse text-sm">
            <thead>
              <tr className="h-8 border-b border-border text-left text-xs font-medium text-muted-foreground">
                <th scope="col" className="w-[120px] px-2 font-medium">{t("colTime")}</th>
                <th scope="col" className="px-2 font-medium medium:w-[160px]">{t("colStatus")}</th>
                <th scope="col" className="px-2 font-medium max-medium:hidden">{t("colReason")}</th>
              </tr>
            </thead>
            <tbody>
              {result?.slots.map((s) => {
                const offered = s.status === "available";
                const reason = s.status === "available" ? undefined : t(`reasons.${REASON_KEYS[s.status]}`);
                const because = [reason, reason && s.source && `(${calendarName(feedName, s.source)})`].filter(Boolean).join(" ");
                return (
                  <tr key={s.start} data-troubleshoot-slot className="h-8 border-b border-border">
                    <td className="px-2 align-top tabular-nums max-medium:py-1.5 medium:align-middle">
                      {formatTime(s.start, prefs)} – {formatTime(s.end, prefs)}
                    </td>
                    <td className={cn("px-2 max-medium:py-1.5", !offered && "text-muted-foreground")}>
                      {offered ? t("offered") : t("notOffered")}
                      {offered && s.seatsRemaining !== undefined && (
                        <span className="text-muted-foreground"> {t("seatsLeft", { count: s.seatsRemaining })}</span>
                      )}
                      {because && <span className="block text-xs medium:hidden">{because}</span>}
                    </td>
                    <td className="px-2 text-muted-foreground max-medium:hidden">{because}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}
    </PageFrame>
  );
}
