import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { booking, bookingHost, eventType, schedule } from "@/db/schema";
import { invalidatePublicContext } from "@/features/bookings/server/public-context";
import { createBooking, getTeamSlots } from "@/features/bookings/server/service";
import { resolveBookingTarget } from "@/features/bookings/server/targets";
import { createTeamSchedule, deleteTeamSchedule, listTeamSchedules, updateTeamSchedule } from "@/features/schedules/server/team-schedules";
import { createTeamEventType, setHosts, updateTeamEventType } from "@/features/teams/server/event-types";
import { newId } from "@/lib/ids";
import { testDatabase } from "./helpers";
import { booker, code, form, MON, NOW, adminWorld } from "./team-fixtures";
import type { TeamActor } from "@/features/teams/server/access";

/** The person acting, as a signed-in session would carry them ("ada" is a server admin). */
const who = (id: string): TeamActor => ({ id, role: id === "ada" ? "admin" : "user" });

const { db, close } = testDatabase();
afterAll(close);

const HOURS = { name: "Support hours", timeZone: "UTC", rules: [{ weekday: 1, start: "10:00", end: "12:00" }], overrides: [] };
const DAY = 86_400_000;
let teamId: string;
let etId: string;
let commonId: string;

async function setup() {
  teamId = await adminWorld(db);
  commonId = await createTeamSchedule(db, who("bob"), teamId, HOURS);
  etId = await createTeamEventType(db, who("ada"), teamId, "collective", form({ scheduleId: commonId }));
  await setHosts(db, who("ada"), teamId, etId, {
    hosts: ["cy", "dee"].map((userId) => ({ userId, isFixed: true, weight: 100, priority: 2 })),
    roundRobinWindowDays: 30,
  });
  invalidatePublicContext();
}

const target = async () => (await resolveBookingTarget(db, { team: "acme", slug: "intro" }))!;

async function slots(day: number) {
  const t = await target();
  const out = await getTeamSlots(db, { eventType: t.eventType, durationMin: 30, window: { start: day, end: day + DAY }, now: NOW, hosts: t.hosts! });
  return out.map((s) => s.start);
}

async function block(userId: string, start: number) {
  const id = newId();
  await db.insert(booking).values({
    id, uid: `u-${id}`, manageTokenHash: `h-${id}`, icalUid: `i-${id}`, eventTypeId: etId, organizerId: userId, startAt: new Date(start), endAt: new Date(start + 1_800_000),
    timeZone: "UTC", status: "accepted", title: "x",
  } as typeof booking.$inferInsert);
  await db.insert(bookingHost).values({ bookingId: id, userId, blockedStart: new Date(start), blockedEnd: new Date(start + 1_800_000), active: true } as typeof bookingHost.$inferInsert);
}

beforeEach(async () => {
  await setup();
});

describe("common team schedule (TEAM-016)", () => {
  it("offers only the common hours, even though the hosts' own hours are wider", async () => {
    const got = await slots(MON("00:00"));
    expect(got[0]).toBe(MON("10:00"));
    expect(got.at(-1)).toBe(MON("11:30"));
    const { booking: b } = await createBooking(db, { ...(await bookingBase()), start: MON("10:30") });
    expect(b.status).toBe("accepted");
    await expect(createBooking(db, { ...(await bookingBase()), start: MON("13:00") })).rejects.toMatchObject({ code: "SLOT_UNAVAILABLE" });
  });

  it("still blocks a slot when one host has their own booking", async () => {
    await block("dee", MON("10:00"));
    expect(await slots(MON("00:00"))).not.toContain(MON("10:00"));
    expect(await slots(MON("00:00"))).toContain(MON("10:30"));
  });

  it("closes a day for every host with a date override on the common schedule", async () => {
    const nextMon = MON("00:00") + 7 * DAY;
    expect((await slots(nextMon)).length).toBeGreaterThan(0);
    await updateTeamSchedule(db, who("bob"), teamId, commonId, {
      ...HOURS,
      overrides: [{ date: "2026-10-12", ranges: [] }],
    });
    invalidatePublicContext();
    expect(await slots(nextMon)).toEqual([]);
    expect((await slots(MON("00:00"))).length).toBeGreaterThan(0);
  });

  it("refuses a schedule from another team or a personal one", async () => {
    const other = await createTeamSchedule(db, who("ada"), await otherTeam(), HOURS);
    await expect(code(updateTeamEventType(db, who("ada"), teamId, etId, form({ scheduleId: other })))).resolves.toBe(
      "NOT_TEAM_SCHEDULE",
    );
    const [personal] = await db.select().from(schedule).where(eq(schedule.userId, "cy"));
    await expect(
      code(updateTeamEventType(db, who("ada"), teamId, etId, form({ scheduleId: personal.id }))),
    ).resolves.toBe("NOT_TEAM_SCHEDULE");
    await expect(
      code(createTeamEventType(db, who("ada"), teamId, "collective", form({ slug: "x", scheduleId: other }))),
    ).resolves.toBe("NOT_TEAM_SCHEDULE");
  });

  it("lets only managers and admins manage team schedules", async () => {
    expect(await code(createTeamSchedule(db, who("cy"), teamId, HOURS))).toBe("FORBIDDEN");
    expect(await code(updateTeamSchedule(db, who("cy"), teamId, commonId, HOURS))).toBe("FORBIDDEN");
    expect(await code(deleteTeamSchedule(db, who("cy"), teamId, commonId))).toBe("FORBIDDEN");
    expect(await code(listTeamSchedules(db, who("cy"), teamId))).toBe("FORBIDDEN");
    expect(await code(createTeamSchedule(db, who("eve"), teamId, HOURS))).toBe("NOT_FOUND");
    expect(await code(deleteTeamSchedule(db, who("eve"), teamId, commonId))).toBe("NOT_FOUND");
    expect(await listTeamSchedules(db, who("bob"), teamId)).toHaveLength(1);
  });

  it("will not touch a schedule of another team through your own team", async () => {
    const otherTeamId = await otherTeam();
    const other = await createTeamSchedule(db, who("ada"), otherTeamId, HOURS);
    expect(await code(updateTeamSchedule(db, who("bob"), teamId, other, HOURS))).toBe("NOT_FOUND");
    expect(await code(deleteTeamSchedule(db, who("bob"), teamId, other))).toBe("NOT_FOUND");
  });

  it("returns the event type to each host's own hours when the schedule is deleted", async () => {
    await deleteTeamSchedule(db, who("bob"), teamId, commonId);
    invalidatePublicContext();
    const [et] = await db.select().from(eventType).where(eq(eventType.id, etId));
    expect(et.scheduleId).toBeNull();
    const got = await slots(MON("00:00"));
    expect(got[0]).toBe(MON("09:00"));
    expect(got).toContain(MON("16:30"));
  });
});

async function bookingBase() {
  const t = await target();
  return { host: t.host, hosts: t.hosts, hostsLabel: t.displayName, eventType: t.eventType, durationMin: 30, booker: booker(), guests: [], now: NOW };
}

async function otherTeam() {
  const { createTeam } = await import("@/features/teams/server/service");
  return createTeam(db, "ada", { name: "Other", slug: "other", logoUrl: null, brandColor: null });
}
