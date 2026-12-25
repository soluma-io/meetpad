import { and, asc, eq, gte, inArray, isNotNull, isNull, max, ne, sql } from "drizzle-orm";
import type { Database, Tx } from "@/db/client";
import type { AttributeFilter } from "@/db/schema/attributes";
import { booking, eventType, eventTypeHost, eventTypeHostGroup, membership, schedule, team, user } from "@/db/schema";
import { filterMatches } from "@/features/attributes/match";
import { loadCatalog, loadMemberAttributes } from "@/features/attributes/server/service";
import type { EventTypeForm } from "@/features/event-types/schemas";
import { columns, type EventTypeView, loadEventTypeViews, type PublicHost, writeEventTypeDetails } from "@/features/event-types/server/service";
import { closeAfterDelete, type DeletionPayments, deletionPaymentsFor, type Settled, settleBeforeDelete } from "@/features/payments/server/deletion";
import { newId } from "@/lib/ids";
import { logger } from "@/lib/logger";
import { lockedValues, takeoverSlug, templateForm } from "../managed";
import type { HostForm, HostsInput, SchedulingType, SlugClashItem } from "../schemas";
import { TeamError } from "./access";
import { type TeamActor, mayTeam, requireTeamFor } from "./actor";
import { mailTakeovers, type TakenOver } from "./takeover-mail";

export type { SlugClashItem, TakenOver };

/**
 * Team event types (TEAM-004…008). Admins and the team's managers manage them; hosts must be team members. Team event
 * types have no personal per-type schedule (each host's own schedule applies unless a common team
 * schedule is chosen, TEAM-016), no seats and no recurring
 * series — those stay personal-only in M4.
 */

export type HostRow = typeof eventTypeHost.$inferSelect;
export type TeamEventTypeView = EventTypeView & { hosts: (HostRow & { name: string; email: string })[]; otherHostCount?: number };

const ACTIVE = ["accepted", "pending", "awaiting_payment"] as const;

const isUniqueViolation = (error: unknown) =>
  (error as { code?: string }).code === "23505" || (error as { cause?: { code?: string } }).cause?.code === "23505";

/** Personal-only settings are switched off for team event types. */
export function teamSafe(input: EventTypeForm): EventTypeForm {
  return { ...input, seatsPerSlot: null, seatsShowAttendees: false, recurringFrequency: null, recurringMaxCount: null, linkOnly: false };
}

async function hostsOf(db: Database | Tx, ids: string[]) {
  if (!ids.length) return [];
  return db
    .select({ host: eventTypeHost, name: user.name, email: user.email })
    .from(eventTypeHost)
    .innerJoin(user, eq(user.id, eventTypeHost.userId))
    .where(inArray(eventTypeHost.eventTypeId, ids))
    .orderBy(asc(eventTypeHost.position));
}

async function withHosts(db: Database, views: EventTypeView[]): Promise<TeamEventTypeView[]> {
  const hosts = await hostsOf(db, views.map((v) => v.id));
  return views.map((v) => ({ ...v, hosts: hosts.filter((h) => h.host.eventTypeId === v.id).map((h) => ({ ...h.host, name: h.name, email: h.email })) }));
}

/**
 * A chosen schedule must be one of this team's own (TEAM-016). A managed template takes none: its copies are
 * personal event types that keep each member's own hours, so a team schedule on it would do nothing. `stored`:
 * the template's value now, kept when sent back unchanged (one set before this rule; it never had an effect).
 */
async function assertTeamSchedule(db: Database | Tx, teamId: string, scheduleId: string | null, kind: SchedulingType | null, stored?: string | null) {
  if (!scheduleId) return;
  if (kind === "managed") {
    if (scheduleId === stored) return;
    throw new TeamError("MANAGED_SCHEDULE");
  }
  const [row] = await db.select({ id: schedule.id }).from(schedule).where(and(eq(schedule.id, scheduleId), eq(schedule.teamId, teamId)));
  if (!row) throw new TeamError("NOT_TEAM_SCHEDULE");
}

/**
 * The team's event types. Admins and managers see them all; a team member sees the ones they host
 * (in a private team, TEAM-021, only their own host row and a count of the rest). Outsiders get
 * NOT_FOUND.
 */
export async function listTeamEventTypes(db: Database, actor: TeamActor, teamId: string): Promise<TeamEventTypeView[]> {
  const runs = await mayTeam(db, actor, teamId, "manage");
  const me = actor.id;
  if (!runs) {
    const [inTeam] = await db.select({ userId: membership.userId }).from(membership).where(and(eq(membership.teamId, teamId), eq(membership.userId, me)));
    if (!inTeam) throw new TeamError("NOT_FOUND");
  }
  const rows = await db.select().from(eventType).where(eq(eventType.teamId, teamId)).orderBy(asc(eventType.position), asc(eventType.createdAt));
  const views = await withHosts(db, await loadEventTypeViews(db, rows));
  if (runs) return views;
  // A managed type's attribute filter reads members' attributes, which only managers see.
  const hosted = views.filter((v) => v.hosts.some((h) => h.userId === me)).map((v) => ({ ...v, assigneeFilter: null }));
  const [t] = await db.select({ isPrivate: team.isPrivate }).from(team).where(eq(team.id, teamId));
  if (!t?.isPrivate) return hosted;
  return hosted.map((v) => ({ ...v, hosts: v.hosts.filter((h) => h.userId === me), otherHostCount: v.hosts.filter((h) => h.userId !== me).length }));
}

export async function getTeamEventType(
  db: Database,
  actor: TeamActor,
  teamId: string,
  id: string,
): Promise<TeamEventTypeView> {
  await requireTeamFor(db, actor, teamId, "manage");
  const rows = await db.select().from(eventType).where(and(eq(eventType.id, id), eq(eventType.teamId, teamId)));
  const [view] = await withHosts(db, await loadEventTypeViews(db, rows));
  if (!view) throw new TeamError("NOT_FOUND");
  return view;
}

export async function createTeamEventType(
  db: Database,
  actor: TeamActor,
  teamId: string,
  schedulingType: SchedulingType,
  raw: EventTypeForm,
): Promise<string> {
  const { id: creatorId } = await requireTeamFor(db, actor, teamId, "manage");
  const input = teamSafe(raw);
  await assertTeamSchedule(db, teamId, input.scheduleId, schedulingType);
  const id = newId();
  try {
    await db.transaction(async (tx) => {
      const [{ value }] = await tx.select({ value: max(eventType.position) }).from(eventType).where(eq(eventType.teamId, teamId));
      await tx.insert(eventType).values({ id, ownerUserId: creatorId, teamId, schedulingType, position: (value ?? -1) + 1, ...columns(input) });
      await writeEventTypeDetails(tx, id, input);
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new TeamError("SLUG_TAKEN");
    throw error;
  }
  return id;
}

/**
 * Saves the team event type. A managed template pushes its locked fields to every copy in the
 * same transaction, so template and copies never disagree (TEAM-008).
 */
export async function updateTeamEventType(
  db: Database,
  actor: TeamActor,
  teamId: string,
  id: string,
  raw: EventTypeForm,
): Promise<void> {
  const current = await getTeamEventType(db, actor, teamId, id);
  const input = teamSafe(raw);
  await assertTeamSchedule(db, teamId, input.scheduleId, current.schedulingType, current.scheduleId);
  try {
    await db.transaction(async (tx) => {
      await tx.update(eventType).set(columns(input)).where(and(eq(eventType.id, id), eq(eventType.teamId, teamId)));
      await writeEventTypeDetails(tx, id, input);
      if (current.schedulingType === "managed") await propagate(tx, id);
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new TeamError("SLUG_TAKEN");
    throw error;
  }
}

export async function setTeamEventTypeEnabled(
  db: Database,
  actor: TeamActor,
  teamId: string,
  id: string,
  enabled: boolean,
): Promise<void> {
  await requireTeamFor(db, actor, teamId, "manage");
  const updated = await db.update(eventType).set({ enabled }).where(and(eq(eventType.id, id), eq(eventType.teamId, teamId))).returning({ id: eventType.id });
  if (!updated.length) throw new TeamError("NOT_FOUND");
}

async function hasUpcoming(db: Database | Tx, eventTypeIds: string[], now: number): Promise<boolean> {
  if (!eventTypeIds.length) return false;
  const [row] = await db
    .select({ id: booking.id })
    .from(booking)
    .where(and(inArray(booking.eventTypeId, eventTypeIds), inArray(booking.status, [...ACTIVE]), gte(booking.endAt, new Date(now))))
    .limit(1);
  return Boolean(row);
}

/**
 * Refused while it (or, for a template, any member copy) has upcoming bookings. The bookings that
 * go with it and its copies have their money settled first (`settleBeforeDelete`). The rows are
 * locked first, so no booking can be added between the check and the delete.
 */
export async function deleteTeamEventType(
  db: Database,
  actor: TeamActor,
  teamId: string,
  id: string,
  now: number,
  payments?: DeletionPayments,
): Promise<void> {
  await getTeamEventType(db, actor, teamId, id); // access + team scope first: no cross-team oracle
  const settled = await db.transaction(async (tx) => {
    const [own] = await tx.select({ id: eventType.id }).from(eventType).where(and(eq(eventType.id, id), eq(eventType.teamId, teamId))).for("update");
    if (!own) throw new TeamError("NOT_FOUND");
    const children = await tx.select({ id: eventType.id }).from(eventType).where(eq(eventType.parentId, id)).orderBy(asc(eventType.id)).for("update");
    const ids = [id, ...children.map((c) => c.id)];
    if (await hasUpcoming(tx, ids, now)) throw new TeamError("FORBIDDEN", "has_upcoming_bookings");
    const done = await settleBeforeDelete(tx, deletionPaymentsFor(db, payments), inArray(booking.eventTypeId, ids), now);
    await tx.delete(eventType).where(eq(eventType.id, id));
    return done;
  });
  await closeAfterDelete(settled);
}

async function assertMembers(tx: Database | Tx, teamId: string, userIds: string[]) {
  if (!userIds.length) return;
  const rows = await tx.select({ userId: membership.userId }).from(membership).where(and(eq(membership.teamId, teamId), inArray(membership.userId, userIds)));
  if (rows.length !== new Set(userIds).size) throw new TeamError("NOT_A_HOST");
}

/** Default host settings for a member added without explicit ones (assign-all, joining later). */
const defaultHost = (userId: string, collective: boolean): HostForm => ({ userId, isFixed: collective, weight: 100, priority: 2 });

async function teamMemberIds(tx: Database | Tx, teamId: string): Promise<string[]> {
  const rows = await tx.select({ userId: membership.userId }).from(membership).where(eq(membership.teamId, teamId)).orderBy(asc(membership.createdAt), asc(membership.userId));
  return rows.map((r) => r.userId);
}

/** The members among `userIds` (default: everyone) that an assignee filter lets through (TEAM-023). */
async function matchingMembers(tx: Tx, teamId: string, filter: AttributeFilter, userIds: string[]): Promise<string[]> {
  const catalog = await loadCatalog(tx, teamId);
  const members = await loadMemberAttributes(tx, teamId, userIds);
  return userIds.filter((id) => filterMatches(filter, members.get(id) ?? new Map(), catalog, {}));
}

/**
 * TEAM-004…007: replaces the host list of a collective or round-robin event type. With
 * `assignAll`, every current member becomes a host (keeping any settings sent for them) and
 * people who join later are added when they accept their invitation (addToAssignAllEventTypes).
 */
export async function setHosts(
  db: Database,
  actor: TeamActor,
  teamId: string,
  id: string,
  input: Omit<HostsInput, "roundRobinWindowDays"> & { roundRobinWindowDays: number; now?: number },
): Promise<void> {
  const et = await getTeamEventType(db, actor, teamId, id);
  if (et.schedulingType === "managed") throw new TeamError("FORBIDDEN", "managed");
  const collective = et.schedulingType === "collective";
  await db.transaction(async (tx) => {
    // The team's lock first (`lockTeamTypes`): a join or a removal meanwhile waits, then sees this save; the members are
    // read after it, so one who joined before is included and one who left is not.
    await lockTeamTypes(tx, teamId);
    const chosen = input.assignAll
      ? (await teamMemberIds(tx, teamId)).map((userId) => input.hosts.find((h) => h.userId === userId) ?? defaultHost(userId, collective))
      : input.hosts;
    // Collective: everyone attends, so every host is fixed.
    const hosts = chosen.map((h) => (collective ? { ...h, isFixed: true } : h));
    await assertMembers(tx, teamId, hosts.map((h) => h.userId));
    const groups = input.groups ?? [];
    if (hosts.some((h) => h.groupIndex != null && h.groupIndex >= groups.length)) throw new Error("groupIndex outside groups");
    // Keep each host's addedAt across saves: only hosts new to this list are stamped with now.
    const before = await tx.select({ userId: eventTypeHost.userId, addedAt: eventTypeHost.addedAt }).from(eventTypeHost).where(eq(eventTypeHost.eventTypeId, id));
    const addedAt = new Map(before.map((r) => [r.userId, r.addedAt]));
    const now = new Date(input.now ?? Date.now());
    await tx.delete(eventTypeHost).where(eq(eventTypeHost.eventTypeId, id));
    // Groups: drop the removed ones, upsert the rest by position.
    const existing = await tx.select({ id: eventTypeHostGroup.id }).from(eventTypeHostGroup).where(eq(eventTypeHostGroup.eventTypeId, id));
    const known = new Set(existing.map((g) => g.id));
    const groupIds = groups.map((g) => (g.id && known.has(g.id) ? g.id : newId()));
    const kept = new Set(groupIds);
    const removed = existing.map((g) => g.id).filter((gid) => !kept.has(gid));
    if (removed.length) await tx.delete(eventTypeHostGroup).where(inArray(eventTypeHostGroup.id, removed));
    for (const [position, g] of groups.entries()) {
      const gid = groupIds[position];
      if (known.has(gid)) await tx.update(eventTypeHostGroup).set({ name: g.name, position }).where(eq(eventTypeHostGroup.id, gid));
      else await tx.insert(eventTypeHostGroup).values({ id: gid, eventTypeId: id, name: g.name, position });
    }
    if (hosts.length) {
      await tx.insert(eventTypeHost).values(
        hosts.map(({ groupIndex, ...h }, position) => ({
          ...h,
          eventTypeId: id,
          position,
          groupId: groupIndex == null ? null : groupIds[groupIndex],
          addedAt: addedAt.get(h.userId) ?? now,
        })),
      );
    }
    await tx
      .update(eventType)
      .set({
        roundRobinWindowDays: input.roundRobinWindowDays,
        assignAllTeamMembers: Boolean(input.assignAll),
        rescheduleWithSameHost: Boolean(input.rescheduleWithSameHost),
        ...(input.allowSelectiveHosts !== undefined && { allowSelectiveHosts: collective && input.allowSelectiveHosts }),
        ...(input.ordering && { roundRobinOrdering: input.ordering }),
        ...(input.weightsEnabled !== undefined && { roundRobinWeightsEnabled: input.weightsEnabled }),
        ...(input.reset && { roundRobinReset: input.reset }),
        ...(input.basis && { roundRobinBasis: input.basis }),
        ...(input.includeNoShows !== undefined && { roundRobinIncludeNoShows: input.includeNoShows }),
        ...(input.adjustNewHosts !== undefined && { roundRobinAdjustNewHosts: input.adjustNewHosts }),
        ...(input.maxLead !== undefined && { roundRobinMaxLead: input.maxLead }),
      })
      .where(eq(eventType.id, id));
  });
}

/**
 * The team's lock: an advisory lock per team (in team id order), then every event type of the team(s), FOR NO KEY
 * UPDATE, in id order. It is the first lock of every write that changes who is in a team, or who hosts or holds a copy
 * of its event types: a join (`joinTeam`, and an invitation's or a link's before they lock their row), a removal or a
 * leave (removal.ts), an account's deletion (every team of the account), an attribute write
 * (`beforeAttributesChange`), a host save (`setHosts`) and a managed save (`setManaged`). So these run one after the
 * other per team: a member who joins during a save that switches "every team member" on is seen by it, or sees it, and
 * a member who leaves is never handed a copy or a host row after their removal read them. The advisory lock covers an
 * event type made after a removal started (and a team with none), which the rows alone would not. Bookings only take
 * FOR KEY SHARE on these rows, which this does not block. After it: invitations and links, copies, members' own event
 * types, then host and booking locks.
 */
export async function lockTeamTypes(tx: Tx, teamIds: string | readonly string[]) {
  const ids = [...new Set(typeof teamIds === "string" ? [teamIds] : teamIds)].sort();
  if (!ids.length) return [];
  for (const teamId of ids) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`meetpad:team:${teamId}`}))`);
  return tx
    .select({ id: eventType.id, schedulingType: eventType.schedulingType, assignAll: eventType.assignAllTeamMembers, takeOver: eventType.managedSlugTakeover, filter: eventType.assigneeFilter })
    .from(eventType)
    .where(inArray(eventType.teamId, ids))
    .orderBy(asc(eventType.id))
    .for("no key update");
}

/**
 * `lockTeamTypes` for every team the person is in, and every team with an event type they own (an account's deletion,
 * before its other locks: it hands those event types on).
 */
export async function lockTeamTypesOf(tx: Tx, userId: string) {
  const teams = await tx.select({ teamId: membership.teamId }).from(membership).where(eq(membership.userId, userId));
  const owned = await tx
    .selectDistinct({ teamId: eventType.teamId })
    .from(eventType)
    .where(and(eq(eventType.ownerUserId, userId), isNotNull(eventType.teamId)));
  return lockTeamTypes(tx, [...teams.map((t) => t.teamId), ...owned.flatMap((t) => (t.teamId ? [t.teamId] : []))]);
}

type TeamType = Awaited<ReturnType<typeof lockTeamTypes>>[number];

/**
 * Gives a member their copy of an "every team member" managed template, as when they join, unless they already use its
 * address: then they are left out (the Assignment screen names them, with the take-over; `logClash` writes it to the
 * log), unless the template takes addresses over: then theirs is renamed and they are mailed. Another team's managed
 * copy is never taken over (its template would put its address back).
 */
async function giveCopy(tx: Tx, teamId: string, et: TeamType, userId: string, why: "joined" | "attributes", logClash: boolean): Promise<void> {
  const template = await templateView(tx, et.id);
  const clash = await personalWithSlug(tx, userId, templateForm(template).slug);
  if (clash && (!et.takeOver || clash.parentId)) {
    if (logClash) logger.info("managed.slug_clash", { teamId, eventTypeId: et.id, userId, why });
    return;
  }
  const taken = await createManagedCopy(tx, template, userId, et.takeOver);
  if (taken) {
    logger.info("managed.slug_takeover", { teamId, eventTypeId: et.id, userId, oldSlug: taken.oldSlug, newSlug: taken.newSlug });
    await mailTakeovers(tx, [taken]);
  }
  const [{ value }] = await tx.select({ value: max(eventTypeHost.position) }).from(eventTypeHost).where(eq(eventTypeHost.eventTypeId, et.id));
  await tx.insert(eventTypeHost).values({ eventTypeId: et.id, userId, position: (value ?? -1) + 1, isFixed: true }).onConflictDoNothing();
}

/**
 * A member joined: make them a host of the team's "assign all team members" event types (inside the joining
 * transaction, which took the team's lock before adding the membership). Removal drops their host rows (removal.ts).
 */
export async function addToAssignAllEventTypes(tx: Tx, teamId: string, userId: string): Promise<void> {
  for (const et of await lockTeamTypes(tx, teamId)) {
    if (!et.assignAll) continue;
    if (et.schedulingType === "managed") {
      if (et.filter && !(await matchingMembers(tx, teamId, et.filter, [userId])).includes(userId)) {
        logger.info("managed.filtered_out", { teamId, eventTypeId: et.id, userId });
        continue;
      }
      await giveCopy(tx, teamId, et, userId, "joined", true);
      continue;
    }
    const [{ value }] = await tx.select({ value: max(eventTypeHost.position) }).from(eventTypeHost).where(eq(eventTypeHost.eventTypeId, et.id));
    await tx
      .insert(eventTypeHost)
      .values({ ...defaultHost(userId, et.schedulingType === "collective"), eventTypeId: et.id, position: (value ?? -1) + 1 })
      .onConflictDoNothing();
  }
}

/**
 * Members' attributes are about to change (their values, an attribute's options, or an attribute deleted), inside that
 * change's transaction, before anything is written: takes the team's lock (`lockTeamTypes`) and notes whom the filter
 * of each "every team member" managed template matches now. Run the returned step after the change: every member who
 * now matches and has no copy gets one, as when they join; one in the way of the address is logged only when they came
 * to match in this change (the Assignment screen names them all). A member who no longer matches keeps theirs until the
 * template's next save, which takes it away (the Assignment screen says so before saving); taking a copy away settles
 * its bookings' payments, which never runs inside an attribute save. Under the lock nobody joins or leaves meanwhile.
 */
export async function beforeAttributesChange(tx: Tx, teamId: string): Promise<() => Promise<void>> {
  const types = (await lockTeamTypes(tx, teamId)).filter((et) => et.schedulingType === "managed" && et.assignAll && et.filter);
  if (!types.length) return async () => {};
  const everyone = await teamMemberIds(tx, teamId);
  const before = new Map<string, Set<string>>();
  for (const et of types) before.set(et.id, new Set(await matchingMembers(tx, teamId, et.filter!, everyone)));
  return async () => {
    for (const et of types) {
      const matching = await matchingMembers(tx, teamId, et.filter!, everyone);
      const have = new Set((await tx.select({ owner: eventType.ownerUserId }).from(eventType).where(eq(eventType.parentId, et.id))).map((c) => c.owner));
      const matchedBefore = before.get(et.id)!;
      for (const userId of matching.filter((u) => !have.has(u))) await giveCopy(tx, teamId, et, userId, "attributes", !matchedBefore.has(userId));
    }
  };
}

// ---------------------------------------------------------------------------- managed (TEAM-008)

async function templateView(db: Database | Tx, id: string): Promise<EventTypeView> {
  const [view] = await loadEventTypeViews(db, await db.select().from(eventType).where(eq(eventType.id, id)));
  if (!view) throw new TeamError("NOT_FOUND");
  return view;
}

/** SLUG_TAKEN for a managed template's assignees: every member in the way, in the order they were assigned. */
export class SlugClash extends TeamError {
  constructor(public readonly clashes: SlugClashItem[]) {
    super("SLUG_TAKEN", clashes.map((c) => c.userId).join(","));
  }
}

const personalOf = (userId: string) => and(eq(eventType.ownerUserId, userId), isNull(eventType.teamId));

async function personalWithSlug(tx: Tx, userId: string, slug: string) {
  const [row] = await tx.select({ id: eventType.id, parentId: eventType.parentId }).from(eventType).where(and(personalOf(userId), eq(eventType.slug, slug)));
  return row ?? null;
}

/**
 * The members among `userIds` with an event type on `slug` (what `createManagedCopy` refuses without a take-over).
 * One that is a copy of another managed template gets `newSlug` null: it can't be taken over.
 */
async function slugClashes(tx: Database | Tx, slug: string, userIds: string[]): Promise<SlugClashItem[]> {
  if (!userIds.length) return [];
  const rows = await tx
    .select({ owner: eventType.ownerUserId, slug: eventType.slug, parentId: eventType.parentId })
    .from(eventType)
    .where(and(inArray(eventType.ownerUserId, userIds), isNull(eventType.teamId)));
  return userIds.flatMap((id) => {
    const mine = rows.filter((r) => r.owner === id);
    const clash = mine.find((r) => r.slug === slug);
    if (!clash) return [];
    return [{ userId: id, slug, newSlug: clash.parentId ? null : takeoverSlug(slug, new Set(mine.map((r) => r.slug))) }];
  });
}

/**
 * Creates a member's copy of a managed template. A personal event type already on the template's
 * slug is renamed and hidden (not deleted) when `takeOver` is set, otherwise SLUG_TAKEN.
 */
async function createManagedCopy(tx: Tx, template: EventTypeView, userId: string, takeOver: boolean): Promise<TakenOver | null> {
  const form = templateForm(template);
  const clash = await personalWithSlug(tx, userId, form.slug);
  // Another team's managed copy is never taken over: its template would put its address back on its next save.
  if (clash && (!takeOver || clash.parentId)) throw new TeamError("SLUG_TAKEN", userId);
  let taken: TakenOver | null = null;
  if (clash) {
    const slugs = await tx.select({ slug: eventType.slug }).from(eventType).where(personalOf(userId));
    const newSlug = takeoverSlug(form.slug, new Set(slugs.map((r) => r.slug)));
    await tx.update(eventType).set({ slug: newSlug, hidden: true }).where(eq(eventType.id, clash.id));
    taken = { userId, eventTypeId: clash.id, oldSlug: form.slug, newSlug };
  }
  const childId = newId();
  const [{ value }] = await tx.select({ value: max(eventType.position) }).from(eventType).where(personalOf(userId));
  await tx.insert(eventType).values({ ...columns(form), id: childId, ownerUserId: userId, parentId: template.id, position: (value ?? -1) + 1 });
  // No per-copy reminder: the team's workflows already apply to managed copies (NTF-007).
  await writeEventTypeDetails(tx, childId, form);
  return taken;
}

/** Pushes the template's locked fields to every member copy (inside the caller's transaction). */
async function propagate(tx: Tx, templateId: string): Promise<void> {
  const template = await templateView(tx, templateId);
  const { extraDurations, locations, questions, ...scalar } = lockedValues(template);
  const children = await loadEventTypeViews(tx, await tx.select().from(eventType).where(eq(eventType.parentId, templateId)));
  for (const child of children) {
    await tx.update(eventType).set(scalar).where(eq(eventType.id, child.id));
    await writeEventTypeDetails(tx, child.id, {
      extraDurations: extraDurations ?? child.extraDurations,
      locations: locations ?? child.locations,
      questions: questions ?? child.questions,
    });
  }
}

/**
 * A copy that leaves its template (unassigned with upcoming bookings, or its owner left the
 * team) stays as a personal event type so those bookings remain valid — switched off and without
 * the template's redirect, since its content was chosen by the team, not by its owner.
 */
export async function detachCopies(tx: Tx, where: ReturnType<typeof and>): Promise<void> {
  await tx.update(eventType).set({ parentId: null, enabled: false, redirectUrl: null, redirectForwardParams: false }).where(where);
}

/**
 * Sets the locked fields and the assigned members. New assignees get a copy of the whole
 * template; removed ones lose theirs — or, when it still has upcoming bookings, keep it as a
 * plain personal event type so those bookings stay valid.
 *
 * `assignAll`, `assigneeFilter` and `takeOverSlugs` left out keep what is stored. A new assignee who already has an
 * event type on the template's address is refused (`SlugClash`, naming every such member; nothing is saved) unless
 * the template takes addresses over (`takeOverSlugs`) or they are in `takeOverFor`: the person's answer for this save
 * only, never stored. Then theirs is renamed and hidden, and the member's mail is queued in the same transaction
 * (`mailTakeovers`, on every path, the API's included), so a rename never goes without it. Another team's managed copy
 * is never taken over. With "every team member", such a member is left out instead, as when they joined
 * (`leftOut`), so they never block a save.
 *
 * The template's row is locked first (its part of the team's lock, `lockTeamTypes`), then its copies, then the members'
 * own event types: two saves of one template run one after the other, and the second finds the copies the first made;
 * a join or a removal meanwhile waits for the save, or the save for it, and the members are read after the lock.
 */
export async function setManaged(
  db: Database,
  actor: TeamActor,
  teamId: string,
  id: string,
  input: {
    lockedFields: string[];
    assignees: string[];
    assignAll?: boolean;
    takeOverSlugs?: boolean;
    assigneeFilter?: AttributeFilter | null;
    takeOverFor?: string[];
    now: number;
  },
  payments?: DeletionPayments,
): Promise<{ detached: string[]; takenOver: TakenOver[]; matched: number; leftOut: SlugClashItem[] }> {
  const et = await getTeamEventType(db, actor, teamId, id);
  if (et.schedulingType !== "managed") throw new TeamError("FORBIDDEN", "not_managed");
  const detached: string[] = [];
  const takenOver: TakenOver[] = [];
  let leftOut: SlugClashItem[] = [];
  const agreed = new Set(input.takeOverFor ?? []);
  let matched = 0;
  const settled: Settled[] = [];
  const pay = deletionPaymentsFor(db, payments);
  try {
    await db.transaction(async (tx) => {
      // The team's lock first (`lockTeamTypes`), as a join, a removal or a host save takes it.
      await lockTeamTypes(tx, teamId);
      const [stored] = await tx
        .select({ assignAll: eventType.assignAllTeamMembers, takeOver: eventType.managedSlugTakeover, filter: eventType.assigneeFilter })
        .from(eventType)
        .where(eq(eventType.id, id))
        .for("no key update");
      if (!stored) throw new TeamError("NOT_FOUND");
      const assignAll = input.assignAll ?? stored.assignAll;
      const takeOver = input.takeOverSlugs ?? stored.takeOver;
      // A filter only means something with "assign all team members"; without it none is stored.
      const filter = assignAll ? (input.assigneeFilter === undefined ? stored.filter : input.assigneeFilter) : null;
      // Assign-all reads the members inside the transaction, so nobody who joins meanwhile is missed.
      const everyone = assignAll ? await teamMemberIds(tx, teamId) : [...new Set(input.assignees)];
      await assertMembers(tx, teamId, everyone);
      let assignees = filter ? await matchingMembers(tx, teamId, filter, everyone) : everyone;
      matched = assignees.length;
      const template = await templateView(tx, id);
      // Locked: no booking can be added to a copy between its check and its delete.
      const children = await tx
        .select({ id: eventType.id, owner: eventType.ownerUserId })
        .from(eventType)
        .where(eq(eventType.parentId, id))
        .orderBy(asc(eventType.id))
        .for("update");
      const have = new Set(children.map((c) => c.owner));
      let newcomers = assignees.filter((u) => !have.has(u));
      // Before anything changes: every member in the way at once, unless they may be moved.
      const clashes = (await slugClashes(tx, templateForm(template).slug, newcomers)).filter((c) => c.newSlug === null || !(takeOver || agreed.has(c.userId)));
      if (clashes.length && !assignAll) throw new SlugClash(clashes);
      if (clashes.length) {
        leftOut = clashes;
        const out = new Set(clashes.map((c) => c.userId));
        assignees = assignees.filter((u) => !out.has(u));
        newcomers = newcomers.filter((u) => !out.has(u));
      }
      await tx
        .update(eventType)
        .set({ lockedFields: [...new Set(input.lockedFields)], assignAllTeamMembers: assignAll, managedSlugTakeover: takeOver, assigneeFilter: filter })
        .where(eq(eventType.id, id));
      const wanted = new Set(assignees);
      for (const child of children.filter((c) => !wanted.has(c.owner))) {
        if (await hasUpcoming(tx, [child.id], input.now)) {
          await detachCopies(tx, eq(eventType.id, child.id));
          detached.push(child.owner);
        } else {
          // Its past and cancelled bookings go with it: their money is settled first.
          settled.push(await settleBeforeDelete(tx, pay, eq(booking.eventTypeId, child.id), input.now));
          await tx.delete(eventType).where(eq(eventType.id, child.id));
        }
      }
      for (const userId of newcomers) {
        const taken = await createManagedCopy(tx, template, userId, takeOver || agreed.has(userId));
        if (taken) takenOver.push(taken);
      }
      // The host list mirrors the assignees (shown on the team page and the availability view).
      await tx.delete(eventTypeHost).where(eq(eventTypeHost.eventTypeId, id));
      if (assignees.length) await tx.insert(eventTypeHost).values(assignees.map((userId, position) => ({ eventTypeId: id, userId, position, isFixed: true })));
      await propagate(tx, id);
      await mailTakeovers(tx, takenOver);
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new TeamError("SLUG_TAKEN");
    throw error;
  }
  await closeAfterDelete(...settled);
  return { detached, takenOver, matched, leftOut };
}

/**
 * What the Assignment screen shows besides the stored settings (managers and admins only): the members who have a copy,
 * and each member without one who already uses the template's address. With every team member assigned, those are the
 * members left out when they joined, or when their attributes came to match; the others are named once ticked.
 */
export async function managedAssignment(db: Database, actor: TeamActor, teamId: string, id: string): Promise<{ copies: string[]; clashes: SlugClashItem[] }> {
  const et = await getTeamEventType(db, actor, teamId, id);
  if (et.schedulingType !== "managed") throw new TeamError("FORBIDDEN", "not_managed");
  const copies = (await db.select({ owner: eventType.ownerUserId }).from(eventType).where(eq(eventType.parentId, id))).map((c) => c.owner).sort();
  const have = new Set(copies);
  const without = (await teamMemberIds(db, teamId)).filter((u) => !have.has(u));
  return { copies, clashes: await slugClashes(db, et.slug, without) };
}

/** The template a member's copy belongs to, with its team, for the member's edit page. */
export async function managedParentOf(db: Database, childParentId: string) {
  const [row] = await db
    .select({ id: eventType.id, lockedFields: eventType.lockedFields, teamName: team.name })
    .from(eventType)
    .innerJoin(team, eq(team.id, eventType.teamId))
    .where(eq(eventType.id, childParentId));
  return row ?? null;
}

// ---------------------------------------------------------------------------- public (TEAM-001)

export type PublicTeam = { id: string; name: string; slug: string; logoUrl: string | null; brandColor: string | null; isPrivate: boolean };

export async function findPublicTeam(db: Database, slug: string): Promise<PublicTeam | null> {
  const [row] = await db
    .select({ id: team.id, name: team.name, slug: team.slug, logoUrl: team.logoUrl, brandColor: team.brandColor, isPrivate: team.isPrivate })
    .from(team)
    .where(eq(team.slug, slug.toLowerCase()));
  return row ?? null;
}

/** Enabled, visible collective and round-robin event types (templates aren't bookable). */
export async function listPublicTeamEventTypes(db: Database, teamId: string): Promise<EventTypeView[]> {
  const rows = await db
    .select()
    .from(eventType)
    .where(and(eq(eventType.teamId, teamId), eq(eventType.enabled, true), eq(eventType.hidden, false), ne(eventType.schedulingType, "managed")))
    .orderBy(asc(eventType.position), asc(eventType.createdAt));
  return loadEventTypeViews(db, rows);
}

export type PublicTeamHost = { host: PublicHost; isFixed: boolean; weight: number; priority: number; scheduleId: string | null; groupId: string | null };

/**
 * A bookable team event type with its hosts. Hosts must still be members, verified and not
 * disabled; unusable pool hosts are skipped, an unusable fixed host makes it unbookable.
 */
export async function findPublicTeamEventType(db: Database, teamId: string, slug: string): Promise<{ eventType: EventTypeView; hosts: PublicTeamHost[]; groups: { id: string; name: string; position: number }[] } | null> {
  const rows = await db
    .select()
    .from(eventType)
    .where(and(eq(eventType.teamId, teamId), eq(eventType.slug, slug.toLowerCase()), eq(eventType.enabled, true), ne(eventType.schedulingType, "managed")));
  const [view] = await loadEventTypeViews(db, rows);
  if (!view) return null;
  const hostRows = await db
    .select({ h: eventTypeHost, u: user })
    .from(eventTypeHost)
    .innerJoin(user, eq(user.id, eventTypeHost.userId))
    .innerJoin(membership, and(eq(membership.userId, eventTypeHost.userId), eq(membership.teamId, teamId)))
    .where(eq(eventTypeHost.eventTypeId, view.id))
    .orderBy(asc(eventTypeHost.position));
  const usable = (r: (typeof hostRows)[number]) => r.u.emailVerified && !r.u.disabledAt;
  // A fixed host who can't take bookings makes every slot impossible: not bookable at all.
  if (hostRows.some((r) => (view.schedulingType === "collective" || r.h.isFixed) && !usable(r))) return null;
  const hosts = hostRows
    .filter(usable)
    .map(
      (r): PublicTeamHost => ({
        host: { id: r.u.id, name: r.u.name, email: r.u.email, username: r.u.username ?? "", timeZone: r.u.timeZone, locale: r.u.locale, timeFormat: r.u.timeFormat, image: r.u.image },
        isFixed: view.schedulingType === "collective" || r.h.isFixed,
        weight: r.h.weight,
        priority: r.h.priority,
        scheduleId: r.h.scheduleId,
        groupId: r.h.groupId,
      }),
    );
  const groups = await db
    .select({ id: eventTypeHostGroup.id, name: eventTypeHostGroup.name, position: eventTypeHostGroup.position })
    .from(eventTypeHostGroup)
    .where(eq(eventTypeHostGroup.eventTypeId, view.id))
    .orderBy(asc(eventTypeHostGroup.position), asc(eventTypeHostGroup.id));
  return { eventType: view, hosts, groups };
}
