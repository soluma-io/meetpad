import { and, asc, eq, gt, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { allQueries } from "@/db/all-queries";
import type { Database, DbOrTx } from "@/db/client";
import { membership, outOfOffice, type OutOfOfficeRow, team, user } from "@/db/schema";
import { type AuditAction, recordAudit } from "@/features/audit/server/record";
import { type AuditSource, sourceFields } from "@/features/audit/server/source";
import { invalidateHostDisplayCache } from "@/features/bookings/server/host-data";
import { emitOooCreated } from "@/features/webhooks/server/emit-ooo";
import { newId } from "@/lib/ids";
import { enqueue } from "@/lib/jobs/enqueue";
import { errorSummary, logger } from "@/lib/logger";
import { addDays, formatDate, localDateOf, parseDate, wallToUtc } from "@/lib/availability/tz";
import type { Interval } from "@/lib/availability/types";
import { entryDays } from "../days";
import { holidayIntervalsFor } from "./holidays";
import type { OooForm } from "../schemas";

/**
 * Out of office (AVL-009). Entries are stored as instants, computed from the local dates in the
 * subject's profile time zone when they are saved (ADR-0010). The loader turns them into the
 * engine's `ooo` intervals, so personal, collective and round-robin targets all honour them.
 */

export type OooErrorCode = "NOT_FOUND" | "FORBIDDEN" | "OVERLAPS" | "BAD_FORWARD" | "IN_PAST";

export class OooError extends Error {
  constructor(
    public readonly code: OooErrorCode,
    /** IN_PAST: the date that is already over. */
    public readonly field?: "startDate" | "endDate",
  ) {
    super(code);
    this.name = "OooError";
  }
}

/** When a save is made: the time now, and whether the entry's first day may be one already over. */
export type OooClock = {
  now: number;
  /**
   * The API's: an absence recorded late, or copied from another system, began before today, and its
   * first day may be corrected to another past day. The pages start today or later, and keep a begun
   * entry's first day only as it is.
   */
  pastStart?: boolean;
};

export type OutOfOfficeView = OutOfOfficeRow & { forwardToName: string | null; createdByName: string | null };

/** Teams both people belong to, with whether the first one manages each. */
async function sharedTeams(db: DbOrTx, actorId: string, subjectId: string) {
  const mine = await db.select({ teamId: membership.teamId, isManager: membership.isManager }).from(membership).where(eq(membership.userId, actorId));
  if (!mine.length) return [];
  const theirs = await db
    .select({ teamId: membership.teamId })
    .from(membership)
    .where(and(eq(membership.userId, subjectId), inArray(membership.teamId, mine.map((m) => m.teamId))));
  const shared = new Set(theirs.map((t) => t.teamId));
  return mine.filter((m) => shared.has(m.teamId));
}

/**
 * Yourself, or a member of a team you manage. Being a server admin gives no say over someone
 * else's out of office. Strangers get NOT_FOUND, fellow team members FORBIDDEN.
 */
async function requireManage(db: DbOrTx, actorId: string, subjectId: string): Promise<void> {
  if (actorId === subjectId) return;
  const shared = await sharedTeams(db, actorId, subjectId);
  if (!shared.length) throw new OooError("NOT_FOUND");
  if (!shared.some((m) => m.isManager)) throw new OooError("FORBIDDEN");
}

/**
 * Of `subjectIds`, the people whose time off `actorId` may add, change and remove: `requireManage`'s
 * rule for many at once (themself, and everyone in a team they manage), so a screen draws the control
 * exactly where the service would let it act. Being a server admin adds no one.
 */
export async function timeOffManageable(db: DbOrTx, actorId: string, subjectIds: readonly string[]): Promise<Set<string>> {
  const allowed = new Set(subjectIds.filter((id) => id === actorId));
  const others = subjectIds.filter((id) => id !== actorId);
  if (!others.length) return allowed;
  const managed = await db.select({ teamId: membership.teamId }).from(membership).where(and(eq(membership.userId, actorId), eq(membership.isManager, true)));
  if (!managed.length) return allowed;
  const rows = await db
    .selectDistinct({ userId: membership.userId })
    .from(membership)
    .where(and(inArray(membership.teamId, managed.map((m) => m.teamId)), inArray(membership.userId, others)));
  for (const row of rows) allowed.add(row.userId);
  return allowed;
}

/** A person's name and profile time zone, after `requireManage`: whose time off a screen shows. */
export async function timeOffSubject(db: DbOrTx, actorId: string, subjectId: string): Promise<{ id: string; name: string; timeZone: string }> {
  await requireManage(db, actorId, subjectId);
  const [row] = await db.select({ id: user.id, name: user.name, timeZone: user.timeZone }).from(user).where(eq(user.id, subjectId));
  if (!row) throw new OooError("NOT_FOUND");
  return row;
}

async function subjectZone(db: DbOrTx, subjectId: string): Promise<string> {
  const [row] = await db.select({ timeZone: user.timeZone }).from(user).where(eq(user.id, subjectId));
  if (!row) throw new OooError("NOT_FOUND");
  return row.timeZone;
}

/** `[startDate 00:00, endDate+1 00:00)` in the subject's time zone. */
function toInterval(input: OooForm, timeZone: string): Interval {
  return {
    start: wallToUtc(parseDate(input.startDate), 0, timeZone),
    end: wallToUtc(addDays(parseDate(input.endDate), 1), 0, timeZone),
  };
}

/** The subject's today, `YYYY-MM-DD` in their profile time zone. */
const todayIn = (timeZone: string, now: number): string => formatDate(localDateOf(now, timeZone));

/**
 * Days already over, in the subject's own time zone: no entry may end before today (an ended entry is
 * in no list and blocks nothing), nor start before today unless `pastStart` allows it (the API). An
 * edit may send back the days the entry already has: one that has begun keeps its first day, one that
 * has ended its last (a change to its note alone still saves), and either may otherwise only move to
 * today or later (the first day, without `pastStart`).
 */
function requireNotPast(input: OooForm, today: string, allowed: { pastStart?: boolean; saved?: { startDate: string; endDate: string } }): void {
  if (input.startDate < today && !allowed.pastStart && input.startDate !== allowed.saved?.startDate) throw new OooError("IN_PAST", "startDate");
  if (input.endDate < today && input.endDate !== allowed.saved?.endDate) throw new OooError("IN_PAST", "endDate");
}

/**
 * Serializes the saves of one person's entries, so two saves at once can't both pass the overlap check:
 * a create or an update takes it first in its transaction, before reading for overlaps, and holds it to
 * the commit. Lock order: this lock, then the person's out_of_office rows, then the audit row. Each
 * transaction takes it for one person only and nothing takes it later in a transaction, so no two
 * saves wait on each other in a cycle. Deletes don't take it: removing an entry can't make an overlap.
 * An advisory lock needs no grant and reads no rows, so it is the same for the app role under
 * row-level security; user ids are unique across organizations, and a hash collision only makes
 * two people's saves wait for each other.
 */
export async function lockTimeOff(tx: DbOrTx, userId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`meetpad:out-of-office:${userId}`}))`);
}

/**
 * The teams whose people the subject sees, so may send people to: theirs, less a private team they only belong
 * to (TEAM-021 hides its people from its own members). Seen by someone else (`viewerId`, a manager marking a
 * member's time off), only those of them the viewer runs: a manager never sees, nor may probe, the member's other
 * teams.
 */
async function coverTeams(db: DbOrTx, subjectId: string, viewerId: string = subjectId): Promise<string[]> {
  const rows = await db
    .select({ teamId: membership.teamId, isManager: membership.isManager, isPrivate: team.isPrivate })
    .from(membership)
    .innerJoin(team, eq(team.id, membership.teamId))
    .where(eq(membership.userId, subjectId));
  const teams = rows.filter((r) => r.isManager || !r.isPrivate).map((r) => r.teamId);
  if (viewerId === subjectId || !teams.length) return teams;
  const run = await db
    .select({ teamId: membership.teamId })
    .from(membership)
    .where(and(eq(membership.userId, viewerId), eq(membership.isManager, true), inArray(membership.teamId, teams)));
  return run.map((m) => m.teamId);
}

/**
 * Whether `targetId` may cover for the subject, as `viewerId` sees it: the picker's rule (`forwardCandidates`), so
 * the sheet offers exactly whom the server takes and the booking page names only someone the host could still pick.
 * Someone else, in a team the subject shares with them, who is not disabled.
 */
export async function mayCover(db: DbOrTx, subjectId: string, targetId: string, viewerId: string = subjectId): Promise<boolean> {
  if (targetId === subjectId) return false;
  const teams = await coverTeams(db, subjectId, viewerId);
  if (!teams.length) return false;
  const [found] = await db
    .select({ id: user.id })
    .from(membership)
    .innerJoin(user, eq(user.id, membership.userId))
    .where(and(eq(membership.userId, targetId), inArray(membership.teamId, teams), isNull(user.disabledAt)))
    .limit(1);
  return Boolean(found);
}

/**
 * Who the booking page may send people to (`mayCover`), checked on every save that names someone, as a teammate
 * who left the team is: the sheet shows the name with the refusal. One refusal for every reason, so the answer
 * never says whether a stranger exists or shares a team with anyone.
 */
async function requireForwardTarget(db: DbOrTx, subjectId: string, targetId: string | null, viewerId: string): Promise<void> {
  if (targetId === null) return;
  if (!(await mayCover(db, subjectId, targetId, viewerId))) throw new OooError("BAD_FORWARD");
}

async function requireNoOverlap(db: DbOrTx, subjectId: string, span: Interval, exceptId?: string): Promise<void> {
  const clash = await db
    .select({ id: outOfOffice.id })
    .from(outOfOffice)
    .where(
      and(
        eq(outOfOffice.userId, subjectId),
        lt(outOfOffice.startAt, new Date(span.end)),
        gt(outOfOffice.endAt, new Date(span.start)),
        ...(exceptId ? [ne(outOfOffice.id, exceptId)] : []),
      ),
    );
  if (clash.length) throw new OooError("OVERLAPS");
}

/**
 * ADM-010: an entry made, changed or removed by someone other than its person (a team manager) is
 * in the audit log, in the same transaction. Notes are left out; the dates and the entry id are kept.
 */
async function recordForSomeoneElse(
  tx: DbOrTx,
  action: AuditAction,
  actorId: string,
  entry: { id: string; userId: string; startAt: Date; endAt: Date },
  source: AuditSource | undefined,
): Promise<void> {
  if (actorId === entry.userId) return;
  const [person] = await tx.select({ email: user.email }).from(user).where(eq(user.id, entry.userId));
  const from = source ?? { actor: { id: actorId } };
  await recordAudit(tx, {
    action,
    ...sourceFields(from),
    target: { type: "user", id: entry.userId, label: person?.email ?? null },
    data: { oooId: entry.id, startAt: entry.startAt.toISOString(), endAt: entry.endAt.toISOString(), ...(from.viaApp && { viaApp: true }) },
  });
}

/** Entries that have not ended yet, soonest first. */
export async function listOoo(db: Database, actorId: string, subjectId: string, now: number): Promise<OutOfOfficeView[]> {
  await requireManage(db, actorId, subjectId);
  const forward = alias(user, "forward_user");
  const creator = alias(user, "creator_user");
  const rows = await db
    .select({ entry: outOfOffice, forwardToName: forward.name, createdByName: creator.name })
    .from(outOfOffice)
    .leftJoin(forward, eq(forward.id, outOfOffice.forwardToUserId))
    .leftJoin(creator, eq(creator.id, outOfOffice.createdById))
    .where(and(eq(outOfOffice.userId, subjectId), gt(outOfOffice.endAt, new Date(now))))
    .orderBy(asc(outOfOffice.startAt));
  return rows.map((r) => ({ ...r.entry, forwardToName: r.forwardToName, createdByName: r.createdByName }));
}

export type CreateOooDeps = { enqueueDelivery?: (deliveryId: string) => Promise<void> };

const enqueueDeliveryJob = async (deliveryId: string): Promise<void> => {
  await enqueue("webhookDeliver", { deliveryId });
};

export async function createOoo(
  db: Database,
  actorId: string,
  subjectId: string,
  input: OooForm,
  clock: OooClock,
  deps: CreateOooDeps = {},
  source?: AuditSource,
): Promise<string> {
  await requireManage(db, actorId, subjectId);
  const zone = await subjectZone(db, subjectId);
  requireNotPast(input, todayIn(zone, clock.now), { pastStart: clock.pastStart });
  const span = toInterval(input, zone);
  await requireForwardTarget(db, subjectId, input.forwardToUserId, actorId);
  const id = newId();
  // One transaction: the entry and its audit row are written together or not at all.
  await db.transaction(async (tx) => {
    await lockTimeOff(tx, subjectId);
    await requireNoOverlap(tx, subjectId, span);
    await tx.insert(outOfOffice).values({
      id,
      userId: subjectId,
      startAt: new Date(span.start),
      endAt: new Date(span.end),
      reason: input.reason,
      notes: input.notes,
      forwardToUserId: input.forwardToUserId,
      createdById: actorId === subjectId ? null : actorId,
    });
    await recordForSomeoneElse(tx, "ooo.created_by_admin", actorId, { id, userId: subjectId, startAt: new Date(span.start), endAt: new Date(span.end) }, source);
  });
  invalidateHostDisplayCache();
  // API-014: OOO_CREATED webhooks. A failing subscriber setup must never fail the entry itself.
  await emitOooCreated({ db, enqueue: deps.enqueueDelivery ?? enqueueDeliveryJob }, id).catch((error) =>
    logger.error("webhook.ooo_created_failed", { oooId: id, ...errorSummary(error) }),
  );
  return id;
}

async function findEntry(db: DbOrTx, actorId: string, id: string): Promise<OutOfOfficeRow> {
  const [row] = await db.select().from(outOfOffice).where(eq(outOfOffice.id, id));
  if (!row) throw new OooError("NOT_FOUND");
  await requireManage(db, actorId, row.userId);
  return row;
}

/**
 * Changes an entry. It may keep days already over that it has (`requireNotPast`). `keepCover`: the change does not
 * touch who the entry sends people to (an API PATCH without `forwardToUserId`): the stored cover is neither checked
 * again nor written, so a cover disabled since refuses nothing, and a cover changed meanwhile by another save stays.
 */
export async function updateOoo(
  db: Database,
  actorId: string,
  id: string,
  input: OooForm,
  clock: OooClock,
  source?: AuditSource,
  opts: { keepCover?: boolean } = {},
): Promise<void> {
  const row = await findEntry(db, actorId, id);
  const zone = await subjectZone(db, row.userId);
  // The cover the entry already has, sent back as it is, is checked by the person's own rule: a manager changing
  // the days keeps a teammate the member named from a team the manager doesn't run. Naming anyone else is the
  // actor's choice, from the people they are offered.
  const viewer = input.forwardToUserId === row.forwardToUserId ? row.userId : actorId;
  if (!opts.keepCover) await requireForwardTarget(db, row.userId, input.forwardToUserId, viewer);
  await db.transaction(async (tx) => {
    await lockTimeOff(tx, row.userId);
    // Read again under the lock: the days to keep are the ones stored now, not before another save.
    const [saved] = await tx.select({ startAt: outOfOffice.startAt, endAt: outOfOffice.endAt }).from(outOfOffice).where(eq(outOfOffice.id, id));
    if (!saved) throw new OooError("NOT_FOUND");
    const days = entryDays(saved, zone);
    requireNotPast(input, todayIn(zone, clock.now), { pastStart: clock.pastStart, saved: days });
    // A day sent back as it is keeps its stored instant: after the person moves to another time zone, a
    // change to the note alone neither shifts the entry nor brings an ended one back.
    const fresh = toInterval(input, zone);
    const span = {
      start: input.startDate === days.startDate ? saved.startAt.getTime() : fresh.start,
      end: input.endDate === days.endDate ? saved.endAt.getTime() : fresh.end,
    };
    await requireNoOverlap(tx, row.userId, span, id);
    // A delete takes no lock: one that lands after the read above leaves the UPDATE no row. Gone, as
    // above, and the rollback drops anything else this transaction would have written.
    const changed = await tx
      .update(outOfOffice)
      .set({
        startAt: new Date(span.start),
        endAt: new Date(span.end),
        reason: input.reason,
        notes: input.notes,
        ...(!opts.keepCover && { forwardToUserId: input.forwardToUserId }),
      })
      .where(eq(outOfOffice.id, id))
      .returning({ id: outOfOffice.id });
    if (!changed.length) throw new OooError("NOT_FOUND");
    await recordForSomeoneElse(tx, "ooo.updated_by_admin", actorId, { id, userId: row.userId, startAt: new Date(span.start), endAt: new Date(span.end) }, source);
  });
  invalidateHostDisplayCache();
}

export async function deleteOoo(db: Database, actorId: string, id: string, source?: AuditSource): Promise<void> {
  await findEntry(db, actorId, id);
  await db.transaction(async (tx) => {
    const [gone] = await tx.delete(outOfOffice).where(eq(outOfOffice.id, id)).returning();
    if (gone) await recordForSomeoneElse(tx, "ooo.deleted_by_admin", actorId, gone, source);
  });
  invalidateHostDisplayCache();
}

/** The user's OOO entries overlapping `window`, as engine intervals. */
export async function oooIntervals(db: DbOrTx, userId: string, window: Interval): Promise<Interval[]> {
  const rows = await db
    .select({ start: outOfOffice.startAt, end: outOfOffice.endAt })
    .from(outOfOffice)
    .where(and(eq(outOfOffice.userId, userId), lt(outOfOffice.startAt, new Date(window.end)), gt(outOfOffice.endAt, new Date(window.start))));
  return rows.map((r) => ({ start: r.start.getTime(), end: r.end.getTime() }));
}

/**
 * Everything that keeps the person from being booked as time off over `window`: their entries and their public
 * holidays (AVL-010), as the engine's `ooo` intervals, with nothing about why. The booking loader and the team's
 * availability grid both read it, so the grid shows a person away exactly where booking offers them no time.
 */
export async function timeOffIntervals(db: DbOrTx, userId: string, window: Interval): Promise<Interval[]> {
  const [entries, holidays] = await allQueries(db, [() => oooIntervals(db, userId, window), () => holidayIntervalsFor(db, userId, window)]);
  return [...entries, ...holidays];
}

/** The entry covering `at`, if any (the booking page's forwarding notice). */
export async function activeOooFor(db: DbOrTx, userId: string, at: number): Promise<OutOfOfficeRow | null> {
  const [row] = await db
    .select()
    .from(outOfOffice)
    .where(and(eq(outOfOffice.userId, userId), lt(outOfOffice.startAt, new Date(at + 1)), gt(outOfOffice.endAt, new Date(at))));
  return row ?? null;
}

/**
 * Teammates the subject may send people to while away: people who share a team with them whose people they
 * see (`coverTeams`) and are not disabled. Seen by someone else (`viewerId`, a manager marking a member's time off), only the people of the
 * teams the viewer runs and the subject is in: a manager never sees names from the member's other teams.
 */
export async function forwardCandidates(db: Database, subjectId: string, viewerId: string = subjectId): Promise<{ id: string; name: string }[]> {
  const teams = await coverTeams(db, subjectId, viewerId);
  if (!teams.length) return [];
  const rows = await db
    .selectDistinct({ id: user.id, name: user.name })
    .from(membership)
    .innerJoin(user, eq(user.id, membership.userId))
    .where(and(inArray(membership.teamId, teams), ne(membership.userId, subjectId), isNull(user.disabledAt)))
    .orderBy(asc(user.name));
  return rows;
}
