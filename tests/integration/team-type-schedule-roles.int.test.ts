import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eventType, schedule } from "@/db/schema";
import { createApiTeamEventType, patchApiTeamEventType } from "@/features/api/server/team-event-types";
import { createTeamSchedule, listTeamScheduleHours } from "@/features/schedules/server/team-schedules";
import type { TeamActor } from "@/features/teams/server/access";
import { createTeamEventType, setManaged, updateTeamEventType } from "@/features/teams/server/event-types";
import { createTeam } from "@/features/teams/server/service";
import { testDatabase } from "./helpers";
import { code, form, managedWorld, manager, NOW, person } from "./team-fixtures";

/**
 * A team event type's schedule (TEAM-016) for the roles its editor tells apart: the team's manager and an
 * administrator in no team set one of the team's schedules; a member host and another team's manager may not edit
 * the type at all; nobody sets another team's schedule, a person's, or any schedule on a managed template, whose
 * copies keep each member's own hours. Another organization: `tenant-team-type-schedule`.
 */
const { db, close } = testDatabase();
afterAll(close);

vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));

const as = (id: string, role: "user" | "admin" = "user"): TeamActor => ({ id, role });
const HOURS = { name: "Support hours", timeZone: "UTC", rules: [{ weekday: 1, start: "10:00", end: "12:00" }], overrides: [] };
const stored = async (id: string) => (await db.select({ scheduleId: eventType.scheduleId }).from(eventType).where(eq(eventType.id, id)))[0]?.scheduleId;

let acme: string;
let acmeHours: string;
let otherHours: string;
let rr: string;
let template: string;

beforeEach(async () => {
  acme = await managedWorld(db); // ada, bob manage acme; cy, dee members; eve outside
  await person(db, "hal", "Hal");
  await person(db, "gus", "Gus", { role: "admin" });
  const other = await createTeam(db, "hal", { name: "Other", slug: "other", logoUrl: null, brandColor: null });
  await manager(db, other, "hal");
  acmeHours = await createTeamSchedule(db, as("bob"), acme, HOURS);
  otherHours = await createTeamSchedule(db, as("hal"), other, HOURS);
  rr = await createTeamEventType(db, as("bob"), acme, "round_robin", form({ slug: "rr" }));
  template = await createTeamEventType(db, as("bob"), acme, "managed", form({ slug: "tmpl" }));
});

describe("a team event type's schedule", () => {
  it("is set by the team's manager and by an administrator in no team, and taken off again", async () => {
    expect(await code(updateTeamEventType(db, as("bob"), acme, rr, form({ slug: "rr", scheduleId: acmeHours })))).toBe("OK");
    expect(await stored(rr)).toBe(acmeHours);
    expect(await code(updateTeamEventType(db, as("gus", "admin"), acme, rr, form({ slug: "rr", scheduleId: null })))).toBe("OK");
    expect(await stored(rr)).toBeNull();
    expect(await code(updateTeamEventType(db, as("gus", "admin"), acme, rr, form({ slug: "rr", scheduleId: acmeHours })))).toBe("OK");
  });

  it("can't be set by a member host, another team's manager, or someone outside", async () => {
    expect(await code(updateTeamEventType(db, as("cy"), acme, rr, form({ slug: "rr", scheduleId: acmeHours })))).toBe("FORBIDDEN");
    expect(await code(updateTeamEventType(db, as("hal"), acme, rr, form({ slug: "rr", scheduleId: acmeHours })))).toBe("NOT_FOUND");
    expect(await code(updateTeamEventType(db, as("eve"), acme, rr, form({ slug: "rr", scheduleId: acmeHours })))).toBe("NOT_FOUND");
    expect(await stored(rr)).toBeNull();
  });

  it("is one of this team's own: another team's, a person's or a missing one is refused, with the field named", async () => {
    const [personal] = await db.select({ id: schedule.id }).from(schedule).where(eq(schedule.userId, "cy"));
    for (const scheduleId of [otherHours, personal.id, "gone"]) {
      expect(await code(updateTeamEventType(db, as("bob"), acme, rr, form({ slug: "rr", scheduleId })))).toBe("NOT_TEAM_SCHEDULE");
      expect(await code(createTeamEventType(db, as("bob"), acme, "collective", form({ slug: "new", scheduleId })))).toBe("NOT_TEAM_SCHEDULE");
    }
    // Another team's manager with their own team's schedule fares no better on this team's type.
    expect(await code(createTeamEventType(db, as("hal"), acme, "collective", form({ slug: "new", scheduleId: otherHours })))).toBe("NOT_FOUND");
    const api = await patchApiTeamEventType(db, as("bob"), acme, rr, { scheduleId: otherHours });
    expect(api).toMatchObject({ ok: false, code: "validation_failed", details: [{ path: "scheduleId", issue: "Not one of the team's schedules" }] });
  });

  it("is never set on a managed template: each member's copy keeps their own hours", async () => {
    expect(await code(updateTeamEventType(db, as("bob"), acme, template, form({ slug: "tmpl", scheduleId: acmeHours })))).toBe("MANAGED_SCHEDULE");
    expect(await code(updateTeamEventType(db, as("gus", "admin"), acme, template, form({ slug: "tmpl", scheduleId: acmeHours })))).toBe("MANAGED_SCHEDULE");
    expect(await code(createTeamEventType(db, as("bob"), acme, "managed", form({ slug: "tmpl-2", scheduleId: acmeHours })))).toBe("MANAGED_SCHEDULE");
    const api = await createApiTeamEventType(db, as("bob"), acme, { ...form({ slug: "tmpl-3", scheduleId: acmeHours }), schedulingType: "managed" });
    expect(api).toMatchObject({ ok: false, code: "validation_failed", details: [{ path: "scheduleId", issue: "A managed event type can't use a team schedule: each member's copy keeps their own hours." }] });
    expect(await stored(template)).toBeNull();
    await setManaged(db, as("bob"), acme, template, { lockedFields: [], assignees: ["cy"], now: NOW });
    const [copy] = await db.select({ scheduleId: eventType.scheduleId }).from(eventType).where(eq(eventType.parentId, template));
    expect(copy).toEqual({ scheduleId: null });
  });

  it("keeps a template's schedule stored before this rule when it is sent back unchanged", async () => {
    await db.update(eventType).set({ scheduleId: acmeHours }).where(eq(eventType.id, template));
    expect(await code(updateTeamEventType(db, as("bob"), acme, template, form({ slug: "tmpl", title: "Renamed", scheduleId: acmeHours })))).toBe("OK");
    expect(await code(updateTeamEventType(db, as("bob"), acme, template, form({ slug: "tmpl", scheduleId: null })))).toBe("OK");
    expect(await code(updateTeamEventType(db, as("bob"), acme, template, form({ slug: "tmpl", scheduleId: acmeHours })))).toBe("MANAGED_SCHEDULE");
  });
});

describe("the team's schedules the editor offers", () => {
  /** The reads `listTeamScheduleHours` sends. */
  async function reads(actor: TeamActor): Promise<number> {
    const spies = [vi.spyOn(db, "select"), vi.spyOn(db, "selectDistinct"), vi.spyOn(db, "execute")];
    try {
      await listTeamScheduleHours(db, actor, acme);
      return spies.reduce((n, spy) => n + spy.mock.calls.length, 0);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }

  it("come with their hours in the same reads for one schedule or many", async () => {
    const one = await reads(as("bob"));
    const late = await createTeamSchedule(db, as("bob"), acme, { ...HOURS, name: "Late", rules: [{ weekday: 2, start: "16:00", end: "20:00" }, { weekday: 1, start: "08:00", end: "09:00" }] });
    for (let i = 0; i < 4; i++) await createTeamSchedule(db, as("bob"), acme, { ...HOURS, name: `More ${i}`, rules: [] });
    expect(await reads(as("bob"))).toBe(one);
    const listed = await listTeamScheduleHours(db, as("gus", "admin"), acme);
    expect(listed.map((s) => s.name)).toEqual(["Support hours", "Late", "More 0", "More 1", "More 2", "More 3"]);
    expect(listed.find((s) => s.id === late)).toEqual({
      id: late,
      name: "Late",
      timeZone: "UTC",
      rules: [{ weekday: 1, start: "08:00", end: "09:00" }, { weekday: 2, start: "16:00", end: "20:00" }],
    });
    expect(listed.find((s) => s.name === "More 0")?.rules).toEqual([]);
    expect(listed.some((s) => s.id === otherHours)).toBe(false);
  });

  it("are refused to a member, another team's manager and someone outside", async () => {
    expect(await code(listTeamScheduleHours(db, as("cy"), acme))).toBe("FORBIDDEN");
    expect(await code(listTeamScheduleHours(db, as("hal"), acme))).toBe("NOT_FOUND");
    expect(await code(listTeamScheduleHours(db, as("eve"), acme))).toBe("NOT_FOUND");
  });
});
