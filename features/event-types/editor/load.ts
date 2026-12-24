import "server-only";
import { cache } from "react";
import { getDb } from "@/db/client";
import { calendarName } from "@/features/calendars/components/display";
import { getEventTypeCalendars, listConnections } from "@/features/calendars/server/connections";
import { requestFeedName } from "@/features/calendars/server/feed-name";
import { paymentsAvailable } from "@/features/payments/server/config";
import { getSchedule, listSchedules } from "@/features/schedules/server/service";
import { getTeamSchedule, listTeamSchedules } from "@/features/schedules/server/team-schedules";
import { getProfile } from "@/features/settings/server/service";
import { TeamError } from "@/features/teams/server/access";
import { sessionActor } from "@/features/teams/server/actor";
import { getTeamEventType, managedParentOf } from "@/features/teams/server/event-types";
import { getTeam } from "@/features/teams/server/service";
import { requireUser } from "@/lib/auth/session";
import { getEnv } from "@/lib/env";
import { getEventType } from "../server/service";
import type { CalendarOption, ConnectionOption, ScheduleOption } from "./state";
import { organizationAppUrl } from "@/lib/tenant/origin";

/**
 * What the editor needs, loaded once per request: the layout, the section page and the sidebar's
 * slot all ask, and `cache` answers them from one load. Null when this person can't edit it.
 */
export const loadPersonalEditor = cache(async (id: string) => {
  const user = await requireUser();
  const db = getDb();
  const et = await getEventType(db, user.id, id);
  if (!et) return null;
  const [summaries, connections, feedName, calendarSettings, parent, payments, profile] = await Promise.all([
    listSchedules(db, user.id),
    listConnections(db, user.id, getEnv()),
    requestFeedName(),
    getEventTypeCalendars(db, id),
    et.parentId ? managedParentOf(db, et.parentId) : null,
    paymentsAvailable(db, getEnv()),
    getProfile(db, user.id),
  ]);
  const schedules: ScheduleOption[] = (await Promise.all(summaries.map((s) => getSchedule(db, user.id, s.id))))
    .filter((s) => s !== null)
    .map((s) => ({ id: s.id, name: s.name, isDefault: s.isDefault, timeZone: s.timeZone, rules: s.rules }));
  const calendars: CalendarOption[] = connections.flatMap((c) =>
    c.calendars.map((cal) => ({ id: cal.id, name: calendarName(feedName, cal.name), account: c.label, readOnly: cal.readOnly })),
  );
  const accounts: ConnectionOption[] = connections.map((c) => ({ id: c.id, provider: c.provider, providerName: c.providerName, label: c.label, invalid: c.invalid }));
  return {
    user,
    et,
    schedules,
    calendars,
    connections: accounts,
    calendarSettings,
    parent,
    payments,
    hostName: profile?.name ?? user.name,
    weekStart: profile?.weekStart ?? 1,
    profileUrl: `${await organizationAppUrl()}/${user.username ?? "username"}`,
  };
});

export type PersonalEditor = NonNullable<Awaited<ReturnType<typeof loadPersonalEditor>>>;

/** A team's event type, for an admin or one of the team's managers; null for anyone else. */
export const loadTeamEditor = cache(async (teamId: string, id: string) => {
  const user = await requireUser();
  const db = getDb();
  const actor = sessionActor(user);
  try {
    const { isManager: _manager, inTeam: _in, ...team } = await getTeam(db, actor, teamId);
    const et = await getTeamEventType(db, actor, teamId, id);
    const managed = et.schedulingType === "managed";
    const [payments, profile, summaries] = await Promise.all([
      paymentsAvailable(db, getEnv()),
      getProfile(db, user.id),
      // A managed template takes none (its copies keep each member's own hours): nothing to offer.
      managed ? [] : listTeamSchedules(db, actor, teamId),
    ]);
    // A schedule deleted since the list is left out, not the editor.
    const found = await Promise.all(
      summaries.map((s) => getTeamSchedule(db, actor, teamId, s.id).catch((e: unknown) => (e instanceof TeamError && e.code === "NOT_FOUND" ? null : Promise.reject(e)))),
    );
    const schedules: ScheduleOption[] = found.filter((s) => s !== null).map((s) => ({
      id: s.id,
      name: s.name,
      isDefault: false,
      timeZone: s.timeZone,
      rules: s.rules,
      href: `/teams/${teamId}/schedules/${s.id}`,
    }));
    return {
      user,
      team,
      et,
      schedules,
      managed,
      payments,
      weekStart: profile?.weekStart ?? 1,
      profileUrl: `${await organizationAppUrl()}/team/${team.slug}`,
    };
  } catch (error) {
    // NOT_FOUND and FORBIDDEN both draw the 404 page.
    if (error instanceof TeamError && (error.code === "NOT_FOUND" || error.code === "FORBIDDEN")) return null;
    throw error;
  }
});

export type TeamEditor = NonNullable<Awaited<ReturnType<typeof loadTeamEditor>>>;
