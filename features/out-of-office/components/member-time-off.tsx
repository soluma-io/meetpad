import { CalendarOff } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { RowMenu } from "@/components/overflow-menu";
import { ShellSheet } from "@/components/shell/shell-sheet";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { Database } from "@/db/client";
import { formatDate, localDateOf } from "@/lib/availability/tz";
import { firstPickable, timeOffEntry } from "../days";
import { forwardCandidates, listOoo, OooError, timeOffSubject } from "../server/service";
import { TimeOffList } from "./time-off-list";
import { TimeOffSheet } from "./time-off-sheet";

/**
 * Someone else's time off, on a page that shows a team (its Availability tab): a manager adds, changes
 * and removes a member's days away with the member's own list and sheet, as the service and the API let
 * them. Nothing here decides who may: the menu is drawn for the people `timeOffManageable` names, and the
 * sheet loads only through the service's check.
 */

/** Where the member's time off opens: their list, an entry's sheet (`editBase` and the id, or "new"), and back to the page. */
export type MemberTimeOffPlace = { listHref: string; editBase: string; closeHref: string };

/** A member's row ⋮ on the team's grid: Add time off, and their list. */
export function MemberTimeOffMenu({ name, place }: { name: string; place: Pick<MemberTimeOffPlace, "listHref" | "editBase"> }) {
  const t = useTranslations("availability.timeOff");
  return (
    <RowMenu label={name}>
      <DropdownMenuItem asChild>
        <Link href={`${place.editBase}new`} scroll={false}>
          {t("addFor")}
        </Link>
      </DropdownMenuItem>
      <DropdownMenuItem asChild>
        <Link href={place.listHref} scroll={false}>
          {t("listFor")}
        </Link>
      </DropdownMenuItem>
    </RowMenu>
  );
}

/**
 * The sheet for `subjectId`'s time off: the list, or the form when `entry` is an id of theirs or "new".
 * Null when the service refuses the signed-in person (`actorId`) or the person is gone: the page then
 * shows no sheet, as for an address that leads nowhere.
 */
export async function memberTimeOffSheet(
  db: Database,
  actorId: string,
  subjectId: string,
  entry: string | undefined,
  place: MemberTimeOffPlace,
  options: { now: number; weekStart: number },
): Promise<ReactNode> {
  let subject: Awaited<ReturnType<typeof timeOffSubject>>;
  let rows: Awaited<ReturnType<typeof listOoo>>;
  try {
    subject = await timeOffSubject(db, actorId, subjectId);
    rows = await listOoo(db, actorId, subjectId, options.now);
  } catch (error) {
    if (error instanceof OooError) return null;
    throw error;
  }
  const [locale, t] = await Promise.all([getLocale(), getTranslations("availability.timeOff")]);
  const entries = rows.map((row) => timeOffEntry(row, subject.timeZone, locale));
  const editing = entries.find((e) => e.id === entry);
  if (editing || entry === "new") {
    const today = formatDate(localDateOf(options.now, subject.timeZone));
    return (
      <TimeOffSheet
        key={editing?.id ?? "new"}
        entry={editing}
        subject={subject}
        // The people of the teams the manager runs with the member: never names from the member's other teams.
        cover={await forwardCandidates(db, subjectId, actorId)}
        // An entry that has begun keeps its first day; its last is today or later, in the member's time zone.
        min={firstPickable(today, editing)}
        weekStart={options.weekStart}
        closeHref={place.listHref}
      />
    );
  }
  return (
    <ShellSheet
      icon={CalendarOff}
      title={t("listTitleFor", { name: subject.name })}
      closeHref={place.closeHref}
      footer={{
        dismiss: "close",
        action: (
          <Button asChild size="primary" className="max-medium:h-12 max-medium:flex-1 max-medium:text-[15px]">
            <Link href={`${place.editBase}new`} scroll={false}>
              {t("addFor")}
            </Link>
          </Button>
        ),
      }}
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">{t("listDescriptionFor")}</p>
        <TimeOffList entries={entries} place={{ editBase: place.editBase, subjectName: subject.name }} />
      </div>
    </ShellSheet>
  );
}
