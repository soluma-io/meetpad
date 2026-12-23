import { and, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { eventType, membership, team } from "@/db/schema";
import type { TeamActor } from "./access";
import { isAdmin } from "./actor";

/**
 * A member's copy of a team's managed event type (TEAM-008) is the team's to remove: its owner may
 * turn it on or off and change what the template leaves open, but deleting or duplicating it is
 * for whoever runs the template, the team's managers and the server's admins (`requireTeam`'s
 * "manage"). A copy that left its template (`detachCopies`: unassigned with bookings, its owner
 * left the team, the team was deleted) has no parent any more and is the owner's own again.
 *
 * The templates of the given parents whose copies the actor may not delete or duplicate, with the
 * team's name for the reason shown beside the control. Empty for an admin (not through an app).
 */
export async function lockedCopies(db: DbOrTx, actor: TeamActor, parentIds: readonly (string | null)[]): Promise<Map<string, { team: string }>> {
  const ids = [...new Set(parentIds.filter((id): id is string => Boolean(id)))];
  const locked = new Map<string, { team: string }>();
  if (!ids.length || isAdmin(actor)) return locked;
  const templates = await db
    .select({ id: eventType.id, teamId: team.id, team: team.name })
    .from(eventType)
    .innerJoin(team, eq(team.id, eventType.teamId))
    .where(inArray(eventType.id, ids));
  if (!templates.length) return locked;
  const managed = await db
    .select({ teamId: membership.teamId })
    .from(membership)
    .where(
      and(
        eq(membership.userId, actor.id),
        eq(membership.isManager, true),
        inArray(membership.teamId, [...new Set(templates.map((t) => t.teamId))]),
      ),
    );
  const runs = new Set(managed.map((m) => m.teamId));
  for (const t of templates) if (!runs.has(t.teamId)) locked.set(t.id, { team: t.team });
  return locked;
}

/** One copy's lock (see `lockedCopies`); null when the actor may delete or duplicate it, or it is no copy. */
export async function copyLock(db: DbOrTx, actor: TeamActor, parentId: string | null): Promise<{ team: string } | null> {
  if (!parentId) return null;
  return (await lockedCopies(db, actor, [parentId])).get(parentId) ?? null;
}
