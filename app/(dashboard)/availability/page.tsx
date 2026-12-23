import { Clock } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page-header";
import { TopBarMenu } from "@/components/overflow-menu";
import { PageFrame } from "@/components/shell/page-frame";
import { PrimaryAction } from "@/components/shell/primary-action";
import { SheetAction } from "@/components/shell/sheet-shortcut";
import { ShellSheet } from "@/components/shell/shell-sheet";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { getDb } from "@/db/client";
import { hoursSummary, workingDaysLabel } from "@/features/dashboard/overview";
import { AvailabilityViews } from "@/features/schedules/components/availability-views";
import { NewScheduleForm } from "@/features/schedules/components/new-schedule-form";
import { ScheduleList } from "@/features/schedules/components/schedule-list";
import { ensureDefaultSchedule } from "@/features/schedules/server/service";
import { loadScheduleCards } from "@/features/schedules/server/usage";
import { listTimeZones } from "@/features/settings/schemas";
import { requireUser } from "@/lib/auth/session";
import { createScheduleFromSheetAction } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("availability.page");
  return { title: t("title") };
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const LIST = "/availability";

/**
 * Availability (a sidebar place) and its first view: the person's schedules, default first, each row opening the
 * schedule's page. "+ Schedule" opens the side panel (`?sheet=new`) asking for a name and a time
 * zone, then goes to the new schedule; the ⋮ leads to the troubleshooter. The default schedule
 * ("Working hours") is made on the first visit.
 */
export default async function AvailabilityPage({ searchParams }: PageProps<"/availability">) {
  const user = await requireUser();
  const params = await searchParams;
  const db = getDb();
  const timeZone = user.timeZone ?? "UTC";
  const weekStart = user.weekStart ?? 1;
  await ensureDefaultSchedule(db, user.id, timeZone);
  const [cards, locale, list, sheet] = await Promise.all([
    loadScheduleCards(db, user.id, weekStart),
    getLocale(),
    getTranslations("availability.list"),
    getTranslations("availability.newSchedule"),
  ]);
  const rows = cards.map((s) => ({
    id: s.id,
    name: s.name,
    isDefault: s.isDefault,
    timeZone: s.timeZone,
    summary: [workingDaysLabel(s.rules, weekStart, locale, list("noDays")), hoursSummary(s.rules, list("hoursVary"))]
      .filter(Boolean)
      .join(" · "),
  }));

  return (
    <PageFrame
      kind="list"
      header={
        <PageHeader
          actions={
            <>
              <PrimaryAction href={`${LIST}?sheet=new`} label={list("newShort")} />
              <TopBarMenu>
                <DropdownMenuItem asChild>
                  <Link href="/availability/troubleshoot">{list("troubleshooter")}</Link>
                </DropdownMenuItem>
              </TopBarMenu>
            </>
          }
        />
      }
      tabs={<AvailabilityViews current="schedules" />}
      sheet={
        one(params.sheet) === "new" && (
          <ShellSheet
            icon={Clock}
            title={sheet("title")}
            closeHref={LIST}
            footer={{ action: <SheetAction form="new-schedule-form">{sheet("save")}</SheetAction> }}
          >
            <NewScheduleForm
              id="new-schedule-form"
              action={createScheduleFromSheetAction}
              timeZones={listTimeZones()}
              defaultTimeZone={timeZone}
            />
          </ShellSheet>
        )
      }
    >
      <ScheduleList rows={rows} />
    </PageFrame>
  );
}
