import { and, eq, gt, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { auditEvent, booking, eventType, eventTypeHost, membership, team, user } from "@/db/schema";
import { buildBookingEmails } from "@/features/bookings/server/notifications";
import { createBooking, findBookingById } from "@/features/bookings/server/service";
import { resolveBookingTarget } from "@/features/bookings/server/targets";
import { createTeamEventType, setHosts } from "@/features/teams/server/event-types";
import { getMemberTeamView, teamRoleOf } from "@/features/teams/server/member-view";
import { leaveTeam, rehearseLeave } from "@/features/teams/server/removal";
import type { TeamActor } from "@/features/teams/server/access";
import { testDatabase } from "./helpers";
import { adminActor, adminWorld, booker, code, form, MON, NOW } from "./team-fixtures";

/**
 * TEAM-022: a team member's own way out of the team, and what a member who does not manage the team
 * may read of it. "ada" (a server admin) and "bob" manage "acme"; "cy" and "dee" are members and host
 * its round-robin "intro"; "eve" is in no team.
 */
const who = (id: string): TeamActor => ({ id, role: id === "ada" ? "admin" : "user" });

const { db, close } = testDatabase();
afterAll(close);

let teamId = "";
let calls: string[] = [];
const hooks = {
  onCancelled: async (_tx: unknown, row: { id: string }) => void calls.push(`cancelled:${row.id}`),
  onReassigned: async (_tx: unknown, row: { id: string; organizerId: string }) => void calls.push(`reassigned:${row.id}>${row.organizerId}`),
};

async function bookIntro(start: number, n = 1, locale = "en") {
  const target = (await resolveBookingTarget(db, { team: "acme", slug: "intro" }))!;
  return (await createBooking(db, { host: target.host, hosts: target.hosts, hostsLabel: target.displayName, eventType: target.eventType, start, durationMin: 30, booker: { ...booker(n), locale }, guests: [], now: NOW })).booking;
}

const inTeam = async (userId: string) => (await db.select().from(membership).where(and(eq(membership.teamId, teamId), eq(membership.userId, userId)))).length > 0;
/** This team's audit rows of `action` (the reset between tests keeps the audit log). */
let since = new Date(0);
const events = (action: string) => db.select().from(auditEvent).where(and(eq(auditEvent.action, action), eq(auditEvent.targetId, teamId), gt(auditEvent.at, since)));

beforeEach(async () => {
  teamId = await adminWorld(db);
  since = new Date();
  calls = [];
  const intro = await createTeamEventType(db, who("ada"), teamId, "round_robin", form());
  await setHosts(db, who("ada"), teamId, intro, { hosts: ["cy", "dee"].map((userId) => ({ userId, isFixed: false, weight: 100, priority: 2 })), roundRobinWindowDays: 30 });
});

describe("leaving a team (TEAM-022)", () => {
  it("takes a member out through the removal's steps: their upcoming booking goes to the other free host", async () => {
    const b = await bookIntro(MON("09:00"));
    const leaver = b.organizerId;
    const other = leaver === "cy" ? "dee" : "cy";
    expect(await leaveTeam(db, { actor: who(leaver), teamId, now: NOW }, hooks)).toEqual({ reassigned: 1, cancelled: 0 });
    expect(await inTeam(leaver)).toBe(false);
    const [row] = await db.select().from(booking).where(eq(booking.id, b.id));
    expect(row).toMatchObject({ organizerId: other, status: "accepted" });
    expect(await db.select().from(eventTypeHost).where(eq(eventTypeHost.userId, leaver))).toEqual([]);
    expect(calls).toEqual([`reassigned:${b.id}>${other}`]);
    // The audit log names the person who left, as the one who did it.
    const [event] = await events("team.member_left");
    expect(event).toMatchObject({ actorId: leaver, targetId: teamId, data: expect.objectContaining({ userId: leaver, futureBookings: "reassign", reassigned: 1, cancelled: 0 }) });
    expect(await events("team.member_removed")).toEqual([]);
  });

  it("cancels, with the booker told, an upcoming booking no other host is free for: the removal's present rule", async () => {
    const first = await bookIntro(MON("09:00"), 1);
    const second = await bookIntro(MON("09:00"), 2); // the other host, at the same time
    const leaver = first.organizerId;
    expect(second.organizerId).not.toBe(leaver);
    expect(await leaveTeam(db, { actor: who(leaver), teamId, now: NOW }, hooks)).toEqual({ reassigned: 0, cancelled: 1 });
    const [row] = await db.select().from(booking).where(eq(booking.id, first.id));
    expect(row.status).toBe("cancelled");
    expect(calls).toEqual([`cancelled:${first.id}`]);
  });

  it("tells a German booker why in German, an English one in English; the stored reason stays English", async () => {
    const first = await bookIntro(MON("09:00"), 1, "de-DE");
    await bookIntro(MON("09:00"), 2); // the other host, at the same time
    await leaveTeam(db, { actor: who(first.organizerId), teamId, now: NOW }, hooks);
    const details = (await findBookingById(db, first.id))!;
    expect(details.booking.cancellationReason).toBe("The host is no longer available.");
    const made = details.booking.wording?.title;
    expect(made?.kind).toBe("between");
    // What the cancellation job mails: the booker in German, the host in their own (English).
    const [toBooker, toHost] = buildBookingEmails({ kind: "cancelled", details }, "https://cal.test", NOW);
    expect(toBooker.props).toMatchObject({ reason: "Der Gastgeber ist nicht mehr verfügbar.", title: `Intro zwischen ${made?.host} und Booker 1`, wording: { reason: "host_removed" } });
    expect(toHost.props).toMatchObject({ reason: "The host is no longer available.", title: `Intro between ${made?.host} and Booker 1` });
  });

  it("rehearses for the confirmation without changing anything, queueing anything or writing to the audit log", async () => {
    const first = await bookIntro(MON("09:00"), 1);
    await bookIntro(MON("09:00"), 2);
    await bookIntro(MON("11:00"), 3);
    const leaver = first.organizerId;
    const mine = (await db.select().from(booking).where(eq(booking.organizerId, leaver))).length;
    const preview = await rehearseLeave(db, { actor: who(leaver), teamId, now: NOW });
    expect(preview.cancelled).toBe(1);
    expect(preview.reassigned + preview.cancelled).toBe(mine);
    expect(await inTeam(leaver)).toBe(true);
    expect((await db.select().from(booking).where(eq(booking.organizerId, leaver))).length).toBe(mine);
    expect((await db.select().from(booking).where(eq(booking.status, "cancelled"))).length).toBe(0);
    expect(await db.select().from(eventTypeHost).where(eq(eventTypeHost.userId, leaver))).not.toEqual([]);
    expect(await events("team.member_left")).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("refuses someone not in the team, an admin included, and changes nothing", async () => {
    await adminActor(db, "eve");
    for (const actor of [who("eve"), { id: "eve", role: "admin" } as TeamActor, { id: "nobody", role: "user" } as TeamActor]) {
      expect(await code(leaveTeam(db, { actor, teamId, now: NOW }, hooks))).toBe("NOT_FOUND");
      expect(await code(rehearseLeave(db, { actor, teamId, now: NOW }))).toBe("NOT_FOUND");
    }
    // An app never leaves for the person it acts for: the actor is who leaves, nobody else.
    expect(await code(leaveTeam(db, { actor: { id: "eve", role: "user", viaApp: true }, teamId, now: NOW }, hooks))).toBe("NOT_FOUND");
    expect((await db.select().from(membership).where(eq(membership.teamId, teamId))).length).toBe(4);
  });

  it("refuses the team's last manager, with the reason, and lets a manager go while another stays", async () => {
    await db.update(membership).set({ isManager: false }).where(and(eq(membership.teamId, teamId), eq(membership.userId, "bob")));
    expect(await code(leaveTeam(db, { actor: who("ada"), teamId, now: NOW }, hooks))).toBe("LAST_MANAGER");
    expect(await code(rehearseLeave(db, { actor: who("ada"), teamId, now: NOW }))).toBe("LAST_MANAGER");
    expect(await inTeam("ada")).toBe(true);
    await db.update(membership).set({ isManager: true }).where(and(eq(membership.teamId, teamId), eq(membership.userId, "bob")));
    expect(await code(leaveTeam(db, { actor: who("bob"), teamId, now: NOW }, hooks))).toBe("OK");
    expect(await inTeam("bob")).toBe(false);
  });

  it("when the last two managers leave at once, one goes and the other is refused", async () => {
    const [a, b] = await Promise.all([
      code(leaveTeam(db, { actor: who("ada"), teamId, now: NOW }, hooks)),
      code(leaveTeam(db, { actor: who("bob"), teamId, now: NOW }, hooks)),
    ]);
    expect([a, b].sort()).toEqual(["LAST_MANAGER", "OK"]);
    const managers = await db.select().from(membership).where(and(eq(membership.teamId, teamId), eq(membership.isManager, true)));
    expect(managers).toHaveLength(1);
  });

  it("a member leaving twice at once leaves once", async () => {
    const results = await Promise.all([code(leaveTeam(db, { actor: who("cy"), teamId, now: NOW }, hooks)), code(leaveTeam(db, { actor: who("cy"), teamId, now: NOW }, hooks))]);
    expect(results.sort()).toEqual(["NOT_FOUND", "OK"]);
    expect(await events("team.member_left")).toHaveLength(1);
  });

  it("counts only managers who can act: a disabled one does not keep the team managed", async () => {
    await db.update(user).set({ disabledAt: new Date(NOW) }).where(eq(user.id, "bob"));
    expect(await code(leaveTeam(db, { actor: who("ada"), teamId, now: NOW }, hooks))).toBe("LAST_MANAGER");
    await db.update(user).set({ disabledAt: null }).where(eq(user.id, "bob"));
    expect(await code(leaveTeam(db, { actor: who("ada"), teamId, now: NOW }, hooks))).toBe("OK");
  });

  it("the preview gives up instead of waiting behind a booking that holds a host, and leaves nothing", async () => {
    await bookIntro(MON("09:00"));
    let release = () => {};
    let held = () => {};
    const holding = new Promise<void>((resolve) => (held = resolve));
    const holder = db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"host:dee"}))`);
      held();
      await new Promise<void>((resolve) => (release = resolve));
    });
    await holding;
    const started = Date.now();
    expect(await code(rehearseLeave(db, { actor: who("cy"), teamId, now: NOW }))).toBe("LOCKED");
    expect(Date.now() - started).toBeLessThan(10_000);
    release();
    await holder;
    expect(await inTeam("cy")).toBe(true);
  });

  it("lets a team that never had a manager lose its members", async () => {
    await db.update(membership).set({ isManager: false }).where(eq(membership.teamId, teamId));
    expect(await code(leaveTeam(db, { actor: who("cy"), teamId, now: NOW }, hooks))).toBe("OK");
  });
});

describe("a member's view of their team (TEAM-022)", () => {
  it("names the people by role and carries no email address, username or count", async () => {
    const view = await getMemberTeamView(db, who("cy"), teamId);
    expect(view.isManager).toBe(false);
    expect(view.people.map((p) => [p.name, p.isManager])).toEqual([["Ada", true], ["Bob", true], ["Cy", false], ["Dee", false]]);
    for (const p of view.people) expect(Object.keys(p).sort()).toEqual(["image", "isManager", "name", "userId"]);
    expect(Object.keys(view.team).sort()).toEqual(["id", "isPrivate", "logoUrl", "name", "slug"]);
    expect(JSON.stringify(view)).not.toContain("@");
  });

  it("lists the event types the team's public page lists, and no hidden, off or managed one", async () => {
    const off = await createTeamEventType(db, who("ada"), teamId, "collective", form({ title: "Off", slug: "off" }));
    await db.update(eventType).set({ enabled: false }).where(eq(eventType.id, off));
    await createTeamEventType(db, who("ada"), teamId, "collective", form({ title: "Secret", slug: "secret", hidden: true }));
    await createTeamEventType(db, who("ada"), teamId, "managed", form({ title: "Template", slug: "template" }));
    const view = await getMemberTeamView(db, who("dee"), teamId);
    expect(view.eventTypes.map((t) => t.slug)).toEqual(["intro"]);
    expect(Object.keys(view.eventTypes[0]).sort()).toEqual(["durationMinutes", "id", "slug", "title"]);
  });

  it("leaves out disabled accounts, and in a private team shows only the viewer", async () => {
    await db.update(user).set({ disabledAt: new Date(NOW) }).where(eq(user.id, "dee"));
    expect((await getMemberTeamView(db, who("cy"), teamId)).people.map((p) => p.userId)).toEqual(["ada", "bob", "cy"]);
    await db.update(team).set({ isPrivate: true }).where(eq(team.id, teamId));
    expect((await getMemberTeamView(db, who("cy"), teamId)).people.map((p) => p.userId)).toEqual(["cy"]);
  });

  it("is refused to anyone not in the team, an admin included, and reads no other team", async () => {
    await adminActor(db, "eve");
    expect(await code(getMemberTeamView(db, who("eve"), teamId))).toBe("NOT_FOUND");
    expect(await code(getMemberTeamView(db, { id: "eve", role: "admin" }, teamId))).toBe("NOT_FOUND");
    await db.insert(team).values({ id: "other", name: "Other", slug: "other" });
    expect(await code(getMemberTeamView(db, who("cy"), "other"))).toBe("NOT_FOUND");
    expect(await teamRoleOf(db, "cy", "other")).toBeNull();
    expect(await teamRoleOf(db, "cy", teamId)).toBe("member");
    expect(await teamRoleOf(db, "bob", teamId)).toBe("manager");
  });
});
