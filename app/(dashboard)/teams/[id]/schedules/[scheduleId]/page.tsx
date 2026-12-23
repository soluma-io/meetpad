import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { getDb } from "@/db/client";
import { ScheduleEditor } from "@/features/schedules/components/schedule-editor";
import { teamEditorPlace } from "@/features/schedules/components/team-schedules-tab";
import { deleteTeamScheduleAction, saveTeamScheduleAction } from "@/features/schedules/server/team-actions";
import { getTeamSchedule } from "@/features/schedules/server/team-schedules";
import { listTimeZones } from "@/features/settings/schemas";
import { sessionActor } from "@/features/teams/server/actor";
import { listTeamEventTypes } from "@/features/teams/server/event-types";
import { orNotFound } from "@/features/teams/server/load";
import { requireUser } from "@/lib/auth/session";
import { loadTeamPage } from "../../load";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("teamSchedules.meta");
  return { title: t("title") };
}

/**
 * One of a team's own schedules, in the schedule editor's team mode. An admin (in the team or not)
 * and the team's managers open it; anyone else gets the 404 page, as on the team's page. The path
 * reads Teams / <team> / <schedule>, the team linking back to its Availability tab.
 */
export default async function TeamSchedulePage({ params }: PageProps<"/teams/[id]/schedules/[scheduleId]">) {
  const { id, scheduleId } = await params;
  const user = await requireUser();
  const db = getDb();
  const actor = sessionActor(user);
  const { team } = await orNotFound(loadTeamPage(db, actor, id));
  // The schedule's name follows the team in the editor, which keeps it as saved.
  const place = teamEditorPlace(team, "availability");
  const [t, schedule, eventTypes] = await Promise.all([
    getTranslations("teamSchedules"),
    orNotFound(getTeamSchedule(db, actor, id, scheduleId)),
    orNotFound(listTeamEventTypes(db, actor, id)),
  ]);
  const { name, timeZone, rules, overrides } = schedule;

  return (
    <ScheduleEditor
      // Remount on a different schedule so the editor starts from its saved state.
      key={schedule.id}
      initial={{ name, timeZone, rules, overrides }}
      isDefault={false}
      timeZones={listTimeZones()}
      weekStart={user.weekStart ?? 1}
      eventTypeCount={eventTypes.filter((et) => et.scheduleId === schedule.id).length}
      action={saveTeamScheduleAction.bind(null, id, schedule.id)}
      remove={deleteTeamScheduleAction.bind(null, id, schedule.id)}
      team={{ crumbs: place.crumbs, deleteBody: t("editor.deleteBody"), listHref: place.listHref }}
    />
  );
}
