import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { booking, connectedCalendar, credential, eventType, eventTypeHost, eventTypeHostGroup, membership, routingForm, user, workflow } from "@/db/schema";
import { deleteAccount } from "@/features/account/server/service";
import { createBooking } from "@/features/bookings/server/service";
import { resolveBookingTarget } from "@/features/bookings/server/targets";
import { createEventType, duplicateEventType } from "@/features/event-types/server/service";
import { saveHolidaySetting } from "@/features/out-of-office/server/holidays";
import { oooFormSchema } from "@/features/out-of-office/schemas";
import { createOoo } from "@/features/out-of-office/server/service";
import { teamAvailability } from "@/features/teams/server/availability";
import { troubleshootableTeamEventTypes } from "@/features/teams/server/troubleshoot";
import { explainDay } from "@/features/bookings/server/explain";
import {
  createTeamEventType,
  deleteTeamEventType,
  findPublicTeamEventType,
  listPublicTeamEventTypes,
  listTeamEventTypes,
  setHosts,
  setManaged,
  setTeamEventTypeEnabled,
} from "@/features/teams/server/event-types";
import { hostsSchema, teamFormSchema } from "@/features/teams/schemas";
import { removeMember } from "@/features/teams/server/removal";
import {
  acceptInvitation,
  cancelInvitation,
  createTeam,
  deleteTeam,
  getTeam,
  inviteMember,
  listInvitations,
  listMembers,
  listMyInvitations,
  listMyTeams,
  setManager,
  updateTeam,
  updateTeamLimits,
} from "@/features/teams/server/service";
import { createTeamWorkflow, createWorkflow, deleteWorkflow, listTeamWorkflows, setWorkflowEnabled, updateWorkflow } from "@/features/workflows/server/service";
import { DEFAULT_REMINDER } from "@/features/workflows/schemas";
import { createCipher } from "@/lib/crypto/encryption";
import { testDatabase } from "./helpers";
import { adminActor, booker, code, form, manager, MON, NOW, world } from "./team-fixtures";
import type { TeamActor } from "@/features/teams/server/access";

const ADMINS = new Set(["ada"]);
/** The person acting, as a signed-in session would carry them (the server admins among them as admins). */
const who = (id: string): TeamActor => ({ id, role: ADMINS.has(id) ? "admin" : "user" });

const { db, close } = testDatabase();
afterAll(close);

/** "ada" is a server admin who is not in the team, "bob" its manager, "cy" and "dee" members. */
let teamId = "";
async function setup() {
  teamId = await world(db);
  await adminActor(db, "ada");
  await manager(db, teamId, "bob");
}

const noHooks = { onCancelled: async () => {}, onReassigned: async () => {} };
const noPayments = {
  payments: { enqueue: async () => {}, closeCheckout: null },
  emails: { appUrl: "https://meet.example", cipher: createCipher({ current: Buffer.alloc(32, 3).toString("base64") }), enqueue: async () => {} },
};
const rrHosts = (ids: string[]) => ({ hosts: ids.map((userId) => ({ userId, isFixed: false, weight: 100, priority: 2 })), roundRobinWindowDays: 30 });

async function bookTeam(slug: string, start: number, n = 1) {
  const target = (await resolveBookingTarget(db, { team: "acme", slug }))!;
  return createBooking(db, {
    host: target.host,
    hosts: target.hosts,
    hostsLabel: target.displayName,
    eventType: target.eventType,
    start,
    durationMin: 30,
    booker: booker(n),
    guests: [],
    now: NOW,
  });
}

describe("team settings and members (TEAM-001…003)", () => {
  beforeEach(setup);

  it("admins edit and delete the team, its manager reads it, members don't see it", async () => {
    const [acme] = await listMyTeams(db, "cy");
    expect(acme).toMatchObject({ name: "Acme", isManager: false });
    expect(await listMyTeams(db, "ada")).toEqual([]);
    expect(await code(getTeam(db, who("cy"), teamId))).toBe("FORBIDDEN");
    expect(await code(getTeam(db, who("eve"), teamId))).toBe("NOT_FOUND");
    expect(await getTeam(db, who("bob"), teamId)).toMatchObject({ isManager: true, inTeam: true });
    expect(await getTeam(db, who("ada"), teamId)).toMatchObject({ isManager: false, inTeam: false });
    expect((await listMembers(db, who("bob"), teamId)).map((m) => [m.userId, m.isManager]).toSorted()).toEqual([
      ["bob", true],
      ["cy", false],
      ["dee", false],
    ]);
    expect(await code(listMembers(db, who("cy"), teamId))).toBe("FORBIDDEN");
    expect(await code(listInvitations(db, who("bob"), teamId))).toBe("FORBIDDEN");

    const values = { name: "Acme Inc", slug: "acme-inc", logoUrl: null, brandColor: "#2563eb" };
    expect(await code(updateTeam(db, who("cy"), teamId, values))).toBe("FORBIDDEN");
    expect(await code(updateTeam(db, who("bob"), teamId, values))).toBe("FORBIDDEN");
    expect(await code(updateTeam(db, who("ada"), teamId, values))).toBe("OK");
    await createTeam(db, "ada", { name: "Other", slug: "other", logoUrl: null, brandColor: null });
    expect(await code(updateTeam(db, who("ada"), teamId, { ...values, slug: "other" }))).toBe("SLUG_TAKEN");

    expect(await code(deleteTeam(db, who("bob"), teamId, NOW))).toBe("FORBIDDEN");
    expect(await code(deleteTeam(db, who("ada"), teamId, NOW))).toBe("OK");
    expect(await listMyTeams(db, "cy")).toEqual([]);
  });

  it("a new team has nobody in it, not even its creator", async () => {
    const other = await createTeam(db, "ada", { name: "Other", slug: "other", logoUrl: null, brandColor: null });
    expect(await db.select().from(membership).where(eq(membership.teamId, other))).toEqual([]);
    expect(await getTeam(db, who("ada"), other)).toMatchObject({ name: "Other", inTeam: false });
  });

  it("team creation and invitations need a verified email; invitations can be cancelled", async () => {
    await db.update(user).set({ emailVerified: false }).where(eq(user.id, "eve"));
    expect(await code(createTeam(db, "eve", { name: "Spam", slug: "spam", logoUrl: null, brandColor: null }))).toBe("EMAIL_NOT_VERIFIED");
    await db.update(user).set({ emailVerified: false }).where(eq(user.id, "ada"));
    expect(await code(inviteMember(db, who("ada"), teamId, { email: "x@example.com" }, NOW))).toBe(
      "EMAIL_NOT_VERIFIED",
    );
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, "ada"));
    const { invitationId } = await inviteMember(db, who("ada"), teamId, { email: "x@example.com" }, NOW);
    expect(await code(cancelInvitation(db, who("cy"), teamId, invitationId))).toBe("FORBIDDEN");
    expect(await code(cancelInvitation(db, who("bob"), teamId, invitationId))).toBe("FORBIDDEN");
    await cancelInvitation(db, who("ada"), teamId, invitationId);
    expect(await listInvitations(db, who("ada"), teamId)).toEqual([]);
    expect(await code(cancelInvitation(db, who("ada"), teamId, invitationId))).toBe("INVITATION_NOT_FOUND");
  });

  it("an invitation always makes a plain team member", async () => {
    await inviteMember(db, who("ada"), teamId, { email: "eve@example.com" }, NOW);
    const eve = { id: "eve", email: "eve@example.com", emailVerified: true };
    const [invite] = await listMyInvitations(db, eve, NOW);
    await acceptInvitation(db, eve, invite.id, NOW);
    const [row] = await db.select().from(membership).where(eq(membership.userId, "eve"));
    expect(row.isManager).toBe(false);
  });
});

describe("team event types (TEAM-001/004/008)", () => {
  beforeEach(setup);

  it("lists, toggles and deletes; public pages skip templates, hidden and unbookable ones", async () => {
    const rr = await createTeamEventType(db, who("ada"), teamId, "round_robin", form());
    await createTeamEventType(db, who("ada"), teamId, "managed", form({ slug: "demo" }));
    await createTeamEventType(db, who("ada"), teamId, "collective", form({ slug: "secret", hidden: true }));
    expect((await listTeamEventTypes(db, who("bob"), teamId)).length).toBe(3);
    expect(await listTeamEventTypes(db, who("cy"), teamId)).toEqual([]);
    expect((await listPublicTeamEventTypes(db, teamId)).map((e) => e.slug)).toEqual(["intro"]);
    await setHosts(db, who("ada"), teamId, rr, rrHosts(["cy", "dee"]));
    expect((await findPublicTeamEventType(db, teamId, "intro"))?.hosts.map((h) => h.host.id)).toEqual(["cy", "dee"]);
    // A member sees the team event types they host, read only.
    expect((await listTeamEventTypes(db, who("cy"), teamId)).map((e) => e.id)).toEqual([rr]);
    // An unverified pool host is skipped; an unverified fixed host makes it unbookable.
    await db.update(user).set({ emailVerified: false }).where(eq(user.id, "dee"));
    expect((await findPublicTeamEventType(db, teamId, "intro"))?.hosts.map((h) => h.host.id)).toEqual(["cy"]);
    await setHosts(db, who("ada"), teamId, rr, {
      hosts: [{ userId: "dee", isFixed: true, weight: 100, priority: 2 }],
      roundRobinWindowDays: 30,
    });
    expect(await findPublicTeamEventType(db, teamId, "intro")).toBeNull();

    expect(await code(setTeamEventTypeEnabled(db, who("cy"), teamId, rr, false))).toBe("FORBIDDEN");
    await setTeamEventTypeEnabled(db, who("bob"), teamId, rr, false);
    expect(await listPublicTeamEventTypes(db, teamId)).toEqual([]);
    expect(await code(deleteTeamEventType(db, who("bob"), teamId, rr, NOW))).toBe("OK");
    expect(await code(deleteTeamEventType(db, who("bob"), teamId, rr, NOW))).toBe("NOT_FOUND");
  });

  it("deleting the team or its event type is refused with upcoming bookings; member copies survive the team", async () => {
    const template = await createTeamEventType(db, who("ada"), teamId, "managed", form({ slug: "demo" }));
    await setManaged(db, who("ada"), teamId, template, { lockedFields: ["title"], assignees: ["cy"], now: NOW });
    const [copy] = await db.select().from(eventType).where(eq(eventType.parentId, template));
    const cy = (await resolveBookingTarget(db, { username: "cy", slug: "demo" }))!;
    await createBooking(db, { host: cy.host, eventType: cy.eventType, start: MON("10:00"), durationMin: 30, booker: booker(), guests: [], now: NOW });
    expect(await code(deleteTeamEventType(db, who("ada"), teamId, template, NOW))).toBe(
      "FORBIDDEN:has_upcoming_bookings",
    );

    const rr = await createTeamEventType(db, who("ada"), teamId, "round_robin", form());
    await setHosts(db, who("ada"), teamId, rr, rrHosts(["dee"]));
    await bookTeam("intro", MON("10:00"));
    expect(await code(deleteTeam(db, who("ada"), teamId, NOW))).toBe("FORBIDDEN:has_upcoming_bookings");
    await db.update(booking).set({ status: "cancelled" }).where(eq(booking.eventTypeId, rr));
    expect(await code(deleteTeam(db, who("ada"), teamId, NOW))).toBe("OK");
    // cy's copy (and its booking) is still there, detached and switched off.
    const [kept] = await db.select().from(eventType).where(eq(eventType.id, copy.id));
    expect(kept).toMatchObject({ parentId: null, enabled: false });
    expect((await db.select().from(booking).where(eq(booking.eventTypeId, copy.id))).length).toBe(1);
  });

  it("a managed copy duplicated by a manager who has one is a plain event type, and copies get no extra reminder", async () => {
    const template = await createTeamEventType(db, who("ada"), teamId, "managed", form({ slug: "demo" }));
    await setManaged(db, who("ada"), teamId, template, { lockedFields: ["title"], assignees: ["bob", "bob"], now: NOW });
    const [copy] = await db.select().from(eventType).where(eq(eventType.parentId, template));
    expect(await db.select().from(workflow).where(eq(workflow.eventTypeId, copy.id))).toEqual([]);
    const dup = await duplicateEventType(db, { id: "bob", role: "user" }, copy.id);
    const [row] = await db.select().from(eventType).where(eq(eventType.id, dup));
    expect(row).toMatchObject({ parentId: null, teamId: null, slug: "demo-copy" });
    // (A member's own copy can't be duplicated: managed-copy-lock.int.test.ts.) Template edits still reach the copy (no slug clash with the duplicate).
    expect(
      await code(
        setManaged(db, who("ada"), teamId, template, {
          lockedFields: ["title", "durations"],
          assignees: ["bob"],
          now: NOW,
        }),
      ),
    ).toBe("OK");
  });

  it("assigning a member whose URL is taken fails without saving anything", async () => {
    await createEventType(db, "dee", form({ slug: "demo" }));
    const template = await createTeamEventType(db, who("ada"), teamId, "managed", form({ slug: "demo" }));
    expect(
      await code(
        setManaged(db, who("ada"), teamId, template, { lockedFields: ["title"], assignees: ["dee"], now: NOW }),
      ),
    ).toBe("SLUG_TAKEN:dee");
    const [row] = await db.select().from(eventType).where(eq(eventType.id, template));
    expect(row.lockedFields).toEqual([]);
  });
});

describe("workflows and team resources are safe when people leave (NTF-007, ADM-006)", () => {
  beforeEach(setup);

  it("team event types only take team workflows, managed by the team's current managers", async () => {
    const et = await createTeamEventType(db, who("bob"), teamId, "collective", form());
    // The creator's personal workflow API can't attach to a team event type.
    expect(
      await code(
        createWorkflow(db, who("bob"), et, { ...DEFAULT_REMINDER, recipient: "address", address: "spy@example.com" }),
      ),
    ).toBe("NOT_FOUND");
    const wf = await createTeamWorkflow(db, who("bob"), teamId, { ...DEFAULT_REMINDER, name: "Follow-up" });
    expect(await code(updateWorkflow(db, who("ada"), wf, { ...DEFAULT_REMINDER, name: "Renamed" }))).toBe("OK");
    expect(await code(setWorkflowEnabled(db, who("cy"), wf, false))).toBe("NOT_FOUND");
    await setManager(db, who("ada"), teamId, "bob", false);
    expect(await code(deleteWorkflow(db, who("bob"), wf))).toBe("NOT_FOUND");
    expect(await code(listTeamWorkflows(db, who("bob"), teamId))).toBe("FORBIDDEN");
    expect(await code(deleteWorkflow(db, who("ada"), wf))).toBe("OK");
  });

  it("deleting an account keeps the team's event types, workflows and forms, recorded against an admin", async () => {
    const et = await createTeamEventType(db, who("bob"), teamId, "round_robin", form());
    await setHosts(db, who("bob"), teamId, et, rrHosts(["cy", "dee"]));
    const created = await bookTeam("intro", MON("10:00"));
    await createTeamWorkflow(db, who("bob"), teamId, { ...DEFAULT_REMINDER, name: "Bob's" });
    await db.insert(routingForm).values({ id: "rf1", ownerUserId: "bob", teamId, name: "Qualify", fallback: { kind: "message", message: "Hi" } });

    await deleteAccount(db, "bob", NOW, noPayments);
    const [kept] = await db.select().from(eventType).where(eq(eventType.id, et));
    expect(kept.ownerUserId).toBe("ada");
    expect((await db.select().from(booking).where(eq(booking.id, created.booking.id)))[0].status).toBe("accepted");
    expect((await db.select().from(workflow).where(eq(workflow.teamId, teamId))).map((w) => w.ownerUserId)).toEqual(["ada", "ada"]);
    expect((await db.select().from(routingForm).where(eq(routingForm.id, "rf1")))[0].ownerUserId).toBe("ada");
    // Nothing changes hands inside the team: nobody is made a manager.
    expect((await db.select().from(membership).where(eq(membership.teamId, teamId))).map((m) => [m.userId, m.isManager]).toSorted()).toEqual([["cy", false], ["dee", false]]);
  });

  it("deleting an account only removes its memberships; a team left with nobody stays", async () => {
    await deleteAccount(db, "cy", NOW, noPayments);
    await deleteAccount(db, "dee", NOW, noPayments);
    await deleteAccount(db, "bob", NOW, noPayments);
    expect(await db.select().from(membership).where(eq(membership.teamId, teamId))).toEqual([]);
    expect(await getTeam(db, who("ada"), teamId)).toMatchObject({ name: "Acme" });
  });
});

describe("team booking limits (TEAM-017)", () => {
  beforeEach(setup);

  it("a manager saves the team limits, a member gets FORBIDDEN", async () => {
    const limits = { bookingLimits: { day: 3 }, durationLimits: { week: 600 } };
    expect(await code(updateTeamLimits(db, who("cy"), teamId, limits))).toBe("FORBIDDEN");
    expect((await getTeam(db, who("bob"), teamId)).bookingLimits).toEqual({});
    expect(await code(updateTeamLimits(db, who("bob"), teamId, limits))).toBe("OK");
    const saved = await getTeam(db, who("ada"), teamId);
    expect([saved.bookingLimits, saved.durationLimits]).toEqual([{ day: 3 }, { week: 600 }]);
  });

  it("the form schema validates the limits and treats them as optional", () => {
    const base = { name: "Acme", slug: "acme" };
    expect(teamFormSchema.parse(base).bookingLimits).toBeUndefined();
    expect(teamFormSchema.safeParse({ ...base, bookingLimits: { day: 0 } }).success).toBe(false);
    expect(teamFormSchema.safeParse({ ...base, durationLimits: { fortnight: 2 } }).success).toBe(false);
  });
});

describe("member removal edge cases (TEAM-002)", () => {
  beforeEach(setup);

  it("a booking at its event type's daily limit can still move to another host", async () => {
    const et = await createTeamEventType(db, who("ada"), teamId, "round_robin", form({ bookingLimits: { day: 1 } }));
    await setHosts(db, who("ada"), teamId, et, {
      hosts: [
        { userId: "cy", isFixed: false, weight: 100, priority: 4 },
        { userId: "dee", isFixed: false, weight: 100, priority: 2 },
      ],
      roundRobinWindowDays: 30,
    });
    const created = await bookTeam("intro", MON("10:00"));
    expect(created.booking.organizerId).toBe("cy");
    const result = await removeMember(
      db,
      { actorId: who("ada"), teamId, userId: "cy", futureBookings: "reassign", now: NOW },
      noHooks,
    );
    expect(result).toEqual({ cancelled: 0, reassigned: 1 });
    expect((await db.select().from(booking).where(eq(booking.id, created.booking.id)))[0].organizerId).toBe("dee");
  });

  it("pending requests change hands quietly (no confirmation email for an unconfirmed booking)", async () => {
    const et = await createTeamEventType(db, who("ada"), teamId, "round_robin", form({ requiresConfirmation: true }));
    await setHosts(db, who("ada"), teamId, et, {
      hosts: [
        { userId: "cy", isFixed: false, weight: 100, priority: 4 },
        { userId: "dee", isFixed: false, weight: 100, priority: 2 },
      ],
      roundRobinWindowDays: 30,
    });
    const created = await bookTeam("intro", MON("10:00"));
    expect(created.booking.status).toBe("pending");
    const reassigned: string[] = [];
    await removeMember(
      db,
      { actorId: who("ada"), teamId, userId: "cy", futureBookings: "reassign", now: NOW },
      { ...noHooks, onReassigned: async (_tx, row) => void reassigned.push(row.id) },
    );
    expect(reassigned).toEqual([]);
    expect((await db.select().from(booking).where(eq(booking.id, created.booking.id)))[0]).toMatchObject({ organizerId: "dee", status: "pending" });
  });

  it("a removed member's own workflows on the team's event types go with them", async () => {
    const et = await createTeamEventType(db, who("ada"), teamId, "round_robin", form());
    await db.insert(workflow).values({ id: "legacy", ownerUserId: "cy", eventTypeId: et, name: "W", subject: "S", body: "B", recipient: "attendees", trigger: "booking_created" });
    await removeMember(db, { actorId: who("ada"), teamId, userId: "cy", futureBookings: "cancel", now: NOW }, noHooks);
    expect(await db.select().from(workflow).where(eq(workflow.id, "legacy"))).toEqual([]);
  });

  it("a removed host can't be booked anymore, even by a stale page", async () => {
    const et = await createTeamEventType(db, who("ada"), teamId, "round_robin", form());
    await setHosts(db, who("ada"), teamId, et, rrHosts(["cy"]));
    const stale = (await resolveBookingTarget(db, { team: "acme", slug: "intro" }))!;
    await removeMember(db, { actorId: who("ada"), teamId, userId: "cy", futureBookings: "cancel", now: NOW }, noHooks);
    await expect(
      createBooking(db, { host: stale.host, hosts: stale.hosts, eventType: stale.eventType, start: MON("10:00"), durationMin: 30, booker: booker(), guests: [], now: NOW }),
    ).rejects.toMatchObject({ code: "SLOT_UNAVAILABLE" });
  });
});

describe("troubleshooter for team managers (AVL-008)", () => {
  beforeEach(setup);

  it("managers see their teams' event types; a member's other meetings show without titles", async () => {
    const et = await createTeamEventType(db, who("ada"), teamId, "round_robin", form());
    await setHosts(db, who("ada"), teamId, et, rrHosts(["cy"]));
    expect((await troubleshootableTeamEventTypes(db, who("bob"))).map((e) => e.id)).toEqual([et]);
    expect(await troubleshootableTeamEventTypes(db, who("cy"))).toEqual([]);
    // cy has a private meeting at 10:00.
    await createEventType(db, "cy", form({ title: "Therapy", slug: "own" }));
    const own = (await resolveBookingTarget(db, { username: "cy", slug: "own" }))!;
    await createBooking(db, { host: own.host, eventType: own.eventType, start: MON("10:00"), durationMin: 30, booker: booker(), guests: [], now: NOW });
    const [teamType] = await troubleshootableTeamEventTypes(db, who("bob"));
    const result = await explainDay(db, { host: own.host, eventType: teamType, date: "2026-10-05", now: NOW, scheduleId: null, revealSources: false });
    const ten = result.slots.find((s) => s.start === MON("10:00"))!;
    expect(ten).toMatchObject({ status: "booking_conflict" });
    expect(ten.source).toBeUndefined();
    expect(result.slots.find((s) => s.start === MON("08:00"))).toMatchObject({ status: "outside_working_hours", source: "Schedule “Working hours”" });
  });
});

describe("team availability view (TEAM-010)", () => {
  beforeEach(setup);

  it("shows members' working hours and busy blocks, without meeting details", async () => {
    const et = await createTeamEventType(db, who("ada"), teamId, "collective", form());
    await setHosts(db, who("ada"), teamId, et, {
      hosts: [{ userId: "cy", isFixed: true, weight: 100, priority: 2 }],
      roundRobinWindowDays: 30,
    });
    await bookTeam("intro", MON("10:00"));
    const day = { start: MON("00:00"), end: MON("00:00") + 86_400_000 };
    expect(await code(teamAvailability(db, who("eve"), teamId, day))).toBe("NOT_FOUND");
    expect(await code(teamAvailability(db, who("dee"), teamId, day))).toBe("FORBIDDEN");
    expect((await teamAvailability(db, who("ada"), teamId, day)).length).toBe(3);
    const view = await teamAvailability(db, who("bob"), teamId, day, () => async () => [
      { start: MON("15:00"), end: MON("16:00"), ref: "secret-calendar" },
    ]);
    const cy = view.find((m) => m.userId === "cy")!;
    expect(cy.working).toEqual([{ start: MON("09:00"), end: MON("17:00") }]);
    expect(cy.busy).toEqual([
      { start: MON("10:00"), end: MON("10:30") },
      { start: MON("15:00"), end: MON("16:00") },
    ]);
    expect(Object.keys(cy.busy[0])).toEqual(["start", "end"]);
    expect(view.map((m) => m.name).toSorted()).toEqual(["Bob", "Cy", "Dee"]);
  });

  it("says when a member's time is blocked only because their calendar cannot be read, and nothing more about it", async () => {
    const et = await createTeamEventType(db, who("ada"), teamId, "collective", form());
    await setHosts(db, who("ada"), teamId, et, {
      hosts: [{ userId: "cy", isFixed: true, weight: 100, priority: 2 }],
      roundRobinWindowDays: 30,
    });
    await bookTeam("intro", MON("10:00"));
    const day = { start: MON("00:00"), end: MON("00:00") + 86_400_000 };
    const view = await teamAvailability(db, who("bob"), teamId, day, (userId) =>
      userId === "cy" ? async () => [{ start: day.start, end: day.end, ref: "secret-calendar", unreadable: true as const }] : undefined,
    );
    const cy = view.find((m) => m.userId === "cy")!;
    // Their own bookings still show as busy; the rest of the day is the calendar that can't be read.
    expect(cy.busy).toEqual([{ start: MON("10:00"), end: MON("10:30") }]);
    expect(cy.unreadable).toEqual([{ start: day.start, end: day.end }]);
    expect(Object.keys(cy.unreadable[0])).toEqual(["start", "end"]);
    expect(view.find((m) => m.userId === "dee")!.unreadable).toEqual([]);
  });

  it("says when a member's calendar is not checked because it waits to be connected again, and nothing more about it", async () => {
    const day = { start: MON("00:00"), end: MON("00:00") + 86_400_000 };
    const connect = async (userId: string, id: string, checkConflicts: boolean, invalid: boolean) => {
      await db.insert(credential).values({ id, userId, provider: "caldav", label: `${id}@dav.example`, encryptedPayload: "x", invalidAt: invalid ? new Date() : null, lastError: invalid ? "secret reason" : null });
      await db.insert(connectedCalendar).values({ id: `${id}-cal`, credentialId: id, userId, externalId: "/work/", name: "Secret calendar", checkConflicts });
    };
    await connect("cy", "cy-lost", true, true); // waits for a reconnect, and was checked: bookings may now overlap it
    await connect("dee", "dee-lost", false, true); // waits for a reconnect, but nothing checked it
    await connect("bob", "bob-ok", true, false);
    const view = await teamAvailability(db, who("bob"), teamId, day);
    const by = (id: string) => view.find((m) => m.userId === id)!;
    expect(by("cy").unchecked).toBe(true);
    expect([by("dee").unchecked, by("bob").unchecked]).toEqual([false, false]);
    // Nothing else about it: no calendar, account, provider or reason.
    expect(JSON.stringify(by("cy"))).not.toMatch(/Secret|dav\.example|caldav|secret reason|cy-lost/);
  });

  it("shows a member's time off where booking offers them nothing, without its reason or note", async () => {
    // cy is away all Monday, with a reason and a note only cy and the team's managers may read.
    await createOoo(db, "cy", "cy", oooFormSchema.parse({ startDate: "2026-10-05", endDate: "2026-10-05", reason: "sick", notes: "Private note" }), { now: NOW });
    const day = { start: MON("00:00"), end: MON("00:00") + 86_400_000 };
    for (const viewer of ["bob", "ada"]) {
      const view = await teamAvailability(db, who(viewer), teamId, day);
      const by = (id: string) => view.find((m) => m.userId === id)!;
      expect(by("cy").timeOff).toEqual([day]);
      // Their working hours are not offered that day, so the grid does not show them as open.
      expect(by("cy").working).toEqual([]);
      expect(Object.keys(by("cy").timeOff[0])).toEqual(["start", "end"]);
      expect(JSON.stringify(by("cy"))).not.toMatch(/sick|Private note/);
      // Someone who is not away keeps their day as it was.
      expect(by("dee").timeOff).toEqual([]);
      expect(by("dee").working).toEqual([{ start: MON("09:00"), end: MON("17:00") }]);
    }
    // As booking sees it: none of cy's Monday is offered, because cy is away.
    await createEventType(db, "cy", form({ title: "Chat", slug: "own" }));
    const own = (await resolveBookingTarget(db, { username: "cy", slug: "own" }))!;
    const explained = await explainDay(db, { host: own.host, eventType: own.eventType, date: "2026-10-05", now: NOW });
    expect(explained.slots.filter((s) => s.status === "available")).toEqual([]);
    expect(explained.slots.find((s) => s.start === MON("10:00"))).toMatchObject({ status: "ooo" });
  });

  it("shows a member's public holidays as time off, as booking does", async () => {
    // Saturday 3 October is a public holiday in Germany.
    await saveHolidaySetting(db, "dee", { countryCode: "DE", disabledDates: [] });
    const saturday = { start: Date.parse("2026-10-03T00:00:00Z"), end: Date.parse("2026-10-04T00:00:00Z") };
    const view = await teamAvailability(db, who("bob"), teamId, saturday);
    expect(view.find((m) => m.userId === "dee")!.timeOff).toEqual([saturday]);
    expect(view.find((m) => m.userId === "cy")!.timeOff).toEqual([]);
  });

  it("stays closed to the team's members and to managers of another team", async () => {
    await createOoo(db, "cy", "cy", oooFormSchema.parse({ startDate: "2026-10-05", endDate: "2026-10-05" }), { now: NOW });
    const other = await createTeam(db, "ada", { name: "Other", slug: "other", logoUrl: null, brandColor: null });
    await manager(db, other, "eve");
    const day = { start: MON("00:00"), end: MON("00:00") + 86_400_000 };
    expect(await code(teamAvailability(db, who("dee"), teamId, day))).toBe("FORBIDDEN");
    expect(await code(teamAvailability(db, who("cy"), teamId, day))).toBe("FORBIDDEN");
    expect(await code(teamAvailability(db, who("eve"), teamId, day))).toBe("NOT_FOUND");
    // eve's own team opens for her, and shows nothing of acme's people.
    expect((await teamAvailability(db, who("eve"), other, day)).map((m) => m.userId)).toEqual(["eve"]);
  });
});

describe("round-robin groups and distribution options (TEAM-014, TEAM-015)", () => {
  beforeEach(setup);
  const h = (userId: string, groupIndex: number | null = null) => ({ userId, isFixed: false, weight: 100, priority: 2, groupIndex });
  const make = async () => {
    const rr = await createTeamEventType(db, who("ada"), teamId, "round_robin", form());
    return { rr };
  };

  it("a manager saves two groups and the hosts land in them; a member is forbidden", async () => {
    const { rr } = await make();
    await setHosts(db, who("ada"), teamId, rr, {
      hosts: [h("cy", 0), h("dee", 1), h("bob")],
      groups: [{ name: "AE" }, { name: "SE" }],
      roundRobinWindowDays: 30,
    });
    const groups = await db.select().from(eventTypeHostGroup).where(eq(eventTypeHostGroup.eventTypeId, rr));
    expect(groups.toSorted((a, b) => a.position - b.position).map((g) => g.name)).toEqual(["AE", "SE"]);
    const byUser = Object.fromEntries((await db.select().from(eventTypeHost).where(eq(eventTypeHost.eventTypeId, rr))).map((r) => [r.userId, r.groupId]));
    const id = (n: string) => groups.find((g) => g.name === n)!.id;
    expect(byUser).toEqual({ cy: id("AE"), dee: id("SE"), bob: null });
    // Saving again with ids keeps the group; dropping one deletes it.
    await setHosts(db, who("ada"), teamId, rr, {
      hosts: [h("cy", 0)],
      groups: [{ id: id("AE"), name: "Sales" }],
      roundRobinWindowDays: 30,
    });
    const after = await db.select().from(eventTypeHostGroup).where(eq(eventTypeHostGroup.eventTypeId, rr));
    expect(after.map((g) => [g.id, g.name])).toEqual([[id("AE"), "Sales"]]);
    expect(await code(setHosts(db, who("cy"), teamId, rr, rrHosts(["cy"])))).toBe("FORBIDDEN");
  });

  it("rejects more than 10 groups and a host pointing at a missing group", () => {
    const base = { hosts: [h("cy")], roundRobinWindowDays: 30 };
    const groups = Array.from({ length: 11 }, (_, i) => ({ name: `g${i}` }));
    expect(hostsSchema.safeParse({ ...base, groups }).success).toBe(false);
    expect(hostsSchema.safeParse({ ...base, groups: groups.slice(0, 10) }).success).toBe(true);
    expect(hostsSchema.safeParse({ hosts: [h("cy", 1)], groups: [{ name: "A" }], roundRobinWindowDays: 30 }).success).toBe(false);
    expect(hostsSchema.safeParse({ hosts: [h("cy", 0)], groups: [], roundRobinWindowDays: 30 }).success).toBe(false);
    expect(hostsSchema.safeParse({ ...base, maxLead: 0 }).success).toBe(false);
    expect(hostsSchema.safeParse({ ...base, maxLead: 1001 }).success).toBe(false);
  });

  it("all the distribution options round-trip", async () => {
    const { rr } = await make();
    const opts = { ordering: "priority_first", weightsEnabled: false, reset: "week", basis: "created", includeNoShows: false, adjustNewHosts: true, maxLead: 7 } as const;
    await setHosts(db, who("ada"), teamId, rr, { ...rrHosts(["cy"]), ...opts });
    const [row] = await db.select().from(eventType).where(eq(eventType.id, rr));
    expect([
      row.roundRobinOrdering,
      row.roundRobinWeightsEnabled,
      row.roundRobinReset,
      row.roundRobinBasis,
      row.roundRobinIncludeNoShows,
      row.roundRobinAdjustNewHosts,
      row.roundRobinMaxLead,
    ]).toEqual(["priority_first", false, "week", "created", false, true, 7]);
    await setHosts(db, who("ada"), teamId, rr, {
      ...rrHosts(["cy"]),
      ...hostsSchema.parse({ hosts: [] }),
      roundRobinWindowDays: 30,
    });
    const [reset] = await db.select().from(eventType).where(eq(eventType.id, rr));
    expect([reset.roundRobinOrdering, reset.roundRobinReset, reset.roundRobinMaxLead]).toEqual([
      "weighted_load",
      "rolling",
      null,
    ]);
  });

  it("saving the hosts again keeps every existing host's addedAt", async () => {
    const { rr } = await make();
    await setHosts(db, who("ada"), teamId, rr, { ...rrHosts(["cy"]), now: 1_000_000 });
    await setHosts(db, who("ada"), teamId, rr, { ...rrHosts(["cy", "dee"]), now: 2_000_000 });
    const rows = await db.select().from(eventTypeHost).where(eq(eventTypeHost.eventTypeId, rr));
    const at = Object.fromEntries(rows.map((r) => [r.userId, r.addedAt.getTime()]));
    expect(at).toEqual({ cy: 1_000_000, dee: 2_000_000 });
  });
});
