import { CircleAlert, CircleX, Clock, Download, History, Stethoscope } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { TopBarMenu } from "@/components/overflow-menu";
import { PageFrame } from "@/components/shell/page-frame";
import { PrimaryAction } from "@/components/shell/primary-action";
import { ViewRow, ViewTabs } from "@/components/shell/view-row";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { getDb } from "@/db/client";
import { BookingFilterButton, BookingFilterChips } from "@/features/bookings/components/booking-filters";
import { BOOKING_COLUMNS, BookingListRow } from "@/features/bookings/components/booking-list-row";
import { BookingSheet } from "@/features/bookings/components/booking-sheet";
import { HostBookingSheet } from "@/features/bookings/components/host-booking-sheet";
import { bookableEventTypes } from "@/features/bookings/server/bookable";
import { type BulkItem, BulkSelection } from "@/features/bookings/components/bulk-select";
import { bulkMailCount } from "@/features/bookings/change-mail";
import { bulkRights } from "@/features/bookings/team-view";
import { Button } from "@/components/ui/button";
import { type BookingDay, groupByDay } from "@/features/bookings/host-list";
import { hostsOfRow, loadBookingsView } from "@/features/bookings/server/bookings-view";
import { BOOKING_TABS, type BookingTab, findHostBookingTab, type HostBooking } from "@/features/bookings/server/service";
import { findBookingForAdmin, type TeamBooking } from "@/features/bookings/server/team-list";
import { ReportSheet } from "@/features/insights/components/report-sheet";
import { reportChoices } from "@/features/insights/server/report-options";
import { bookingPaused } from "@/features/hosted/server/account";
import { HOST_PAUSED } from "@/features/hosted/server/pause";
import { getEnv } from "@/lib/env";
import { TeamError } from "@/features/teams/server/access";
import { isAdmin, sessionActor } from "@/features/teams/server/actor";
import { addDays, formatDate, localDateOf, parseDate, wallToUtc } from "@/lib/availability/tz";
import { requireUser } from "@/lib/auth/session";
import { requestTime } from "@/lib/clock";
import { cn } from "@/lib/cn";
import { type FormatPrefs, formatDateLong, formatWeekdayDate, timeZoneLabel } from "@/lib/format";
import { hrefWith, pickSheetRow, SHEET_NONE } from "@/lib/shell/sheet";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("shell.nav");
  return { title: t("bookings") };
}

const NOTICES = ["cancelled", "cancelledUnpaid", "accepted", "rejected"] as const;

const TAB_ICONS: Record<BookingTab, typeof Clock> = {
  upcoming: Clock,
  unconfirmed: CircleAlert,
  past: History,
  cancelled: CircleX,
};
const isNotice = (value: unknown): value is (typeof NOTICES)[number] => NOTICES.some((n) => n === value);

/** Radix Select items need a non-empty value; this one submits "all event types". */
const ALL_EVENT_TYPES = "__all";

/** A `yyyy-MM-dd` query value, or undefined when missing or malformed. */
function isoParam(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  try {
    parseDate(value);
    return value;
  } catch {
    return undefined;
  }
}

const dayStart = (value: string | undefined, tz: string, endOfDay = false) =>
  value === undefined ? undefined : wallToUtc(endOfDay ? addDays(parseDate(value), 1) : parseDate(value), 0, tz);

function dayLabel(
  t: Awaited<ReturnType<typeof getTranslations<"bookings.page">>>,
  group: BookingDay<HostBooking>,
  prefs: FormatPrefs,
  now: number,
): string {
  const noon = wallToUtc(group.date, 12 * 60, prefs.timeZone);
  const sameYear = group.date.year === localDateOf(now, prefs.timeZone).year;
  const date = sameYear ? formatWeekdayDate(noon, prefs) : formatDateLong(noon, prefs);
  return group.relative ? t(group.relative, { date }) : date;
}

const notRunning = (error: unknown) => {
  if (error instanceof TeamError) return null;
  throw error;
};

/** Host bookings dashboard (BKG-010). */
export default async function BookingsPage({ searchParams }: PageProps<"/bookings">) {
  const user = await requireUser();
  const params = await searchParams;
  const tab: BookingTab = BOOKING_TABS.includes(params.tab as BookingTab) ? (params.tab as BookingTab) : "upcoming";
  const tz = user.timeZone ?? "UTC";
  const [t, tabs, nav, reportT, locale] = await Promise.all([
    getTranslations("bookings.page"),
    getTranslations("bookings.tabs"),
    getTranslations("shell.nav"),
    getTranslations("bookings.report"),
    getLocale(),
  ]);
  const prefs = { locale, timeZone: tz, hour12: user.timeFormat === 12 };
  const db = getDb();
  const now = requestTime();
  const askedEventType =
    typeof params.eventType === "string" && params.eventType && params.eventType !== ALL_EVENT_TYPES
      ? params.eventType
      : undefined;
  // A team the person runs lists every host's bookings of it; any other team narrows their own (an id of a
  // team they're not in simply matches nothing).
  const teamFilter =
    typeof params.team === "string" && params.team && params.team.length <= 64 ? params.team : undefined;
  const from = isoParam(params.from);
  const to = isoParam(params.to);
  const filter = { eventTypeId: askedEventType, team: teamFilter, from: dayStart(from, tz), to: dayStart(to, tz, true), now };
  // The tabs' counts are the host's whole lists (or the team's, in a team's view): a filter narrows the list,
  // not them. The menu's count stays the person's own.
  // An event type the view does not offer (picked in another view) is dropped, not shown as "Unknown".
  const { bookings, counts, eventTypes, teams, allHosts, eventTypeId } = await loadBookingsView(db, user, { ...filter, tab });
  const current = Object.fromEntries(
    Object.entries(params).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" && entry[0] !== "notice" && entry[0] !== "booking" && entry[0] !== "report" &&
        // Selecting belongs to the list it started in: another view or filter starts without it.
        entry[0] !== "select",
    ),
  );
  const href = (changes: Record<string, string | null>) => hrefWith("/bookings", current, changes);
  const groups = groupByDay(bookings, (b) => b.startAt.getTime(), now, tz);
  const selected = typeof params.booking === "string" ? params.booking : undefined;
  const { row: open, explicit } = pickSheetRow(bookings, selected);
  // A link that names a booking but no tab (an email's) opens the tab that lists it, if the person hosts it;
  // a booking they don't host, or one already in this list, leaves the page as it is. An administrator
  // (Settings > Payments links every payment's booking) sees someone else's booking in the sheet, read-only.
  let adminView: TeamBooking | null = null;
  const actor = sessionActor(user);
  if (selected && selected !== SHEET_NONE && !open && (params.tab === undefined || isAdmin(actor))) {
    const home = await findHostBookingTab(db, user.id, selected, now);
    if (home && home !== tab && params.tab === undefined) redirect(href({ tab: home, booking: selected }));
    if (!home) adminView = await findBookingForAdmin(db, actor, selected);
  }
  const shown = open ?? adminView;
  // Download a report (the ⋮): the bookings this view lists, the person's own or, in the view of a team they
  // run, the team's.
  const reportTeam = allHosts && teamFilter ? (teams.find((x) => x.id === teamFilter) ?? null) : null;
  // Someone who stopped running the team since the view was read gets no sheet, as for an unknown address.
  const choices = params.report === "1" ? await reportChoices(db, actor, reportTeam?.id ?? null).catch(notRunning) : null;
  const report = choices ? { team: reportTeam, choices } : null;
  // "+ Booking" (BKG-017): the event types this person may book for someone, exactly as the booking allows.
  const newBooking = !report && params.sheet === "new" ? await bookableEventTypes(db, actor, getEnv().meetingServer?.name) : null;
  // Selecting several (BKG-015), in the views whose bookings can still be acted on: what each row allows the viewer.
  const selectable = tab === "upcoming" || tab === "past";
  const selecting = selectable && params.select === "1" && bookings.length > 0;
  // What the server refuses a request for a new time on.
  const paused = shown || selecting ? await bookingPaused(db, now) : false;
  const isHostOfRow = (b: HostBooking) => hostsOfRow(b)?.some((h) => h.id === user.id) ?? true;
  const bulkItems: BulkItem[] = selecting
    ? bookings.flatMap((b) => {
        const rights = bulkRights(
          { status: b.status, endAt: b.endAt, canRequestReschedule: b.canRequestReschedule, hasInvitee: b.attendees.some((a) => !a.isGuest) },
          { tab, now, isHost: isHostOfRow(b), runsTeam: allHosts, canReassign: false, paused },
        );
        if (!rights.cancel && !rights.reschedule && !rights.noShow) return [];
        const mails = { cancelMails: bulkMailCount([b], "cancel"), bookerMails: bulkMailCount([b], "reschedule") };
        return [{ id: b.id, rights, ...mails, reasonRequired: b.hostReasonRequired }];
      })
    : [];
  const pickable = new Set(bulkItems.map((i) => i.id));
  const filterProps = {
    values: { tab, eventType: eventTypeId, team: teamFilter, from, to },
    eventTypes,
    teams,
    weekStartsOn: user.weekStart ?? undefined,
  };
  const filtered = Boolean(eventTypeId || teamFilter || from || to);

  // One grid for every day, so a column is as wide as its widest cell in the whole list (the time) and lines up.
  const list = (
    // While selecting, the list is one to pick bookings from (its boxes are picks, not settings).
    <div className={cn("grid gap-x-3 gap-y-4", BOOKING_COLUMNS)} data-pick-list={selecting ? "" : undefined}>
      {groups.map((group) => {
        const label = dayLabel(t, group, prefs, now);
        return (
          <section key={label} aria-label={label} className="col-span-full grid grid-cols-subgrid">
            <h2 className="col-span-full flex h-8 items-center text-xs font-medium text-muted-foreground">{label}</h2>
            <ul className="col-span-full grid grid-cols-subgrid">
              {group.rows.map((b) => (
                <BookingListRow
                  key={b.id}
                  b={b}
                  prefs={prefs}
                  now={now}
                  selected={open?.uid === b.uid}
                  href={href({ booking: b.uid })}
                  hosts={hostsOfRow(b)?.map((h) => h.name)}
                  pick={selecting ? pickable.has(b.id) : undefined}
                />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );

  return (
    <PageFrame
      kind="list"
      sheet={
        newBooking ? (
          <HostBookingSheet
            types={newBooking}
            closeHref={href({ sheet: null })}
            prefs={prefs}
            zone={timeZoneLabel(tz, now, locale)}
            weekStart={user.weekStart ?? 1}
            today={formatDate(localDateOf(now, tz))}
            now={now}
            paused={(await bookingPaused(db, now)) ? HOST_PAUSED : null}
          />
        ) : report ? (
          <ReportSheet
            closeHref={href({ report: null })}
            scope={{ teamId: report.team?.id ?? null, teamName: report.team?.name ?? null }}
            today={formatDate(localDateOf(now, tz))}
            zone={timeZoneLabel(tz, now, locale)}
            weekStartsOn={user.weekStart ?? undefined}
            eventTypes={eventTypes.map((et) => ({ id: et.id, name: et.title }))}
            members={report.choices.members}
            forms={report.choices.forms}
          />
        ) : (
          // While selecting, the rows toggle their boxes: no booking opens beside them.
          !selecting &&
          shown && (
            <BookingSheet
              key={shown.uid}
              b={shown}
              tab={tab}
              prefs={prefs}
              now={now}
              closeHref={href({ booking: SHEET_NONE })}
              defaultOpen={!explicit}
              viewerId={user.id}
              team={
                open && allHosts && teamFilter && "hosts" in open
                  ? { teamId: teamFilter, hosts: open.hosts, canReassign: open.canReassign }
                  : undefined
              }
              admin={adminView ? { hosts: adminView.hosts } : undefined}
              paused={paused ? { canAddBilling: isAdmin(actor) } : undefined}
            />
          )
        )
      }
      // The view row and, under it, the chips line: both stay sticky while the list scrolls.
      tabs={
        <>
          <ViewRow
            end={
              <>
                {selectable && bookings.length > 0 && (
                  <Button asChild variant={selecting ? "secondary" : "ghost"} size="sm">
                    <Link href={href({ select: selecting ? null : "1", booking: SHEET_NONE })} scroll={false}>
                      {selecting ? t("selectDone") : t("select")}
                    </Link>
                  </Button>
                )}
                <BookingFilterButton {...filterProps} />
              </>
            }
          >
            <ViewTabs
              label={nav("bookings")}
              tabs={BOOKING_TABS.map((id) => {
                const Icon = TAB_ICONS[id];
                return {
                  label: tabs(id),
                  // Switching the view keeps the filters; the open booking and a notice belong to the old view.
                  href: href({ tab: id === "upcoming" ? null : id }),
                  count: id === "upcoming" || id === "unconfirmed" ? counts[id] : undefined,
                  current: id === tab,
                  icon: <Icon strokeWidth={1.75} />,
                };
              })}
            />
          </ViewRow>
          <BookingFilterChips {...filterProps} />
        </>
      }
      header={
        <PageHeader
          actions={
            <>
              <PrimaryAction href={href({ sheet: "new", booking: SHEET_NONE, report: null, select: null })} label={t("newBooking")} />
              <TopBarMenu>
              <DropdownMenuItem asChild>
                <Link href={href({ report: "1", booking: SHEET_NONE })} scroll={false}>
                  <Download aria-hidden />
                  {reportT("menu")}
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href="/availability/troubleshoot">
                  <Stethoscope aria-hidden />
                  {t("troubleshooter")}
                </Link>
              </DropdownMenuItem>
              </TopBarMenu>
            </>
          }
        />
      }
    >
      {isNotice(params.notice) && (
        <Alert variant="success">
          <AlertDescription>{t(`notices.${params.notice}`)}</AlertDescription>
        </Alert>
      )}
      {bookings.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground">
          {t(`${filtered ? "emptyFiltered" : "empty"}.${tab}`)}
          {!filtered && tab === "upcoming" && (
            <>
              {" "}
              {t.rich("emptyShare", {
                link: (chunks) => (
                  <Link href="/event-types" className="text-foreground underline underline-offset-4">
                    {chunks}
                  </Link>
                ),
              })}
            </>
          )}
        </p>
      ) : (
        <div>
          <p data-testid="times-in" className="text-xs text-muted-foreground">
            {t("timesIn", { zone: timeZoneLabel(tz, now, locale) })}
          </p>
          {selecting ? <BulkSelection items={bulkItems}>{list}</BulkSelection> : list}
        </div>
      )}
    </PageFrame>
  );
}
