import { and, asc, eq, isNull } from "drizzle-orm";
import type { Database } from "@/db/client";
import { routingForm } from "@/db/schema";
import { allQueries } from "@/db/all-queries";
import { type TeamActor, requireTeamFor } from "@/features/teams/server/actor";
import { membersOf } from "@/features/teams/server/service";

export type ReportOption = { id: string; name: string };

/** The choices a report sheet offers beside the event types its page already lists. */
export type ReportChoices = { members: ReportOption[]; forms: ReportOption[] };

/**
 * The members and routing forms a report of this scope may narrow to: no team = the person's own forms; a
 * team = its members and forms, for whom `/api/insights` lets in (its managers, server admins), checked here too.
 */
export async function reportChoices(db: Database, actor: TeamActor, teamId: string | null): Promise<ReportChoices> {
  if (!teamId) {
    const forms = await db
      .select({ id: routingForm.id, name: routingForm.name })
      .from(routingForm)
      .where(and(eq(routingForm.ownerUserId, actor.id), isNull(routingForm.teamId)))
      .orderBy(asc(routingForm.name), asc(routingForm.id));
    return { members: [], forms };
  }
  await requireTeamFor(db, actor, teamId, "manage");
  const [members, forms] = await allQueries(db, [
    () => membersOf(db, teamId),
    () =>
      db
        .select({ id: routingForm.id, name: routingForm.name })
        .from(routingForm)
        .where(eq(routingForm.teamId, teamId))
        .orderBy(asc(routingForm.name), asc(routingForm.id)),
  ]);
  return { members: members.map((m) => ({ id: m.userId, name: m.name })).toSorted((a, b) => a.name.localeCompare(b.name)), forms };
}
