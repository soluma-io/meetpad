"use server";

import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { invalidatePublicContext } from "@/features/bookings/server/public-context";
import { TeamError } from "@/features/teams/server/access";
import { sessionActor } from "@/features/teams/server/actor";
import { type ActionState, parsePayload } from "@/lib/actions";
import { requireUser } from "@/lib/auth/session";
import { DEFAULT_RULES, scheduleFormSchema } from "../schemas";
import { createTeamSchedule, deleteTeamSchedule, updateTeamSchedule } from "./team-schedules";

/**
 * A team's own schedules, from its page's Availability tab and the schedule's editor. Signing in is
 * checked here; who may change them (an admin, or a manager of the team) is checked in the service.
 */

const REFUSED: Partial<Record<TeamError["code"], string>> = {
  NOT_FOUND: "This schedule no longer exists.",
  FORBIDDEN: "Only an administrator or a manager of this team can change its schedules.",
};

const tabPath = (teamId: string) => `/teams/${teamId}?tab=availability`;

/** The team's page and every page under it (the schedule's editor) show the change. */
const refresh = (teamId: string) => revalidatePath(`/teams/${teamId}`, "layout");

/** A refusal on a page action: the 404 page, as the team's pages answer it. */
function refusedPage(error: unknown): never {
  if (error instanceof TeamError && (error.code === "NOT_FOUND" || error.code === "FORBIDDEN")) notFound();
  throw error;
}

/**
 * "Create" in the tab's New schedule sheet: the name and time zone from the form and the usual
 * weekday hours, then the new schedule's editor.
 */
export async function createTeamScheduleAction(teamId: string, formData: FormData): Promise<void> {
  const user = await requireUser();
  const parsed = scheduleFormSchema.safeParse({
    name: formData.get("name"),
    timeZone: formData.get("timeZone"),
    rules: DEFAULT_RULES,
    overrides: [],
  });
  if (!parsed.success) redirect(`${tabPath(teamId)}&schedule=new`);
  let id: string;
  try {
    id = await createTeamSchedule(getDb(), sessionActor(user), teamId, parsed.data);
  } catch (error) {
    refusedPage(error);
  }
  refresh(teamId);
  redirect(`/teams/${teamId}/schedules/${id}`);
}

/** Save in the schedule's editor: name, time zone, weekly hours and date overrides at once. */
export async function saveTeamScheduleAction(teamId: string, id: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parsePayload(formData, scheduleFormSchema);
  if (!parsed.ok) return parsed.state;
  try {
    await updateTeamSchedule(getDb(), sessionActor(user), teamId, id, parsed.data);
  } catch (error) {
    const message = error instanceof TeamError ? REFUSED[error.code] : undefined;
    if (message) return { status: "error", message };
    throw error;
  }
  invalidatePublicContext();
  refresh(teamId);
  return { status: "success", message: "Schedule saved." };
}

/** Delete in the schedule's editor: its event types go back to each host's own hours; then the team's Availability tab. */
export async function deleteTeamScheduleAction(teamId: string, id: string): Promise<void> {
  const user = await requireUser();
  try {
    await deleteTeamSchedule(getDb(), sessionActor(user), teamId, id);
  } catch (error) {
    refusedPage(error);
  }
  invalidatePublicContext();
  refresh(teamId);
  redirect(tabPath(teamId));
}
