import { and, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import type { Database, Tx } from "@/db/client";
import { booking, bookingHost, eventType, eventTypeHost, membership, user, workflow } from "@/db/schema";
import { ACTIVE, type BookingRow, deactivate, lockHosts } from "@/features/bookings/server/core";
import { refreshDisplay } from "@/features/bookings/server/host-data";
import { findReplacement, swapOrganizer } from "@/features/bookings/server/replacement";
import { withReason, SYSTEM_REASONS } from "@/features/bookings/event-name";
import { requireTeam, TeamError } from "./access";
import { type AuditSource, teamAuditSource } from "@/features/audit/server/source";
import { type TeamActor } from "./actor";
import { personLabel, recordTeamEvent } from "./audit";
import { detachCopies, lockTeamTypes } from "./event-types";

/**
 * Removing a member (TEAM-002, TEAM-003): admins only; a person may also leave on their own
 * (`leaveTeam`, TEAM-022), through the same steps. What they created for the team stays with the
 * team. The admin chooses what happens to the member's future bookings of team event types (one who
 * leaves gets `reassign`, the removal's default):
 *
 * - `cancel`: they are cancelled (attendees are emailed through the booking job);
 * - `reassign`: a round-robin booking goes to another pool host who is free then (picked like a
 *   new booking), a collective booking simply continues without them. When nobody is free, the
 *   booking is cancelled instead.
 *
 * Reassignment checks each candidate's schedule and bookings, not their external calendars (those
 * need network I/O, which never runs under the host locks).
 */

export type RemovalHooks = {
  onCancelled: (tx: Tx, row: BookingRow) => Promise<void>;
  onReassigned: (tx: Tx, row: BookingRow, fromUserId: string) => Promise<void>;
};

export type RemovalResult = { cancelled: number; reassigned: number };

async function futureTeamBookings(tx: Tx, teamId: string, userId: string, now: number) {
  return tx
    .select({ booking })
    .from(booking)
    .innerJoin(bookingHost, and(eq(bookingHost.bookingId, booking.id), eq(bookingHost.userId, userId), eq(bookingHost.active, true)))
    .innerJoin(eventType, eq(eventType.id, booking.eventTypeId))
    .where(and(eq(eventType.teamId, teamId), inArray(booking.status, [...ACTIVE]), gt(booking.endAt, new Date(now))))
    .orderBy(booking.startAt)
    .for("update", { of: booking });
}

async function cancelOne(tx: Tx, row: BookingRow, now: number, hooks: RemovalHooks) {
  await deactivate(tx, row.id);
  const [next] = await tx
    .update(booking)
    .set({ status: "cancelled", manageTokenSealed: null, cancelledBy: "host", cancellationReason: SYSTEM_REASONS.host_removed, wording: withReason(row.wording, "host_removed"), cancelledAt: new Date(now), sequence: row.sequence + 1 })
    .where(eq(booking.id, row.id))
    .returning();
  await hooks.onCancelled(tx, next);
}

/** No replacement is free: the leaver drops out and the next co-host becomes the organizer. */
async function dropHostPromote(tx: Tx, row: BookingRow, leaving: string, organizer: string): Promise<BookingRow> {
  await tx.delete(bookingHost).where(and(eq(bookingHost.bookingId, row.id), eq(bookingHost.userId, leaving)));
  const [next] = await tx.update(booking).set({ organizerId: organizer, sequence: row.sequence + 1 }).where(eq(booking.id, row.id)).returning();
  return next;
}

async function reassignOne(tx: Tx, row: BookingRow, leaving: string, actorId: string, now: number, hooks: RemovalHooks, source: AuditSource): Promise<boolean> {
  const hosts = await tx.select().from(bookingHost).where(eq(bookingHost.bookingId, row.id));
  const others = hosts.filter((h) => h.userId !== leaving);
  if (row.organizerId !== leaving) {
    // A round-robin group host leaves (TEAM-014): the next free host of the same group steps in.
    const [slot] = await tx
      .select({ groupId: eventTypeHost.groupId, isFixed: eventTypeHost.isFixed, schedulingType: eventType.schedulingType })
      .from(eventTypeHost)
      .innerJoin(eventType, eq(eventType.id, eventTypeHost.eventTypeId))
      .where(and(eq(eventTypeHost.eventTypeId, row.eventTypeId), eq(eventTypeHost.userId, leaving)));
    if (slot?.schedulingType === "round_robin" && !slot.isFixed) {
      const stepIn = await findReplacement(tx, row, { exclude: [leaving, ...others.map((o) => o.userId)], now, groupOf: slot.groupId ?? "" });
      if (stepIn) {
        const next = await swapOrganizer(tx, row, leaving, stepIn.userId, null, { kind: "member_removed", actorId, reason: null, source }, { keepOrganizer: true });
        if (next.status === "accepted") await hooks.onReassigned(tx, next, leaving);
        return true;
      }
    }
    // Otherwise (a collective co-host, or nobody free in the group) the meeting goes on with the others.
    await tx.delete(bookingHost).where(and(eq(bookingHost.bookingId, row.id), eq(bookingHost.userId, leaving)));
    return true;
  }
  const replacement = await findReplacement(tx, row, { exclude: [leaving], now });
  const organizer = replacement?.userId ?? (others.length ? others[0].userId : null);
  if (!organizer) return false;
  const next = replacement
    ? await swapOrganizer(tx, row, leaving, replacement.userId, `Reassigned after the previous host left the team. ${replacement.reason}`, { kind: "member_removed", actorId, reason: null, source })
    : await dropHostPromote(tx, row, leaving, organizer);
  // Pending requests just change hands: the new host finds them under "Unconfirmed" and the
  // attendee's request stands; confirmed meetings get emails and move calendars.
  if (next.status === "accepted") await hooks.onReassigned(tx, next, leaving);
  return true;
}

/**
 * What taking someone out of the team does, the same whoever asks: their future bookings of the team's
 * event types (reassigned or cancelled, as `futureBookings` says), their host rows, their own workflows on
 * the team's event types, their copies of its managed event types (kept as their own), then the membership.
 * The caller has checked who may ask, then taken the team's lock (`lockTeamTypes`: a save, a join or an attribute
 * change that would hand them a copy or a host row runs wholly before this or after it, and then finds them gone),
 * then locked the membership row.
 */
type TakeOut = { teamId: string; userId: string; by: string; futureBookings: "reassign" | "cancel"; now: number; source: AuditSource };

async function takeOut(tx: Tx, input: TakeOut, hooks: RemovalHooks): Promise<RemovalResult> {
  const result = await handOverBookings(tx, input, hooks);
  const teamTypes = tx.select({ id: eventType.id }).from(eventType).where(eq(eventType.teamId, input.teamId));
  await tx.delete(eventTypeHost).where(and(eq(eventTypeHost.userId, input.userId), inArray(eventTypeHost.eventTypeId, teamTypes)));
  // Their own workflows on the team's event types would keep mailing booking data to someone outside the team.
  await tx.delete(workflow).where(and(eq(workflow.ownerUserId, input.userId), inArray(workflow.eventTypeId, teamTypes)));
  // Their copies of managed event types stay as plain personal event types.
  await detachCopies(tx, and(eq(eventType.ownerUserId, input.userId), inArray(eventType.parentId, teamTypes)));
  await tx.delete(membership).where(and(eq(membership.teamId, input.teamId), eq(membership.userId, input.userId)));
  return result;
}

/** The person's future bookings of the team's event types, handed over or cancelled as `futureBookings` says. */
async function handOverBookings(tx: Tx, input: TakeOut, hooks: RemovalHooks): Promise<RemovalResult> {
  // Host locks before any booking row lock: the same order as booking and rescheduling, so a
  // concurrent reschedule can't deadlock with this, and no new booking for the leaver slips in.
  const teamHosts = await tx
    .select({ userId: eventTypeHost.userId })
    .from(eventTypeHost)
    .innerJoin(eventType, eq(eventType.id, eventTypeHost.eventTypeId))
    .where(eq(eventType.teamId, input.teamId));
  await lockHosts(tx, [input.userId, ...teamHosts.map((h) => h.userId)]);
  const result = { cancelled: 0, reassigned: 0 };
  for (const { booking: row } of await futureTeamBookings(tx, input.teamId, input.userId, input.now)) {
    // PAY-003: a booking still waiting for its payment is never handed over; it is released.
    const handOver = input.futureBookings === "reassign" && !(row.status === "awaiting_payment" && row.organizerId === input.userId);
    if (handOver && (await reassignOne(tx, row, input.userId, input.by, input.now, hooks, input.source))) result.reassigned += 1;
    else {
      await cancelOne(tx, row, input.now, hooks);
      result.cancelled += 1;
    }
  }
  return result;
}

export async function removeMember(
  db: Database,
  input: { actorId: TeamActor; teamId: string; userId: string; futureBookings: "reassign" | "cancel"; now: number },
  hooks: RemovalHooks,
): Promise<RemovalResult> {
  const actor = input.actorId;
  const source = teamAuditSource(actor);
  return refreshDisplay(db.transaction(async (tx) => {
    await requireTeam(tx, actor, input.teamId, "admin");
    await lockTeamTypes(tx, input.teamId);
    // The membership row is locked, so two removals of the same person can't both run.
    const [target] = await tx
      .select({ userId: membership.userId })
      .from(membership)
      .where(and(eq(membership.teamId, input.teamId), eq(membership.userId, input.userId)))
      .for("update");
    if (!target) throw new TeamError("MEMBER_NOT_FOUND");
    const result = await takeOut(tx, { teamId: input.teamId, userId: input.userId, by: actor.id, futureBookings: input.futureBookings, now: input.now, source }, hooks);
    await recordTeamEvent(tx, source, "team.member_removed", {
      id: input.teamId,
    }, {
      userId: input.userId,
      label: await personLabel(tx, input.userId),
      futureBookings: input.futureBookings,
      ...result,
    });
    return result;
  }));
}

/**
 * Leaving a team: a person takes themself out, through the same steps as a removal, with what a removal
 * does by default for their future bookings (`reassign`: each goes to another host who is free then,
 * else it is cancelled and its booker told). Anyone in the team may leave, except its last manager: a
 * team that has managers keeps one who can act (not disabled). NOT_FOUND for someone not in the team;
 * LAST_MANAGER for its last manager.
 *
 * Locks, in this order: the team's leave lock (an advisory lock, so two people leaving the same team go
 * one after the other and the second counts what the first left), the team's lock (`lockTeamTypes`, before the
 * membership rows, as a removal takes it; not in the preview, `rehearseLeave`), the leaver's own membership row (as a
 * removal locks it, so a removal and a leave of the same person can't both run), the other managers'
 * rows FOR SHARE (a concurrent demotion or removal of one of them waits, or is seen), then the hosts as
 * a removal takes them. Someone not in the team is refused before any lock.
 */
export async function leaveTeam(db: Database, input: { actor: TeamActor; teamId: string; now: number }, hooks: RemovalHooks): Promise<RemovalResult> {
  await mustBeIn(db, input.actor.id, input.teamId);
  const source = teamAuditSource(input.actor);
  return refreshDisplay(db.transaction(async (tx) => {
    await mayLeave(tx, input.actor.id, input.teamId, { lockTeam: true });
    const result = await takeOut(tx, { teamId: input.teamId, userId: input.actor.id, by: input.actor.id, futureBookings: "reassign", now: input.now, source }, hooks);
    await recordTeamEvent(tx, source, "team.member_left", { id: input.teamId }, { userId: input.actor.id, label: await personLabel(tx, input.actor.id), futureBookings: "reassign", ...result });
    return result;
  }));
}

/** Refuses, without taking a lock, someone who is not in the team. */
async function mustBeIn(db: Database | Tx, userId: string, teamId: string): Promise<void> {
  const [row] = await db.select({ userId: membership.userId }).from(membership).where(and(eq(membership.teamId, teamId), eq(membership.userId, userId)));
  if (!row) throw new TeamError("NOT_FOUND");
}

/** Under the locks named on `leaveTeam`: still in the team, and not its last manager who can act. */
async function mayLeave(tx: Tx, me: string, teamId: string, options: { lockTeam?: boolean } = {}): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`team-leave:${teamId}`}))`);
  if (options.lockTeam) await lockTeamTypes(tx, teamId);
  const [mine] = await tx
    .select({ isManager: membership.isManager })
    .from(membership)
    .where(and(eq(membership.teamId, teamId), eq(membership.userId, me)))
    .for("update");
  if (!mine) throw new TeamError("NOT_FOUND");
  if (!mine.isManager) return;
  const others = await tx
    .select({ userId: membership.userId })
    .from(membership)
    .innerJoin(user, eq(user.id, membership.userId))
    .where(and(eq(membership.teamId, teamId), eq(membership.isManager, true), ne(membership.userId, me), isNull(user.disabledAt)))
    .orderBy(membership.userId)
    .for("share", { of: membership });
  if (others.length === 0) throw new TeamError("LAST_MANAGER");
}

/** Rolls the preview's transaction back, carrying what it would have done. */
class Rehearsed extends Error {
  constructor(readonly result: RemovalResult) {
    super("rehearsed");
  }
}

/**
 * What leaving would do now, for the confirmation: the same checks and the same handling of the
 * person's future team bookings as `leaveTeam`, in a transaction that is rolled back, so nothing is
 * changed, no email or calendar job is queued and no audit row stays. It stops after the bookings (the
 * rest of leaving changes no count), and gives up rather than wait long behind a booking: LOCKED.
 * Its counts are those of this moment; leaving itself decides again. Refuses as `leaveTeam` does.
 */
export async function rehearseLeave(db: Database, input: { actor: TeamActor; teamId: string; now: number }): Promise<RemovalResult> {
  await mustBeIn(db, input.actor.id, input.teamId);
  const none = async () => {};
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local lock_timeout = '3s'`);
      await mayLeave(tx, input.actor.id, input.teamId);
      const counts = await handOverBookings(
        tx,
        { teamId: input.teamId, userId: input.actor.id, by: input.actor.id, futureBookings: "reassign", now: input.now, source: teamAuditSource(input.actor) },
        { onCancelled: none, onReassigned: none },
      );
      throw new Rehearsed(counts);
    });
  } catch (error) {
    if (error instanceof Rehearsed) return error.result;
    // 55P03: lock_not_available, the timeout above.
    if (error instanceof Error && (error as { code?: string }).code === "55P03") throw new TeamError("LOCKED");
    if (error instanceof Error && (error.cause as { code?: string } | undefined)?.code === "55P03") throw new TeamError("LOCKED");
    throw error;
  }
  throw new Error("unreachable");
}
