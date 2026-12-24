import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Database } from "@/db/client";
import { eventType, membership, team } from "@/db/schema";
import { apiBookingTarget } from "@/features/api/server/booking-create";
import type { Question } from "@/features/event-types/schemas";
import { durationsOf } from "@/features/event-types/server/service";
import type { TeamActor } from "@/features/teams/server/access";
import { publicLocationLabel } from "../location";
import { mayBookAnyTime } from "./any-time";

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
 * Every event type `apiBookingTarget` lets `actor` book, and no other: their own enabled personal types (a
 * managed copy is one), and the enabled types of the teams they are in (any team for an administrator in a
 * session), each kept only when `apiBookingTarget` resolves it. So the list can never offer what the booking
 * itself refuses, nor hide what it allows: a type of a team they run, or one they host.
 */
export async function bookableEventTypes(db: Database, actor: TeamActor, meetingServerName?: string | null): Promise<BookableType[]> {
  const own = await db
    .select({ id: eventType.id })
    .from(eventType)
    .where(and(eq(eventType.ownerUserId, actor.id), isNull(eventType.teamId), eq(eventType.enabled, true)))
    .orderBy(asc(eventType.position), asc(eventType.title), asc(eventType.id));
  const admin = actor.role === "admin" && !actor.viaApp;
  const teamIds = admin
    ? null
    : (await db.select({ teamId: membership.teamId }).from(membership).where(eq(membership.userId, actor.id))).map((r) => r.teamId);
  const ofTeams =
    teamIds && teamIds.length === 0
      ? []
      : await db
          .select({ id: eventType.id })
          .from(eventType)
          .innerJoin(team, eq(team.id, eventType.teamId))
          .where(and(isNotNull(eventType.teamId), eq(eventType.enabled, true), teamIds ? inArray(eventType.teamId, teamIds) : undefined))
          .orderBy(asc(team.name), asc(eventType.position), asc(eventType.title), asc(eventType.id));
  const listed: BookableType[] = [];
  for (const { id } of [...own, ...ofTeams]) {
    const target = await apiBookingTarget(db, actor, id);
    if (!target) continue;
    const et = target.eventType;
    listed.push({
      id: et.id,
      title: et.title,
      team: et.teamId ? (target.team?.name ?? target.displayName) : null,
      durations: durationsOf(et),
      splitName: et.splitName,
      questions: et.questions,
      locations: et.locations.map((l) => ({ kind: l.kind, label: publicLocationLabel(l, meetingServerName) })),
      maxGuests: et.seatsPerSlot ? 0 : et.maxGuests,
      anyTime: await mayBookAnyTime(db, et, actor),
    });
  }
  return listed;
}
