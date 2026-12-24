import { and, asc, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "@/db/client";
import { eventType, eventTypeHost, membership, team, user } from "@/db/schema";
import type { Question } from "@/features/event-types/schemas";
import { durationsOf, loadEventTypeViews } from "@/features/event-types/server/service";
import type { TeamActor } from "@/features/teams/server/access";
import { publicLocationLabel } from "../location";

/** An event type the person may book for someone from Bookings' "+ Booking", with what its form asks. */
export type BookableType = {
  id: string;
  title: string;
  /** The team's name for a team event type; null for the person's own. */
  team: string | null;
  durations: number[];
  splitName: boolean;
  questions: Question[];
  locations: { kind: string; label: string }[];
  /** How many guests the type takes (none for a seated type). */
  maxGuests: number;
  /** Whether the person may book it outside the hosts' availability (BKG-017). */
  anyTime: boolean;
};

/**
 * Every event type `apiBookingTarget` lets `actor` book, and no other, read in one query whatever the number of
 * types (then their durations, locations and questions, in one go for all of them). Its rules, as SQL:
 * - their own enabled personal types (a managed copy is one), while their account is verified and not disabled;
 * - an enabled team type (not a managed template) of a team they may manage (any team for an administrator in a
 *   session, not through an app) or one they are in and host;
 * - and, as the booking page resolves a team type: with at least one host who is still a member, verified and not
 *   disabled, and no fixed host (every host of a collective type) who isn't.
 * A test holds the list to `apiBookingTarget`, type by type and role by role, so it can never offer what the
 * booking itself refuses, nor hide what it allows.
 *
 * Any time (`mayBookAnyTime`) follows from the same rules: the owner of a personal type, a host, or a team's
 * administrator or manager may book outside the hours, and nobody else is listed.
 */
export async function bookableEventTypes(db: Database, actor: TeamActor, meetingServerName?: string | null): Promise<BookableType[]> {
  const admin = actor.role === "admin" && !actor.viaApp;
  const owner = alias(user, "owner");
  const isManager = sql<boolean>`exists (select 1 from ${membership} where ${membership.teamId} = ${eventType.teamId} and ${membership.userId} = ${actor.id} and ${membership.isManager})`;
  const inTeam = sql<boolean>`exists (select 1 from ${membership} where ${membership.teamId} = ${eventType.teamId} and ${membership.userId} = ${actor.id})`;
  const hosts = sql<boolean>`exists (select 1 from ${eventTypeHost} where ${eventTypeHost.eventTypeId} = ${eventType.id} and ${eventTypeHost.userId} = ${actor.id})`;
  // A host the booking page can give bookings to: still in the team, verified, not disabled (`findPublicTeamEventType`).
  const hostOf = (usable: boolean) => sql`exists (
    select 1 from ${eventTypeHost}
    join ${user} on ${user.id} = ${eventTypeHost.userId}
    join ${membership} on ${membership.userId} = ${eventTypeHost.userId} and ${membership.teamId} = ${eventType.teamId}
    where ${eventTypeHost.eventTypeId} = ${eventType.id}
      and ${usable ? sql`${user.emailVerified} and ${user.disabledAt} is null` : sql`(not ${user.emailVerified} or ${user.disabledAt} is not null) and (${eventTypeHost.isFixed} or ${eventType.schedulingType} = 'collective')`}
  )`;
  const rows = await db
    .select({ et: eventType, teamName: team.name })
    .from(eventType)
    .leftJoin(team, eq(team.id, eventType.teamId))
    .leftJoin(owner, and(isNull(eventType.teamId), eq(owner.id, eventType.ownerUserId)))
    .where(
      and(
        eq(eventType.enabled, true),
        or(
          and(isNull(eventType.teamId), eq(eventType.ownerUserId, actor.id), eq(owner.emailVerified, true), isNull(owner.disabledAt)),
          and(
            isNotNull(eventType.teamId),
            ne(eventType.schedulingType, "managed"),
            admin ? undefined : or(isManager, and(inTeam, hosts)),
            hostOf(true),
            sql`not ${hostOf(false)}`,
          ),
        ),
      ),
    )
    .orderBy(sql`${eventType.teamId} is not null`, asc(team.name), asc(eventType.position), asc(eventType.title), asc(eventType.id));
  const views = await loadEventTypeViews(db, rows.map((r) => r.et));
  return views.map((et, i) => ({
    id: et.id,
    title: et.title,
    team: et.teamId ? rows[i].teamName : null,
    durations: durationsOf(et),
    splitName: et.splitName,
    questions: et.questions,
    locations: et.locations.map((l) => ({ kind: l.kind, label: publicLocationLabel(l, meetingServerName) })),
    maxGuests: et.seatsPerSlot ? 0 : et.maxGuests,
    // Everyone listed is the owner, a host, or someone who runs the team: `mayBookAnyTime` says yes to each.
    anyTime: true,
  }));
}
