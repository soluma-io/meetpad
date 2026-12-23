import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { ConfigSection } from "@/components/config-page";
import { TopBarMenu } from "@/components/overflow-menu";
import { PageHeader } from "@/components/page-header";
import { PageFrame } from "@/components/shell/page-frame";
import { PrimaryAction } from "@/components/shell/primary-action";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { getDb } from "@/db/client";
import { impersonationLocks } from "@/features/impersonation/server/locks";
import { HolidaysSection } from "@/features/out-of-office/components/holidays-section";
import { type TimeOffEntry, TimeOffList } from "@/features/out-of-office/components/time-off-list";
import { TimeOffSheet } from "@/features/out-of-office/components/time-off-sheet";
import { comingHolidays, entryDays, firstPickable, formatDays, TIME_OFF_PATH } from "@/features/out-of-office/days";
import type { OooForm } from "@/features/out-of-office/schemas";
import { getHolidaySetting, holidayCountries, holidayDates } from "@/features/out-of-office/server/holidays";
import { listOoo } from "@/features/out-of-office/server/service";
import { AvailabilityViews } from "@/features/schedules/components/availability-views";
import { requireUser } from "@/lib/auth/session";
import { formatDate, localDateOf } from "@/lib/availability/tz";
import { requestTime } from "@/lib/clock";
import type { Locale } from "@/lib/i18n/config";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("availability.timeOff");
  return { title: t("title") };
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Time off, a view of Availability: the signed-in person's days away and the public holidays of their
 * country, both whole days in their time zone. "+ Time off" (`?sheet=new`) and a row's Edit
 * (`?entry=<id>`) open the side panel.
 */
export default async function TimeOffPage({ searchParams }: PageProps<"/availability/time-off">) {
  const user = await requireUser();
  const params = await searchParams;
  const db = getDb();
  const now = requestTime();
  const timeZone = user.timeZone ?? "UTC";
  const [rows, setting, language, t, list, { viewOnly }] = await Promise.all([
    listOoo(db, user.id, user.id, now),
    getHolidaySetting(db, user.id),
    getLocale(),
    getTranslations("availability.timeOff"),
    getTranslations("availability.list"),
    impersonationLocks(),
  ]);
  const locale = language as Locale;
  const today = formatDate(localDateOf(now, timeZone));
  const year = Number(today.slice(0, 4));
  const entries = rows.map((row): TimeOffEntry => {
    const days = entryDays(row, timeZone);
    return {
      id: row.id,
      ...days,
      dates: formatDays(days.startDate, days.endDate, locale),
      reason: row.reason as OooForm["reason"],
      notes: row.notes,
      forwardToUserId: row.forwardToUserId,
      forwardToName: row.forwardToName,
    };
  });
  const countryCode = setting.countryCode ?? "";
  const holidays = comingHolidays(countryCode ? holidayDates(countryCode, year, year + 1, locale) : [], today);
  // Only the person's own entries: an id from anywhere else opens nothing.
  const editing = entries.find((entry) => entry.id === one(params.entry));
  const adding = !editing && one(params.sheet) === "new";

  return (
    <PageFrame
      kind="form"
      header={
        <PageHeader
          actions={
            <>
              <PrimaryAction href={`${TIME_OFF_PATH}?sheet=new`} label={t("title")} />
              <TopBarMenu>
                <DropdownMenuItem asChild>
                  <Link href="/availability/troubleshoot">{list("troubleshooter")}</Link>
                </DropdownMenuItem>
              </TopBarMenu>
            </>
          }
        />
      }
      tabs={<AvailabilityViews current="time-off" />}
      sheet={
        (editing || adding) && (
          <TimeOffSheet
            key={editing?.id ?? "new"}
            entry={editing}
            // An entry that has begun keeps its first day; its last is today or later.
            min={firstPickable(today, editing)}
            weekStart={user.weekStart ?? 1}
          />
        )
      }
    >
      <ConfigSection id="days-away-heading" title={t("daysTitle")} description={t("daysDescription", { zone: timeZone.replaceAll("_", " ") })}>
        <TimeOffList entries={entries} />
      </ConfigSection>
      <HolidaysSection
        setting={{ countryCode, disabledDates: setting.disabledDates }}
        countries={holidayCountries(locale)}
        holidays={holidays.map(({ date, name }) => ({ date, name, day: formatDays(date, date, locale) }))}
        listedFor={countryCode}
        timeZone={timeZone}
        viewOnly={viewOnly}
      />
    </PageFrame>
  );
}
