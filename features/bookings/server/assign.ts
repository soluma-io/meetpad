import { and, asc, eq, inArray } from "drizzle-orm";
import type { Database, DbOrTx, Tx } from "@/db/client";
import { allQueries } from "@/db/all-queries";
import { eventType, eventTypeHost, eventTypeHostGroup, membership, profileSettings, routingFormResponse, team, user } from "@/db/schema";
import { isSlotAvailable, isTeamSlotOffered, selectRoundRobinHost, type TeamHostInput, withinMaxLead } from "@/lib/availability";
import type { HostInput, SameTypeBooking } from "@/lib/availability/types";
import { hashToken } from "@/lib/ids";
import { type PublicHost, toEngineEvent } from "@/features/event-types/server/service";
import { type ScheduleView, scheduleForEventType, toScheduleInput } from "@/features/schedules/server/service";
import { scheduleForTeamEventType } from "@/features/schedules/server/team-schedules";
import { openAvailability } from "./any-time";
import { BookingFailure, validationWindow } from "./core";
import type { CreateBookingInput, HostPlan } from "./create";
import { type HostScopes, loadHostInput } from "./host-data";
import { type RoundRobinStats, roundRobinStats } from "./rr-counts";

export type Occurrence = { start: number; end: number };

const hasLimits = (l: { bookings?: object; minutes?: object }) => Object.keys(l.bookings ?? {}).length > 0 || Object.keys(l.minutes ?? {}).length > 0;

/**
 * The saved user-wide and team-wide limits that apply to `hostId` on `et` (TEAM-017). The team is
 * the event type's own, or the template's team for a managed copy. Scopes without limits are left
 * out, so the loader skips their queries.
 */
export async function limitScopesFor(db: DbOrTx, hostId: string, et: { teamId: string | null; parentId?: string | null }): Promise<HostScopes | undefined> {
  const [[mine], [owner]] = await allQueries(db, [
    () => db.select({ bookings: profileSettings.bookingLimits, minutes: profileSettings.durationLimits }).from(profileSettings).where(eq(profileSettings.userId, hostId)),
    () =>
      et.teamId
        ? db.select({ id: team.id, bookings: team.bookingLimits, minutes: team.durationLimits }).from(team).where(eq(team.id, et.teamId))
        : et.parentId
          ? db
              .select({ id: team.id, bookings: team.bookingLimits, minutes: team.durationLimits })
              .from(eventType)
              .innerJoin(team, eq(team.id, eventType.teamId))
              .where(eq(eventType.id, et.parentId))
          : ([] as { id: string; bookings: object; minutes: object }[]),
  ]);
  const scopes: HostScopes = {};
  if (mine && hasLimits(mine)) scopes.user = mine;
  if (owner && hasLimits(owner)) scopes.team = owner;
  return scopes.user || scopes.team ? scopes : undefined;
}

/**
 * Checks every occurrence for one host; later ones also see the earlier ones (limits, overlaps).
 * Returns the failure detail, or null when the host can take them all. For a team, "only the first
 * slot of the day" is the team's rule, checked once over all hosts in `assign`, not per host.
 */
export function checkOccurrences(
  input: CreateBookingInput,
  base: HostInput,
  occurrences: Occurrence[],
  rescheduleUid: string | undefined,
  external: HostInput["externalBusy"][],
): string | null {
  // BKG-017: a host booking any time is checked against opened-up availability (bookings, buffers, holds, seats and external busy stay).
  const opened = input.anyTime ? openAvailability(toEngineEvent(input.eventType, input.durationMin), base) : null;
  const own = toEngineEvent(input.eventType, input.durationMin);
  const engineEvent = opened?.event ?? (input.hosts ? { ...own, onlyFirstSlot: false } : own);
  let host = opened?.host ?? base;
  for (const [i, o] of occurrences.entries()) {
    const check = isSlotAvailable(engineEvent, { ...host, externalBusy: external[i] ?? host.externalBusy }, o, { now: input.now, rescheduleUid });
    if (!check.ok) return occurrences.length > 1 ? `${check.reason}:${i + 1}` : check.reason;
    const planned: SameTypeBooking = { uid: `planned-${i}`, start: o.start, end: o.end, seatsTaken: 1 };
    const b = input.eventType;
    host = {
      ...host,
      bookings: [...host.bookings, { uid: planned.uid, start: o.start, end: o.end, bufferBeforeMin: b.bufferBeforeMinutes, bufferAfterMin: b.bufferAfterMinutes }],
      sameTypeBookings: [...(host.sameTypeBookings ?? []), planned],
    };
  }
  return null;
}

/**
 * Load-balancing threshold: within each host group, the pool hosts no more than `maxLead` bookings
 * ahead of that group's least-loaded host. Measured over every pool host of the group, free or not,
 * so a busy low-load host keeps the slot from going to a busier one.
 */
export function hostsWithinMaxLead(pool: readonly HostPlan[], stats: RoundRobinStats, maxLead: number | null): Set<string> {
  const allowed = new Set<string>();
  for (const g of new Set(pool.map((p) => p.groupId ?? ""))) {
    const members = pool.filter((p) => (p.groupId ?? "") === g);
    const candidates = members.map((p) => ({ userId: p.host.id, name: p.host.name, weight: p.weight, priority: p.priority, ...stats.candidates.get(p.host.id)! }));
    for (const id of withinMaxLead(candidates, maxLead, stats.options.weightsEnabled)) allowed.add(id);
  }
  return allowed;
}

/** The organizer, every host who blocks the time, and why (round robin). */
export type Assignment = { organizer: PublicHost; hostIds: string[]; reason: string | null };

export type LoadedHost = { plan: HostPlan; schedule: ScheduleView; external: HostInput["externalBusy"][] };

/** Schedules and external calendars per host, read before taking any lock (no I/O under it). */
export async function loadPlans(
  db: Database,
  input: CreateBookingInput,
  plans: HostPlan[],
  occurrences: (tz: string) => Occurrence[],
): Promise<{ loaded: LoadedHost[]; occurrences: Occurrence[] }> {
  const common = await scheduleForTeamEventType(db, input.eventType); // TEAM-016
  const schedules = await Promise.all(plans.map((p) => common ?? scheduleForEventType(db, p.host.id, p.scheduleId)));
  if (plans.some((p, i) => p.fixed && !schedules[i])) throw new BookingFailure("NO_SCHEDULE");
  const usable = plans.flatMap((plan, i) => (schedules[i] ? [{ plan, schedule: schedules[i] }] : []));
  if (!usable.length) throw new BookingFailure("NO_SCHEDULE");
  const planned = occurrences(usable[0].schedule.timeZone);
  const loaded: LoadedHost[] = await Promise.all(
    usable.map(async (u) => {
      const fn = input.hosts ? input.externalBusyFor?.(u.plan.host.id) : input.externalBusy;
      return { ...u, external: fn ? await Promise.all(planned.map((o) => fn(validationWindow(o.start)))) : [] };
    }),
  );
  return { loaded, occurrences: planned };
}

/**
 * Re-validates every host under the locks and assigns the booking (TEAM-004…007): every fixed
 * host must be free; with a pool, the round-robin selector picks one free pool host.
 */
export async function assign(tx: Tx, input: CreateBookingInput, hosts: LoadedHost[], occurrences: Occurrence[], rescheduleUid: string | undefined): Promise<Assignment> {
  const et = input.eventType;
  const engineEvent = toEngineEvent(et, input.durationMin);
  const span = { start: occurrences[0].start, end: occurrences.at(-1)!.end };
  const users = await tx.select({ id: user.id, disabledAt: user.disabledAt }).from(user).where(inArray(user.id, hosts.map((h) => h.plan.host.id)));
  const current = et.teamId ? await currentTeamHosts(tx, et.id, et.teamId) : null;
  // Re-checked under the locks: a host removed from the team (or the event type) meanwhile is out.
  const active = new Set(users.filter((u) => !u.disabledAt && (!current || current.has(u.id))).map((u) => u.id));
  const free = new Set<string>();
  const inputs = new Map<string, HostInput>();
  let failure: string | null = null;
  for (const h of hosts) {
    if (!active.has(h.plan.host.id)) {
      // The account was disabled (deletion in progress) while we waited for the lock.
      if (h.plan.fixed) throw new BookingFailure("NOT_FOUND");
      continue;
    }
    const loaded = await loadHostInput(tx, {
      hostId: h.plan.host.id,
      schedule: toScheduleInput(h.schedule),
      window: span,
      now: input.now,
      ownHoldHash: input.holdToken ? hashToken(input.holdToken) : undefined,
      eventType: { id: et.id, limits: engineEvent.limits, seats: engineEvent.seats },
      scopes: await limitScopesFor(tx, h.plan.host.id, et),
    });
    inputs.set(h.plan.host.id, { ...loaded, externalBusy: h.external[0] ?? loaded.externalBusy });
    const why = checkOccurrences(input, loaded, occurrences, rescheduleUid, h.external);
    if (why === null) free.add(h.plan.host.id);
    else failure ??= why;
  }
  const fixed = hosts.filter((h) => h.plan.fixed);
  const pool = hosts.filter((h) => !h.plan.fixed);
  const blocked = fixed.find((h) => !free.has(h.plan.host.id));
  // TEAM-014: every host group needs someone free; hosts without a group form one implicit group.
  const groupOf = (h: LoadedHost) => h.plan.groupId ?? "";
  const emptyGroup = [...new Set(pool.map(groupOf))].some((g) => !pool.some((h) => groupOf(h) === g && free.has(h.plan.host.id)));
  if (blocked || emptyGroup) throw new BookingFailure("SLOT_UNAVAILABLE", failure ?? "booking_conflict");
  // A team's "only the first slot of the day" counts over the hosts the booking page offered.
  const assertFirstSlot = (offered: LoadedHost[]) => {
    if (!engineEvent.onlyFirstSlot || !input.hosts || input.anyTime) return;
    const team: TeamHostInput[] = offered.flatMap((h) => {
      const host = inputs.get(h.plan.host.id);
      return host ? [{ host, fixed: h.plan.fixed, ...(h.plan.groupId && { groupId: h.plan.groupId }) }] : [];
    });
    if (!isTeamSlotOffered(engineEvent, team, occurrences[0], { now: input.now, rescheduleUid })) throw new BookingFailure("SLOT_UNAVAILABLE", "not_first_slot");
  };
  const fixedIds = fixed.map((h) => h.plan.host.id);
  let candidates = pool.filter((h) => free.has(h.plan.host.id));
  if (!candidates.length) {
    assertFirstSlot(fixed);
    return { organizer: fixed[0].plan.host, hostIds: fixedIds, reason: null };
  }
  // Counted under the lock, so two bookings cannot both slip a host past the threshold.
  const activePool = pool.filter((h) => active.has(h.plan.host.id));
  const [response] = input.routingFormResponseId
    ? await tx.select({ queueKey: routingFormResponse.queueKey }).from(routingFormResponse).where(eq(routingFormResponse.id, input.routingFormResponseId))
    : [];
  const stats = await roundRobinStats(tx, et, activePool.map((h) => h.plan.host.id), input.now, { queueKey: response?.queueKey ?? null });
  if (et.roundRobinMaxLead !== null) {
    const allowed = hostsWithinMaxLead(activePool.map((h) => h.plan), stats, et.roundRobinMaxLead);
    candidates = candidates.filter((h) => allowed.has(h.plan.host.id));
    if ([...new Set(pool.map(groupOf))].some((g) => !candidates.some((h) => groupOf(h) === g))) throw new BookingFailure("SLOT_UNAVAILABLE", "load_balancing");
    assertFirstSlot([...fixed, ...activePool.filter((h) => allowed.has(h.plan.host.id))]);
  } else {
    assertFirstSlot([...fixed, ...activePool]);
  }
  // One pick per group, in position order with the implicit group last; the first pick organizes.
  const groups = await tx
    .select({ id: eventTypeHostGroup.id, name: eventTypeHostGroup.name })
    .from(eventTypeHostGroup)
    .where(eq(eventTypeHostGroup.eventTypeId, et.id))
    .orderBy(asc(eventTypeHostGroup.position), asc(eventTypeHostGroup.id));
  const present = new Set(candidates.map(groupOf));
  const order = [...groups.filter((g) => present.has(g.id)), ...(present.has("") ? [{ id: "", name: "Other hosts" }] : [])];
  const picks = order.map((g) => {
    const members = candidates.filter((c) => groupOf(c) === g.id);
    const choice = selectRoundRobinHost(
      members.map((c) => ({ userId: c.plan.host.id, name: c.plan.host.name, weight: c.plan.weight, priority: c.plan.priority, ...stats.candidates.get(c.plan.host.id)! })),
      stats.options,
    )!;
    return { group: g.name, choice, host: members.find((c) => c.plan.host.id === choice.userId)!.plan.host };
  });
  const organizer = picks[0].host;
  const reason = picks.length === 1 ? picks[0].choice.reason : picks.map((p) => `${p.group}: ${p.choice.reason}`).join("; ");
  return { organizer, hostIds: [organizer.id, ...picks.slice(1).map((p) => p.host.id), ...fixedIds], reason };
}

/** Hosts of a team event type who are still members of the team. */
async function currentTeamHosts(tx: Tx, eventTypeId: string, teamId: string): Promise<Set<string>> {
  const rows = await tx
    .select({ userId: eventTypeHost.userId })
    .from(eventTypeHost)
    .innerJoin(membership, and(eq(membership.userId, eventTypeHost.userId), eq(membership.teamId, teamId)))
    .where(eq(eventTypeHost.eventTypeId, eventTypeId));
  return new Set(rows.map((r) => r.userId));
}
