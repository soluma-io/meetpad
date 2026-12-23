import { and, asc, eq, isNull } from "drizzle-orm";
import type { Database } from "@/db/client";
import { membership, team, user } from "@/db/schema";
import { TeamError } from "./access";
import type { TeamActor } from "./actor";
import { listPublicTeamEventTypes } from "./event-types";

/**
 * What a team member who does not manage the team sees of it (TEAM-022): read only, and only what the
 * team already shows the world, plus who is in it. Nothing here selects an email address, a count, a
 * setting, availability, a routing form, a workflow or an attribute: what a member may not see never
 * leaves the server.
 */

/** A team the person is in, for their Teams list. */
export type MemberTeamRow = { id: string; name: string; slug: string; logoUrl: string | null };

/** The person's place in a team: "manager", "member", or null when they are not in it. */
export async function teamRoleOf(db: Database, userId: string, teamId: string): Promise<"manager" | "member" | null> {
  const [row] = await db
    .select({ isManager: membership.isManager })
    .from(membership)
    .where(and(eq(membership.teamId, teamId), eq(membership.userId, userId)));
  return row ? (row.isManager ? "manager" : "member") : null;
}

/** One person on a member's view of the team: no email, no username. */
export type MemberViewPerson = { userId: string; name: string; image: string | null; isManager: boolean };
export type MemberViewEventType = { id: string; title: string; slug: string; durationMinutes: number };

export type MemberTeamView = {
  team: MemberTeamRow & { isPrivate: boolean };
  /** Whether the viewer manages the team (then the page is the manager's, not this one). */
  isManager: boolean;
  /**
   * Who is in the team, by name, managers first. In a private team (TEAM-021) only the viewer:
   * the team hides who is in it, from its own members too. Disabled accounts are left out, as the
   * booking pages leave them out.
   */
  people: MemberViewPerson[];
  /** The event types the team's public page lists (on, not hidden, not a managed template), each with its public address. */
  eventTypes: MemberViewEventType[];
};

/**
 * The team as its member sees it. NOT_FOUND for anyone not in the team, admins included: an admin
 * who is not in a team opens the manager's page, never this one.
 */
export async function getMemberTeamView(db: Database, actor: TeamActor, teamId: string): Promise<MemberTeamView> {
  const [row] = await db
    .select({ id: team.id, name: team.name, slug: team.slug, logoUrl: team.logoUrl, isPrivate: team.isPrivate, isManager: membership.isManager })
    .from(membership)
    .innerJoin(team, eq(team.id, membership.teamId))
    .where(and(eq(membership.teamId, teamId), eq(membership.userId, actor.id)));
  if (!row) throw new TeamError("NOT_FOUND");
  const { isManager, ...teamRow } = row;
  const people = await db
    .select({ userId: user.id, name: user.name, image: user.image, isManager: membership.isManager })
    .from(membership)
    .innerJoin(user, eq(user.id, membership.userId))
    .where(and(eq(membership.teamId, teamId), isNull(user.disabledAt), ...(row.isPrivate ? [eq(membership.userId, actor.id)] : [])))
    .orderBy(asc(user.name));
  const types = await listPublicTeamEventTypes(db, teamId);
  return {
    team: teamRow,
    isManager,
    people: [...people.filter((p) => p.isManager), ...people.filter((p) => !p.isManager)],
    eventTypes: types.map((t) => ({ id: t.id, title: t.title, slug: t.slug, durationMinutes: t.durationMinutes })),
  };
}
