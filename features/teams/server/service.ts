import { and, asc, eq, gt, gte, inArray, sql } from "drizzle-orm";
import type { Database, Tx } from "@/db/client";
import type { AuditSource } from "@/features/audit/server/source";
import { teamAuditSource } from "@/features/audit/server/source";
import { booking, eventType, membership, team, teamInvitation, user } from "@/db/schema";
import { createTeamDefaultReminder } from "@/features/workflows/server/service";
import { overTrialInvites } from "@/features/hosted/server/invite-limit";
import { ensureDefaultSchedule } from "@/features/schedules/server/service";
import { actorLabel } from "@/features/audit/server/record";
import { newId } from "@/lib/ids";
import type { PeriodLimits } from "@/db/schema/scheduling";
import type { TeamForm } from "../schemas";
import { TeamError } from "./access";
import { type TeamActor, requireTeamFor } from "./actor";
import { hitAccountLimit } from "@/lib/auth/lockout";
import { closeAfterDelete, type DeletionPayments, deletionPaymentsFor, NOTHING_SETTLED, settleBeforeDelete } from "@/features/payments/server/deletion";
import { addToAssignAllEventTypes, detachCopies, lockTeamTypes } from "./event-types";
import { changedKeys, personLabel, recordTeamEvent } from "./audit";

/**
 * Teams, members and invitations (TEAM-001…003). Every function checks the caller: admins decide
 * what a team is and who is in it (`requireTeam` need "admin"), managers run how it works ("manage").
 */

export type TeamRow = typeof team.$inferSelect;
/** A person in the team, and whether they manage it. */
export type TeamMember = { userId: string; name: string; email: string; username: string | null; image: string | null; isManager: boolean };
export type TeamInvitationRow = typeof teamInvitation.$inferSelect;

export const INVITATION_TTL_MS = 14 * 24 * 3_600_000;
/** Anti-abuse (M4 review): invitations are emails sent from this instance's trusted sender. */
export const INVITE_LIMIT = { windowMs: 3_600_000, max: 30 };
export const MAX_PENDING_INVITATIONS = 100;

/** Team creation and invitations need a verified email (no relay for throwaway accounts). */
async function assertVerified(db: Database | Tx, userId: string) {
  const [row] = await db.select({ verified: user.emailVerified }).from(user).where(eq(user.id, userId));
  if (!row?.verified) throw new TeamError("EMAIL_NOT_VERIFIED");
}

const isUniqueViolation = (error: unknown) =>
  (error as { code?: string }).code === "23505" || (error as { cause?: { code?: string } }).cause?.code === "23505";

/**
 * Creates a team with no members (admins run teams without being in them). Only admins create
 * teams: the dashboard action and the API check the caller before calling this.
 */
export async function createTeam(db: Database, creatorId: string, input: TeamForm, source?: AuditSource): Promise<string> {
  await assertVerified(db, creatorId);
  const id = newId();
  try {
    await db.transaction(async (tx) => {
      await tx.insert(team).values({ id, ...input });
      // NTF-006/007: teams start with the 24-hour reminder for all their event types.
      await createTeamDefaultReminder(tx, creatorId, id);
      await recordTeamEvent(tx, source ?? { actor: { id: creatorId } }, "team.created", { id, name: input.name }, { slug: input.slug });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new TeamError("SLUG_TAKEN");
    throw error;
  }
  return id;
}

/** Name, URL, logo, colour and privacy (and limits): admins only. */
export async function updateTeam(db: Database, actor: TeamActor, teamId: string, input: TeamForm): Promise<void> {
  await requireTeamFor(db, actor, teamId, "admin");
  try {
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(team).where(eq(team.id, teamId)).for("update");
      if (!before) throw new TeamError("NOT_FOUND");
      await tx.update(team).set(input).where(eq(team.id, teamId));
      const keys = changedKeys(before, input);
      if (keys.length) await recordTeamEvent(tx, teamAuditSource(actor), "team.updated", { id: teamId, name: input.name }, { keys });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new TeamError("SLUG_TAKEN");
    throw error;
  }
}

/** TEAM-017: limits on each host across the team's event types, for the team's managers. */
export async function updateTeamLimits(
  db: Database,
  actor: TeamActor,
  teamId: string,
  input: { bookingLimits: PeriodLimits; durationLimits: PeriodLimits },
): Promise<void> {
  await requireTeamFor(db, actor, teamId, "manage");
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(team).where(eq(team.id, teamId)).for("update");
    if (!before) throw new TeamError("NOT_FOUND");
    const next = { bookingLimits: input.bookingLimits, durationLimits: input.durationLimits };
    await tx.update(team).set(next).where(eq(team.id, teamId));
    const keys = changedKeys(before, next);
    if (keys.length) await recordTeamEvent(tx, teamAuditSource(actor), "team.updated", { id: teamId, name: before.name }, { keys });
  });
}

/**
 * Admins only (TEAM-003). Refused while team event types have upcoming bookings (they'd cascade).
 * Members' managed copies are personal event types: they are detached and kept, bookings and all.
 * The team's event types are row-locked first, so a booking can't be added between check and delete.
 * The bookings that do go with them (past, cancelled, declined) have their money settled first
 * (`settleBeforeDelete`): refunds not decided yet, open checkouts, the bookers' refund notices.
 */
export async function deleteTeam(db: Database, actor: TeamActor, teamId: string, now: number, payments?: DeletionPayments): Promise<void> {
  await requireTeamFor(db, actor, teamId, "admin");
  const settled = await db.transaction(async (tx) => {
    // In id order, as every other path that locks several of a team's event types (lockTeamTypes).
    const types = await tx.select({ id: eventType.id }).from(eventType).where(eq(eventType.teamId, teamId)).orderBy(asc(eventType.id)).for("update");
    const ids = types.map((t) => t.id);
    let done = NOTHING_SETTLED;
    if (ids.length) {
      const [upcoming] = await tx
        .select({ id: booking.id })
        .from(booking)
        .where(and(inArray(booking.eventTypeId, ids), inArray(booking.status, ["accepted", "pending", "awaiting_payment"]), gte(booking.endAt, new Date(now))))
        .limit(1);
      if (upcoming) throw new TeamError("FORBIDDEN", "has_upcoming_bookings");
      await detachCopies(tx, inArray(eventType.parentId, ids));
      done = await settleBeforeDelete(tx, deletionPaymentsFor(db, payments), inArray(booking.eventTypeId, ids), now);
    }
    const [gone] = await tx.delete(team).where(eq(team.id, teamId)).returning({ name: team.name, slug: team.slug });
    if (gone) await recordTeamEvent(tx, teamAuditSource(actor), "team.deleted", { id: teamId, name: gone.name }, { slug: gone.slug });
    return done;
  });
  await closeAfterDelete(settled);
}

/** The teams the person is in, with whether they manage each. */
export async function listMyTeams(db: Database, userId: string): Promise<(TeamRow & { isManager: boolean })[]> {
  const rows = await db
    .select({ team, isManager: membership.isManager })
    .from(membership)
    .innerJoin(team, eq(team.id, membership.teamId))
    .where(eq(membership.userId, userId))
    .orderBy(asc(team.name));
  return rows.map((r) => ({ ...r.team, isManager: r.isManager }));
}

/** The team, for the people who run it: an admin (in the team or not) or one of its managers. */
export async function getTeam(
  db: Database,
  actor: TeamActor,
  teamId: string,
): Promise<TeamRow & { isManager: boolean; inTeam: boolean }> {
  const who = await requireTeamFor(db, actor, teamId, "manage");
  const [row] = await db.select().from(team).where(eq(team.id, teamId));
  if (!row) throw new TeamError("NOT_FOUND");
  const [mine] = await db
    .select({ isManager: membership.isManager })
    .from(membership)
    .where(and(eq(membership.teamId, teamId), eq(membership.userId, who.id)));
  const isManager = mine?.isManager ?? false;
  return { ...row, isManager, inTeam: Boolean(mine) };
}

/** Members, for the team's admins and managers. */
export async function listMembers(db: Database, actor: TeamActor, teamId: string): Promise<TeamMember[]> {
  await requireTeamFor(db, actor, teamId, "manage");
  return membersOf(db, teamId);
}

/** TEAM-021: whether the team hides its member list from people who don't run it. */
export async function isPrivateTeam(db: Database | Tx, teamId: string): Promise<boolean> {
  const [row] = await db.select({ isPrivate: team.isPrivate }).from(team).where(eq(team.id, teamId));
  return row?.isPrivate ?? false;
}

export async function membersOf(db: Database | Tx, teamId: string): Promise<TeamMember[]> {
  return db
    .select({ userId: user.id, name: user.name, email: user.email, username: user.username, image: user.image, isManager: membership.isManager })
    .from(membership)
    .innerJoin(user, eq(user.id, membership.userId))
    .where(eq(membership.teamId, teamId))
    .orderBy(asc(user.name));
}

/** Adds an existing account to the team at once (admins only). */
export async function addMember(
  db: Database,
  actor: TeamActor,
  teamId: string,
  userId: string,
  options: { isManager?: boolean } = {},
): Promise<void> {
  await requireTeamFor(db, actor, teamId, "admin");
  const [person] = await db.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, userId));
  if (!person) throw new TeamError("NOT_FOUND", "user");
  const isManager = Boolean(options.isManager);
  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ userId: membership.userId })
      .from(membership)
      .where(and(eq(membership.teamId, teamId), eq(membership.userId, userId)));
    if (existing) throw new TeamError("ALREADY_MEMBER");
    await joinTeam(tx, teamId, userId, { isManager });
    // A pending email invitation for them is used up.
    await tx.delete(teamInvitation).where(and(eq(teamInvitation.teamId, teamId), eq(teamInvitation.email, person.email.toLowerCase())));
    await recordTeamEvent(tx, teamAuditSource(actor), "team.member_added", { id: teamId }, { userId, label: actorLabel(person), isManager });
  });
  await ensureScheduleFor(db, userId);
}

/** Marks a team member as a manager of the team, or not (admins only; their own flag included). */
export async function setManager(
  db: Database,
  actor: TeamActor,
  teamId: string,
  userId: string,
  isManager: boolean,
): Promise<void> {
  await requireTeamFor(db, actor, teamId, "admin");
  await db.transaction(async (tx) => {
    const updated = await tx
      .update(membership)
      .set({ isManager })
      .where(and(eq(membership.teamId, teamId), eq(membership.userId, userId)))
      .returning({ userId: membership.userId });
    if (!updated.length) throw new TeamError("MEMBER_NOT_FOUND");
    await recordTeamEvent(tx, teamAuditSource(actor), "team.manager_changed", { id: teamId }, { userId, label: await personLabel(tx, userId), isManager });
  });
}

/** Pending invitations, for admins. */
export async function listInvitations(db: Database, actor: TeamActor, teamId: string): Promise<TeamInvitationRow[]> {
  await requireTeamFor(db, actor, teamId, "admin");
  return db.select().from(teamInvitation).where(eq(teamInvitation.teamId, teamId)).orderBy(asc(teamInvitation.createdAt));
}

/** What an invitation needs: the address. An invitation always joins as a team member. */
export type InviteInput = { email: string };

/**
 * TEAM-002: admins invite by email. Re-inviting refreshes the expiry. Returns what the invitation
 * email needs.
 */
export async function inviteMember(
  db: Database,
  actor: TeamActor,
  teamId: string,
  input: InviteInput,
  now: number,
): Promise<{ invitationId: string; teamName: string; inviterName: string }> {
  const id = actor.id;
  return createInvitation(db, actor, teamId, input, now, async () => {
    if (await hitAccountLimit(db, { key: `team-invite:${id}`, ...INVITE_LIMIT, now: new Date(now) })) throw new TeamError("RATE_LIMITED");
  });
}

/**
 * The shared core of inviting: the admin check, the pending cap, the member check and the upsert.
 * `beforeInsert` runs once the caller is known to be allowed to invite (rate limits go there, so
 * a person who cannot invite never uses up a limit).
 */
export async function createInvitation(
  db: Database,
  actor: TeamActor,
  teamId: string,
  input: InviteInput,
  now: number,
  beforeInsert?: () => Promise<void>,
): Promise<{ invitationId: string; teamName: string; inviterName: string }> {
  const { id: inviterId } = await requireTeamFor(db, actor, teamId, "admin");
  await assertVerified(db, inviterId);
  await beforeInsert?.();
  const pending = await db.$count(teamInvitation, eq(teamInvitation.teamId, teamId));
  if (pending >= MAX_PENDING_INVITATIONS) throw new TeamError("RATE_LIMITED");
  const email = input.email.toLowerCase();
  const [existing] = await db
    .select({ userId: membership.userId })
    .from(membership)
    .innerJoin(user, eq(user.id, membership.userId))
    .where(and(eq(membership.teamId, teamId), sql`lower(${user.email}) = ${email}`));
  if (existing) throw new TeamError("ALREADY_MEMBER");
  if (await overTrialInvites(db, [email], new Date(now))) throw new TeamError("RATE_LIMITED", "bulk");
  const row = await db.transaction(async (tx) => {
    const [made] = await tx
      .insert(teamInvitation)
      .values({ id: newId(), teamId, email, invitedBy: inviterId, expiresAt: new Date(now + INVITATION_TTL_MS) })
      .onConflictDoUpdate({
        target: [teamInvitation.teamId, teamInvitation.email],
        set: { invitedBy: inviterId, expiresAt: new Date(now + INVITATION_TTL_MS) },
      })
      .returning({ id: teamInvitation.id });
    await recordTeamEvent(tx, teamAuditSource(actor), "user.invited", { id: teamId }, { email, invitationId: made.id });
    return made;
  });
  const [[t], [inviter]] = await Promise.all([
    db.select({ name: team.name }).from(team).where(eq(team.id, teamId)),
    db.select({ name: user.name }).from(user).where(eq(user.id, inviterId)),
  ]);
  return { invitationId: row.id, teamName: t.name, inviterName: inviter.name };
}

export async function cancelInvitation(
  db: Database,
  actor: TeamActor,
  teamId: string,
  invitationId: string,
): Promise<void> {
  await requireTeamFor(db, actor, teamId, "admin");
  await db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(teamInvitation)
      .where(and(eq(teamInvitation.id, invitationId), eq(teamInvitation.teamId, teamId)))
      .returning({ id: teamInvitation.id, email: teamInvitation.email });
    if (!deleted) throw new TeamError("INVITATION_NOT_FOUND");
    await recordTeamEvent(tx, teamAuditSource(actor), "user.invitation_revoked", { id: teamId }, { email: deleted.email, invitationId: deleted.id });
  });
}

type Invitee = { id: string; email: string; emailVerified: boolean };

/**
 * Open invitations addressed to the signed-in user's email, with who sent them (if still around).
 * Every invitation joins as a team member.
 */
export async function listMyInvitations(db: Database, invitee: Invitee, now: number) {
  return db
    .select({
      id: teamInvitation.id,
      teamId: team.id,
      teamName: team.name,
      expiresAt: teamInvitation.expiresAt,
      inviterName: user.name,
    })
    .from(teamInvitation)
    .innerJoin(team, eq(team.id, teamInvitation.teamId))
    .leftJoin(user, eq(user.id, teamInvitation.invitedBy))
    .where(and(eq(teamInvitation.email, invitee.email.toLowerCase()), gt(teamInvitation.expiresAt, new Date(now))))
    .orderBy(asc(team.name));
}

async function ownInvitation(tx: Database | Tx, invitee: Invitee, invitationId: string, now: number) {
  const [row] = await tx
    .select()
    .from(teamInvitation)
    .where(and(eq(teamInvitation.id, invitationId), eq(teamInvitation.email, invitee.email.toLowerCase()), gt(teamInvitation.expiresAt, new Date(now))))
    .for("update");
  if (!row) throw new TeamError("INVITATION_NOT_FOUND");
  return row;
}

/** Only a verified owner of the invited address can accept: nobody can claim someone else's invite. */
export async function acceptInvitation(db: Database, invitee: Invitee, invitationId: string, now: number, source?: AuditSource): Promise<string> {
  if (!invitee.emailVerified) throw new TeamError("EMAIL_NOT_VERIFIED");
  const teamId = await db.transaction(async (tx) => {
    // The team's lock before the invitation's row, as an administrator's add (join, then the invitation) and a team's
    // deletion (its event types, then its invitations) take them: the other order could deadlock with those.
    const [seen] = await tx.select({ teamId: teamInvitation.teamId }).from(teamInvitation).where(eq(teamInvitation.id, invitationId));
    if (seen) await lockTeamTypes(tx, seen.teamId);
    const invite = await ownInvitation(tx, invitee, invitationId, now);
    await joinTeam(tx, invite.teamId, invitee.id);
    await tx.delete(teamInvitation).where(eq(teamInvitation.id, invite.id));
    await recordTeamEvent(tx, source ?? { actor: { id: invitee.id } }, "team.member_added", { id: invite.teamId }, {
      userId: invitee.id,
      label: await personLabel(tx, invitee.id),
      isManager: false,
      via: "invitation",
    });
    return invite.teamId;
  });
  await ensureScheduleFor(db, invitee.id);
  return teamId;
}

/**
 * Adds the membership; event types set to "assign all team members" take the new member on as host
 * at once. The team's lock (`lockTeamTypes`) comes first, before the membership row, as on every way in or out.
 */
export async function joinTeam(tx: Tx, teamId: string, userId: string, options: { isManager?: boolean } = {}): Promise<void> {
  await lockTeamTypes(tx, teamId);
  await tx.insert(membership).values({ teamId, userId, isManager: Boolean(options.isManager) }).onConflictDoNothing();
  await addToAssignAllEventTypes(tx, teamId, userId);
}

/** Team hosts use their default schedule; members who never opened Availability get one. */
export async function ensureScheduleFor(db: Database, userId: string) {
  const [row] = await db.select({ timeZone: user.timeZone }).from(user).where(eq(user.id, userId));
  await ensureDefaultSchedule(db, userId, row?.timeZone ?? "UTC");
}

export async function declineInvitation(db: Database, invitee: Invitee, invitationId: string, now: number): Promise<void> {
  await db.transaction(async (tx) => {
    const invite = await ownInvitation(tx, invitee, invitationId, now);
    await tx.delete(teamInvitation).where(eq(teamInvitation.id, invite.id));
  });
}
