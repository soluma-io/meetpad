import { z } from "zod";
import type { Database } from "@/db/client";
import { eventTypeFormSchema } from "@/features/event-types/schemas";
import { hostsSchema, managedHostsSchema, SCHEDULING_TYPES } from "@/features/teams/schemas";
import { requireTeam, TeamError, type TeamActor } from "@/features/teams/server/access";
import {
  createTeamEventType,
  deleteTeamEventType,
  getTeamEventType,
  listTeamEventTypes,
  setHosts,
  setManaged,
  setTeamEventTypeEnabled,
  SlugClash,
  type TeamEventTypeView,
  updateTeamEventType,
} from "@/features/teams/server/event-types";
import { type ApiResult, bad, createForm, currentForm, eventTypeView, good, invalid, splitBody } from "./event-types";

/** Team event types through the REST API (API-009): the editor's schemas; writes need the team's "manage". */

/** The body of `POST /api/v1/teams/{id}/event-types`: the editor's fields and the kind of team event type. */
export const createTeamEventTypeInput = z.object({ schedulingType: z.enum(SCHEDULING_TYPES) });

/**
 * What a team event type adds to the personal view: its kind, its host settings and its hosts. A managed type's hosts
 * are its assigned members; `assigneeFilter` narrows "every team member" (null when none, and for the other kinds).
 * Whether the template takes members' addresses over is not shown: nothing outside the service sets it.
 */
export function teamEventTypeView(et: TeamEventTypeView) {
  return {
    // A team event type is booked through the team page, so the personal `url` stays null.
    ...eventTypeView(et, { appUrl: "", username: null }),
    teamId: et.teamId,
    schedulingType: et.schedulingType,
    assignAllTeamMembers: et.assignAllTeamMembers,
    assigneeFilter: et.schedulingType === "managed" ? (et.assigneeFilter ?? null) : null,
    rescheduleWithSameHost: et.rescheduleWithSameHost,
    allowSelectiveHosts: et.allowSelectiveHosts,
    roundRobinWindowDays: et.roundRobinWindowDays,
    roundRobinOrdering: et.roundRobinOrdering,
    roundRobinWeightsEnabled: et.roundRobinWeightsEnabled,
    roundRobinReset: et.roundRobinReset,
    roundRobinBasis: et.roundRobinBasis,
    roundRobinIncludeNoShows: et.roundRobinIncludeNoShows,
    roundRobinAdjustNewHosts: et.roundRobinAdjustNewHosts,
    roundRobinMaxLead: et.roundRobinMaxLead,
    hosts: et.hosts.map((h) => ({ userId: h.userId, name: h.name, email: h.email, isFixed: h.isFixed, weight: h.weight, priority: h.priority, scheduleId: h.scheduleId, groupId: h.groupId })),
    // Set only where a private team hides the other hosts from a member.
    ...(et.otherHostCount !== undefined && { otherHostCount: et.otherHostCount }),
  };
}

function teamFailure(error: unknown): ApiResult<never> {
  if (!(error instanceof TeamError)) throw error;
  switch (error.code) {
    case "NOT_FOUND":
      return bad("not_found", "No such team or event type.");
    case "FORBIDDEN":
      if (error.detail === "has_upcoming_bookings") return bad("conflict", "This event type has upcoming bookings. Cancel them or turn it off instead.");
      return bad("forbidden", "Your role in this team doesn't allow that.");
    case "SLUG_TAKEN":
      if (error instanceof SlugClash) {
        return bad(
          "conflict",
          "A member already has an event type at this event type's address.",
          error.clashes.map((c) => ({ path: `hosts.${c.userId}`, issue: `Already has an event type at /${c.slug}` })),
        );
      }
      return bad("conflict", "The team already has an event type with that slug.");
    case "NOT_A_HOST":
      return bad("validation_failed", "Hosts must be members of the team.", [{ path: "hosts", issue: "Not a member of the team" }]);
    case "NOT_TEAM_SCHEDULE":
      return bad("validation_failed", "Invalid body.", [{ path: "scheduleId", issue: "Not one of the team's schedules" }]);
    case "MANAGED_SCHEDULE":
      return bad("validation_failed", "Invalid body.", [{ path: "scheduleId", issue: "A managed event type can't use a team schedule: each member's copy keeps their own hours." }]);
    default:
      throw error;
  }
}

async function guarded<T>(run: () => Promise<ApiResult<T>>): Promise<ApiResult<T>> {
  try {
    return await run();
  } catch (error) {
    return teamFailure(error);
  }
}

/** A write: the caller must run the team before anything about the body is said. */
async function writing<T>(
  db: Database,
  actor: TeamActor,
  teamId: string,
  run: () => Promise<ApiResult<T>>,
): Promise<ApiResult<T>> {
  return guarded(async () => {
    await requireTeam(db, actor, teamId, "manage");
    return run();
  });
}

export async function listApiTeamEventTypes(
  db: Database,
  actor: TeamActor,
  teamId: string,
): Promise<ApiResult<ReturnType<typeof teamEventTypeView>[]>> {
  return guarded(async () => good((await listTeamEventTypes(db, actor, teamId)).map(teamEventTypeView)));
}

/** From the member-level list, so a private team's other hosts stay hidden (not from `getTeamEventType`, which needs "manage"). */
export async function getApiTeamEventType(db: Database, actor: TeamActor, teamId: string, id: string) {
  return guarded(async () => {
    const found = (await listTeamEventTypes(db, actor, teamId)).find((v) => v.id === id);
    return found ? good(teamEventTypeView(found)) : bad("not_found", "No such team or event type.");
  });
}

/** What a manager sees after a write: every host. */
async function managerView(db: Database, actor: TeamActor, teamId: string, id: string) {
  return good(teamEventTypeView(await getTeamEventType(db, actor, teamId, id)));
}

export async function createApiTeamEventType(db: Database, actor: TeamActor, teamId: string, body: unknown) {
  const split = splitBody(body);
  if (!split.ok) return split;
  const { schedulingType: kind, ...form } = split.data.form;
  const type = createTeamEventTypeInput.safeParse({ schedulingType: kind });
  if (!type.success) return invalid(type.error);
  const parsed = createForm(form);
  if (!parsed.success) return invalid(parsed.error);
  return writing(db, actor, teamId, async () => {
    const id = await createTeamEventType(db, actor, teamId, type.data.schedulingType, parsed.data);
    if (split.data.enabled === false) await setTeamEventTypeEnabled(db, actor, teamId, id, false);
    return managerView(db, actor, teamId, id);
  });
}

export async function patchApiTeamEventType(
  db: Database,
  actor: TeamActor,
  teamId: string,
  id: string,
  body: unknown,
) {
  const split = splitBody(body);
  if (!split.ok) return split;
  return writing(db, actor, teamId, async () => {
    const current = await getTeamEventType(db, actor, teamId, id);
    const parsed = eventTypeFormSchema.safeParse({ ...currentForm(current), ...split.data.form });
    if (!parsed.success) return invalid(parsed.error);
    await updateTeamEventType(db, actor, teamId, id, parsed.data);
    if (split.data.enabled !== undefined) await setTeamEventTypeEnabled(db, actor, teamId, id, split.data.enabled);
    return managerView(db, actor, teamId, id);
  });
}

export async function deleteApiTeamEventType(
  db: Database,
  actor: TeamActor,
  teamId: string,
  id: string,
  now: number,
) {
  return writing(db, actor, teamId, async () => {
    await deleteTeamEventType(db, actor, teamId, id, now);
    return good(null);
  });
}

/**
 * Collective and round-robin: the hosts and the distribution options. Managed: `hosts[].userId` are the members who get
 * a copy (their other host fields are ignored) and `assignAll` gives one to every member; the locked fields, the
 * assignee filter and the address take-over stay as stored, and a member already on the template's address is refused
 * (409, each one named) rather than taken over. With `assignAll`, such a member is left out instead, as when they join.
 * As many as the screens take: 50 hosts for collective and round robin, 200 members for managed (MAX_HOSTS,
 * MAX_ASSIGNEES); the larger is checked first, the kind's own once the event type is found.
 */
export async function putApiHosts(
  db: Database,
  actor: TeamActor,
  teamId: string,
  id: string,
  body: unknown,
  now: number,
) {
  const parsed = managedHostsSchema.safeParse(body);
  if (!parsed.success) return invalid(parsed.error);
  return writing(db, actor, teamId, async () => {
    const et = await getTeamEventType(db, actor, teamId, id);
    if (et.schedulingType === "managed") {
      const { hosts, assignAll } = parsed.data;
      await setManaged(db, actor, teamId, id, { lockedFields: et.lockedFields, assignees: hosts.map((h) => h.userId), assignAll, now });
    } else {
      const hosts = hostsSchema.safeParse(body);
      if (!hosts.success) return invalid(hosts.error);
      await setHosts(db, actor, teamId, id, { ...hosts.data, now });
    }
    return managerView(db, actor, teamId, id);
  });
}
