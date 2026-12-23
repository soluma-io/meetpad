import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { booking, outOfOffice } from "@/db/schema";
import { explainDay } from "@/features/bookings/server/explain";
import { createBooking, getAvailableSlots, getTeamSlots } from "@/features/bookings/server/service";
import { resolveBookingTarget } from "@/features/bookings/server/targets";
import { createEventType } from "@/features/event-types/server/service";
import { oooFormSchema } from "@/features/out-of-office/schemas";
import { activeOooFor, createOoo, deleteOoo, forwardCandidates, listOoo, OooError, oooIntervals, updateOoo } from "@/features/out-of-office/server/service";
import { createTeamEventType, setHosts } from "@/features/teams/server/event-types";
import { removeMember } from "@/features/teams/server/removal";
import { testDatabase } from "./helpers";
import { booker, code, form, MON, NOW, person, adminWorld } from "./team-fixtures";
import type { TeamActor } from "@/features/teams/server/access";

/** The person acting, as a signed-in session would carry them ("ada" is a server admin). */
const who = (id: string): TeamActor => ({ id, role: id === "ada" ? "admin" : "user" });

const { db, close } = testDatabase();
afterAll(close);

const noHooks = { onCancelled: async () => {}, onReassigned: async () => {} };
const ooo = (patch: Record<string, unknown> = {}) => oooFormSchema.parse({ startDate: "2026-10-05", endDate: "2026-10-05", ...patch });
const window = { start: MON("00:00"), end: MON("23:59") };
const pool = (ids: [string, number][]) => ({ hosts: ids.map(([userId, priority]) => ({ userId, isFixed: false, weight: 100, priority })), roundRobinWindowDays: 30 });

async function target(spec: Parameters<typeof resolveBookingTarget>[1]) {
  const t = await resolveBookingTarget(db, spec);
  if (!t) throw new Error("no target");
  return t;
}
async function teamSlots(slug: string) {
  const t = await target({ team: "acme", slug });
  return getTeamSlots(db, { eventType: t.eventType, hosts: t.hosts!, durationMin: 30, window, now: NOW });
}
async function bookTeam(slug: string, start: number, n = 1) {
  const t = await target({ team: "acme", slug });
  return createBooking(db, { host: t.host, hosts: t.hosts, hostsLabel: t.displayName, eventType: t.eventType, start, durationMin: 30, booker: booker(n), guests: [], now: NOW });
}

let teamId: string;
beforeEach(async () => {
  teamId = await adminWorld(db);
});

describe("out of office blocks slots (AVL-009)", () => {
  it("a personal event type has no slots while away, and explain says why", async () => {
    await createEventType(db, "cy", form({ slug: "own" }));
    const t = await target({ username: "cy", slug: "own" });
    const slotsOf = () => getAvailableSlots(db, { host: t.host, eventType: t.eventType, durationMin: 30, window, now: NOW });
    expect((await slotsOf()).length).toBeGreaterThan(0);
    await createOoo(db, "cy", "cy", ooo(), { now: NOW });
    expect(await slotsOf()).toEqual([]);
    const explained = await explainDay(db, { host: t.host, eventType: t.eventType, date: "2026-10-05", now: NOW });
    expect(explained.slots.length).toBeGreaterThan(0);
    expect(new Set(explained.slots.map((s) => s.status))).toEqual(new Set(["ooo"]));
  });

  it("round robin skips the away host: every booking in the window goes to the other", async () => {
    const et = await createTeamEventType(db, who("ada"), teamId, "round_robin", form());
    await setHosts(
      db,
      who("ada"),
      teamId,
      et,
      pool([
        ["cy", 4],
        ["dee", 2],
      ]),
    );
    await createOoo(db, "cy", "cy", ooo(), { now: NOW });
    const slots = await teamSlots("intro");
    expect(slots.length).toBeGreaterThan(0);
    for (const s of slots) expect(s.poolHostIds).toEqual(["dee"]);
    for (const [i, hour] of ["09:00", "10:00", "11:00"].entries()) {
      expect((await bookTeam("intro", MON(hour), i + 1)).booking.organizerId).toBe("dee");
    }
  });

  it("a collective event type has no slots while one host is away", async () => {
    const et = await createTeamEventType(db, who("ada"), teamId, "collective", form({ slug: "all" }));
    await setHosts(db, who("ada"), teamId, et, {
      hosts: [
        { userId: "cy", isFixed: true, weight: 100, priority: 2 },
        { userId: "dee", isFixed: true, weight: 100, priority: 2 },
      ],
      roundRobinWindowDays: 30,
    });
    expect((await teamSlots("all")).length).toBeGreaterThan(0);
    await createOoo(db, "cy", "cy", ooo(), { now: NOW });
    expect(await teamSlots("all")).toEqual([]);
  });

  it("the next slot request already excludes the days (no stale display cache)", async () => {
    await createEventType(db, "cy", form({ slug: "own" }));
    const t = await target({ username: "cy", slug: "own" });
    const slotsOf = () => getAvailableSlots(db, { host: t.host, eventType: t.eventType, durationMin: 30, window, now: NOW, displayCache: true });
    expect((await slotsOf()).length).toBeGreaterThan(0);
    const id = await createOoo(db, "cy", "cy", ooo(), { now: NOW });
    expect(await slotsOf()).toEqual([]);
    await deleteOoo(db, "cy", id);
    expect((await slotsOf()).length).toBeGreaterThan(0);
  });

  it("member removal with reassign never hands a booking to an away host", async () => {
    const et = await createTeamEventType(db, who("ada"), teamId, "round_robin", form());
    await setHosts(
      db,
      who("ada"),
      teamId,
      et,
      pool([
        ["cy", 4],
        ["dee", 3],
        ["ada", 2],
      ]),
    );
    await createOoo(db, "dee", "dee", ooo(), { now: NOW });
    const created = await bookTeam("intro", MON("10:00"));
    expect(created.booking.organizerId).toBe("cy");
    const result = await removeMember(
      db,
      { actorId: who("ada"), teamId, userId: "cy", futureBookings: "reassign", now: NOW },
      noHooks,
    );
    expect(result).toEqual({ cancelled: 0, reassigned: 1 });
    expect((await db.select().from(booking).where(eq(booking.id, created.booking.id)))[0].organizerId).toBe("ada");
  });
});

describe("out of office authorization and validation", () => {
  it("an admin may create an entry for a member; a member may not; an outsider sees nothing", async () => {
    const id = await createOoo(db, "bob", "cy", ooo(), { now: NOW });
    const [row] = await db.select().from(outOfOffice).where(eq(outOfOffice.id, id));
    expect(row).toMatchObject({ userId: "cy", createdById: "bob" });
    expect(await code(createOoo(db, "dee", "cy", ooo({ startDate: "2026-10-12", endDate: "2026-10-12" }), { now: NOW }))).toBe("FORBIDDEN");
    expect(await code(createOoo(db, "eve", "cy", ooo({ startDate: "2026-10-12", endDate: "2026-10-12" }), { now: NOW }))).toBe("NOT_FOUND");
    expect(await code(listOoo(db, "eve", "cy", NOW))).toBe("NOT_FOUND");
    expect(await code(listOoo(db, "dee", "cy", NOW))).toBe("FORBIDDEN");
    expect(await code(updateOoo(db, "dee", id, ooo(), { now: NOW }))).toBe("FORBIDDEN");
    expect(await code(updateOoo(db, "eve", id, ooo(), { now: NOW }))).toBe("NOT_FOUND");
    expect(await code(deleteOoo(db, "dee", id))).toBe("FORBIDDEN");
    expect(await code(deleteOoo(db, "eve", id))).toBe("NOT_FOUND");
    expect(await code(deleteOoo(db, "bob", "missing"))).toBe("NOT_FOUND");
    expect(await db.select().from(outOfOffice)).toHaveLength(1);
  });

  it("an entry for oneself has no creator and the list shows names", async () => {
    await createOoo(db, "cy", "cy", ooo({ forwardToUserId: "dee", notes: "Back soon" }), { now: NOW });
    const [view] = await listOoo(db, "cy", "cy", NOW);
    expect(view).toMatchObject({ createdById: null, forwardToName: "Dee", createdByName: null, notes: "Back soon" });
    await createOoo(db, "bob", "cy", ooo({ startDate: "2026-10-12", endDate: "2026-10-12" }), { now: NOW });
    expect((await listOoo(db, "cy", "cy", NOW)).map((v) => v.createdByName)).toEqual([null, "Bob"]);
    expect(await listOoo(db, "cy", "cy", Date.parse("2026-10-07T00:00:00Z"))).toHaveLength(1);
  });

  it("forwarding must go to a teammate, never to the subject", async () => {
    expect(await code(createOoo(db, "cy", "cy", ooo({ forwardToUserId: "eve" }), { now: NOW }))).toBe("BAD_FORWARD");
    expect(await code(createOoo(db, "cy", "cy", ooo({ forwardToUserId: "cy" }), { now: NOW }))).toBe("BAD_FORWARD");
    expect(await code(createOoo(db, "cy", "cy", ooo({ forwardToUserId: "dee" }), { now: NOW }))).toBe("OK");
    expect((await forwardCandidates(db, "cy")).map((c) => c.id).toSorted()).toEqual(["ada", "bob", "dee"]);
    expect(await forwardCandidates(db, "eve")).toEqual([]);
  });

  it("overlapping entries for one user are refused; edits may keep their own span", async () => {
    const id = await createOoo(db, "cy", "cy", ooo({ startDate: "2026-10-05", endDate: "2026-10-09" }), { now: NOW });
    expect(await code(createOoo(db, "cy", "cy", ooo({ startDate: "2026-10-09", endDate: "2026-10-12" }), { now: NOW }))).toBe("OVERLAPS");
    expect(await code(createOoo(db, "cy", "dee", ooo({ startDate: "2026-10-09", endDate: "2026-10-12" }), { now: NOW }))).toBe("FORBIDDEN");
    expect(await code(createOoo(db, "cy", "cy", ooo({ startDate: "2026-10-10", endDate: "2026-10-12" }), { now: NOW }))).toBe("OK");
    expect(await code(updateOoo(db, "cy", id, ooo({ startDate: "2026-10-05", endDate: "2026-10-08", reason: "vacation" }), { now: NOW }))).toBe("OK");
    expect(await code(updateOoo(db, "cy", id, ooo({ startDate: "2026-10-05", endDate: "2026-10-10" }), { now: NOW }))).toBe("OVERLAPS");
    expect((await db.select().from(outOfOffice).where(eq(outOfOffice.id, id)))[0].reason).toBe("vacation");
  });

  it("OooError carries its code", async () => {
    await expect(createOoo(db, "eve", "cy", ooo(), { now: NOW })).rejects.toBeInstanceOf(OooError);
  });
});

describe("out of office intervals", () => {
  it("covers whole local days across the America/New_York fall-back weekend", async () => {
    await person(db, "fay", "Fay", { timeZone: "America/New_York" });
    await createOoo(db, "fay", "fay", ooo({ startDate: "2026-10-31", endDate: "2026-11-01" }), { now: NOW });
    const [row] = await db.select().from(outOfOffice).where(eq(outOfOffice.userId, "fay"));
    expect(row.startAt.toISOString()).toBe("2026-10-31T04:00:00.000Z"); // 00:00 EDT
    expect(row.endAt.toISOString()).toBe("2026-11-02T05:00:00.000Z"); // 00:00 EST, 49 hours later
    expect(await oooIntervals(db, "fay", { start: Date.parse("2026-11-01T00:00:00Z"), end: Date.parse("2026-11-01T01:00:00Z") })).toEqual([
      { start: row.startAt.getTime(), end: row.endAt.getTime() },
    ]);
    expect(await oooIntervals(db, "fay", { start: Date.parse("2026-11-02T05:00:00Z"), end: Date.parse("2026-11-03T00:00:00Z") })).toEqual([]);
  });

  it("activeOooFor finds the entry covering an instant", async () => {
    const id = await createOoo(db, "cy", "cy", ooo(), { now: NOW });
    expect((await activeOooFor(db, "cy", MON("12:00")))?.id).toBe(id);
    expect(await activeOooFor(db, "cy", MON("00:00") - 1)).toBeNull();
    expect(await activeOooFor(db, "cy", MON("00:00") + 86_400_000)).toBeNull();
  });
});
