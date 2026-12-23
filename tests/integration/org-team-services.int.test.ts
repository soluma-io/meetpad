import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { membership, teamInvitation, workflowStep } from "@/db/schema";
import { attributeInputSchema } from "@/features/attributes/schemas";
import { listAttributes, saveAttribute, setMemberAttributes } from "@/features/attributes/server/service";
import { listReassignCandidates, reassignBooking } from "@/features/bookings/server/reassign";
import { cancelByTeamAdmin, createBooking } from "@/features/bookings/server/service";
import { resolveBookingTarget } from "@/features/bookings/server/targets";
import { countTeamBookings, listTeamBookings } from "@/features/bookings/server/team-list";
import { insightsFilterSchema } from "@/features/insights/schemas";
import { rangeOf } from "@/features/insights/range";
import { kpis } from "@/features/insights/server/queries";
import { resolveScope } from "@/features/insights/server/scope";
import { oooFormSchema } from "@/features/out-of-office/schemas";
import { createOoo } from "@/features/out-of-office/server/service";
import { routingFormSchema } from "@/features/routing-forms/schemas";
import {
  createForm,
  getManagedForm,
  listForms,
  listManageableTeams,
  updateForm,
} from "@/features/routing-forms/server/service";
import { createTeamSchedule, listTeamSchedules } from "@/features/schedules/server/team-schedules";
import { teamAvailability } from "@/features/teams/server/availability";
import {
  createTeamEventType,
  deleteTeamEventType,
  getTeamEventType,
  setHosts,
  setManaged,
  setTeamEventTypeEnabled,
  updateTeamEventType,
} from "@/features/teams/server/event-types";
import { createInviteLink, importInvitesCsv } from "@/features/teams/server/invites";
import { loadMemberActivity } from "@/features/teams/server/overview";
import { removeMember } from "@/features/teams/server/removal";
import { addMember, deleteTeam, getTeam, inviteMember, listMembers, setManager, updateTeam, updateTeamLimits } from "@/features/teams/server/service";
import { createTeamWorkflow, duplicateWorkflow, listTeamWorkflows, updateWorkflow } from "@/features/workflows/server/service";
import { workflowInputSchema } from "@/features/workflows/schemas";
import { createCipher } from "@/lib/crypto/encryption";
import { testDatabase } from "./helpers";
import { adminActor, booker, code, form, manager, MON, NOW, person, world } from "./team-fixtures";
import type { TeamActor } from "@/features/teams/server/access";

const ADMINS = new Set(["ada", "fay"]);
/** The person acting, as a signed-in session would carry them (the server admins among them as admins). */
const who = (id: string): TeamActor => ({ id, role: ADMINS.has(id) ? "admin" : "user" });
/** The same person acting through an app: never with admin rights. */
const viaApp = (id: string): TeamActor => ({ ...who(id), viaApp: true });

/**
 * The team services on the organization model: admins decide what a team is and who is in it, a
 * team's managers run how it works, and members of the team do neither.
 */

const { db, close } = testDatabase();
afterAll(close);

const cipher = createCipher({ current: Buffer.alloc(32, 7).toString("base64") });
const noHooks = { onCancelled: async () => {}, onReassigned: async () => {} };
const rr = (ids: string[]) => ({ hosts: ids.map((userId) => ({ userId, isFixed: false, weight: 100, priority: 2 })), roundRobinWindowDays: 30 });
const HOURS = { name: "Support hours", timeZone: "UTC", rules: [{ weekday: 1, start: "10:00", end: "12:00" }], overrides: [] };
const email = { kind: "email", recipient: "host", subject: "Booked", body: "A booking came in." };
const hook = (url = "https://hooks.example.com/in", id?: string) => ({ kind: "webhook", url, ...(id && { id }) });
const workflowWith = (steps: unknown[], name = "Notify") =>
  workflowInputSchema.parse({ name, trigger: "booking_created", offsetMinutes: 0, enabled: true, steps });

/** Each refusal paired with its label, so a failure names the action that got through. */
async function refusals(cases: Record<string, () => Promise<unknown>>) {
  return Promise.all(Object.entries(cases).map(async ([label, run]) => [label, await code(run())]));
}

let teamId = "";
let et = "";

/**
 * "ada" is a server admin who is not in the team, "fay" a server admin who is a plain team member,
 * "bob" the team's manager, "cy" and "dee" members, "eve" an outsider.
 */
beforeEach(async () => {
  teamId = await world(db);
  await adminActor(db, "ada");
  await manager(db, teamId, "bob");
  await person(db, "fay", "Fay");
  await db.insert(membership).values({ teamId, userId: "fay" });
  await adminActor(db, "fay");
  et = await createTeamEventType(db, who("bob"), teamId, "round_robin", form());
  await setHosts(db, who("bob"), teamId, et, rr(["cy", "dee"]));
});

async function bookTeam(start: number, n = 1) {
  const target = (await resolveBookingTarget(db, { team: "acme", slug: "intro" }))!;
  const created = await createBooking(db, { host: target.host, hosts: target.hosts, hostsLabel: target.displayName, eventType: target.eventType, start, durationMin: 30, booker: booker(n), guests: [], now: NOW });
  return created.booking;
}

describe("a manager cannot do what is an admin's", () => {
  it("refuses membership, identity, deletion and every kind of invite", async () => {
    const identity = { name: "Acme Inc", slug: "acme-inc", logoUrl: null, brandColor: null };
    expect(
      await refusals({
        "add a member": () => addMember(db, who("bob"), teamId, "eve"),
        "remove a member": () =>
          removeMember(db, { actorId: who("bob"), teamId, userId: "cy", futureBookings: "cancel", now: NOW }, noHooks),
        "remove themselves": () =>
          removeMember(db, { actorId: who("bob"), teamId, userId: "bob", futureBookings: "cancel", now: NOW }, noHooks),
        "make someone a manager": () => setManager(db, who("bob"), teamId, "cy", true),
        "unassign themselves": () => setManager(db, who("bob"), teamId, "bob", false),
        "change the team's identity": () => updateTeam(db, who("bob"), teamId, identity),
        "delete the team": () => deleteTeam(db, who("bob"), teamId, NOW),
        "invite by email": () => inviteMember(db, who("bob"), teamId, { email: "new@example.com" }, NOW),
        "make an invite link": () =>
          createInviteLink(
            db,
            cipher,
            who("bob"),
            teamId,
            { expiresInDays: 7, maxUses: null },
            NOW,
            "https://cal.test",
          ),
        "invite from a CSV file": () => importInvitesCsv(db, who("bob"), teamId, "email\nnew@example.com\n", NOW),
      }),
    ).toEqual([
      ["add a member", "FORBIDDEN"],
      ["remove a member", "FORBIDDEN"],
      ["remove themselves", "FORBIDDEN"],
      ["make someone a manager", "FORBIDDEN"],
      ["unassign themselves", "FORBIDDEN"],
      ["change the team's identity", "FORBIDDEN"],
      ["delete the team", "FORBIDDEN"],
      ["invite by email", "FORBIDDEN"],
      ["make an invite link", "FORBIDDEN"],
      ["invite from a CSV file", "FORBIDDEN"],
    ]);
    expect(await db.$count(teamInvitation)).toBe(0);
    expect((await db.select().from(membership).where(eq(membership.teamId, teamId))).map((m) => m.userId).toSorted()).toEqual(["bob", "cy", "dee", "fay"]);
  });

  it("lets an admin outside the team do all of it, but never through an app", async () => {
    await inviteMember(db, who("ada"), teamId, { email: "eve@example.com" }, NOW);
    expect(await code(addMember(db, viaApp("ada"), teamId, "eve"))).toBe("NOT_FOUND");
    expect(await code(addMember(db, who("ada"), teamId, "eve", { isManager: true }))).toBe("OK");
    expect(await code(addMember(db, who("ada"), teamId, "eve"))).toBe("ALREADY_MEMBER");
    // Adding someone settles their pending invitation.
    expect(await db.$count(teamInvitation)).toBe(0);
    expect(await code(setManager(db, who("ada"), teamId, "bob", false))).toBe("OK");
    const managers = await db.select({ userId: membership.userId }).from(membership).where(and(eq(membership.teamId, teamId), eq(membership.isManager, true)));
    expect(managers.map((m) => m.userId)).toEqual(["eve"]);
    expect(
      await code(
        removeMember(db, { actorId: who("ada"), teamId, userId: "eve", futureBookings: "cancel", now: NOW }, noHooks),
      ),
    ).toBe("OK");
  });

  it("keeps webhook steps out of a manager's workflows", async () => {
    expect(await code(createTeamWorkflow(db, who("bob"), teamId, workflowWith([email, hook()]), cipher))).toBe(
      "FORBIDDEN",
    );
    expect(await code(createTeamWorkflow(db, who("bob"), teamId, workflowWith([email]), cipher))).toBe("OK");

    // An admin adds one; the manager may keep it as it is, or remove it, but not point it elsewhere.
    const id = await createTeamWorkflow(db, who("ada"), teamId, workflowWith([email, hook()]), cipher);
    const steps = await db.select().from(workflowStep).where(eq(workflowStep.workflowId, id));
    const emailId = steps.find((s) => s.kind === "email")!.id;
    const hookId = steps.find((s) => s.kind === "webhook")!.id;
    const keep = workflowWith([{ ...email, id: emailId }, hook(undefined, hookId)], "Renamed");
    expect(await code(updateWorkflow(db, who("bob"), id, keep, cipher))).toBe("OK");
    expect(
      await code(
        updateWorkflow(
          db,
          who("bob"),
          id,
          workflowWith([{ ...email, id: emailId }, hook("https://evil.example.com/x", hookId)]),
          cipher,
        ),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await code(
        updateWorkflow(
          db,
          who("bob"),
          id,
          workflowWith([{ ...email, id: emailId }, hook("https://hooks.example.com/in")]),
          cipher,
        ),
      ),
    ).toBe("FORBIDDEN");
    expect(await code(duplicateWorkflow(db, who("bob"), id, cipher))).toBe("FORBIDDEN");
    expect(await code(duplicateWorkflow(db, who("ada"), id, cipher))).toBe("OK");
    expect(await code(updateWorkflow(db, who("bob"), id, workflowWith([{ ...email, id: emailId }]), cipher))).toBe(
      "OK",
    );
    expect((await db.select().from(workflowStep).where(eq(workflowStep.workflowId, id))).map((s) => s.kind)).toEqual(["email"]);
  });
});

describe("a member of the team runs none of it", () => {
  it("refuses every manage action", async () => {
    const booking = await bookTeam(MON("10:00"));
    const day = { start: MON("00:00"), end: MON("00:00") + 86_400_000 };
    const insights = insightsFilterSchema.parse({ from: "2026-10-05", to: "2026-10-11", teamId });
    const attribute = attributeInputSchema.parse({ name: "Level", slug: "level", type: "text" });
    const teamForm = routingFormSchema.parse({ name: "Qualify", fields: [{ key: "team", label: "Team", type: "text", required: false }], rules: [], fallback: { kind: "event_type", eventTypeId: et } });
    const cases: Record<string, () => Promise<unknown>> = {
      "read the team": () => getTeam(db, who("cy"), teamId),
      "list its members": () => listMembers(db, who("cy"), teamId),
      "see member activity": () => loadMemberActivity(db, who("cy"), teamId, { today: day, week: day }),
      "see the availability grid": () => teamAvailability(db, who("cy"), teamId, day),
      "create an event type": () => createTeamEventType(db, who("cy"), teamId, "collective", form({ slug: "x" })),
      "open an event type": () => getTeamEventType(db, who("cy"), teamId, et),
      "edit an event type": () => updateTeamEventType(db, who("cy"), teamId, et, form()),
      "switch an event type off": () => setTeamEventTypeEnabled(db, who("cy"), teamId, et, false),
      "delete an event type": () => deleteTeamEventType(db, who("cy"), teamId, et, NOW),
      "set the hosts": () => setHosts(db, who("cy"), teamId, et, rr(["cy"])),
      "set managed assignees": () =>
        setManaged(db, who("cy"), teamId, et, { lockedFields: [], assignees: ["cy"], now: NOW }),
      "list schedules": () => listTeamSchedules(db, who("cy"), teamId),
      "create a schedule": () => createTeamSchedule(db, who("cy"), teamId, HOURS),
      "list attributes": () => listAttributes(db, who("cy"), teamId),
      "save an attribute": () => saveAttribute(db, who("cy"), teamId, null, attribute),
      "set someone's attributes": () => setMemberAttributes(db, who("cy"), teamId, "dee", []),
      "save the team limits": () =>
        updateTeamLimits(db, who("cy"), teamId, { bookingLimits: { day: 1 }, durationLimits: {} }),
      "list workflows": () => listTeamWorkflows(db, who("cy"), teamId),
      "create a workflow": () => createTeamWorkflow(db, who("cy"), teamId, workflowWith([email]), cipher),
      "list the team's bookings": () => listTeamBookings(db, who("cy"), teamId, { tab: "upcoming", now: NOW }),
      "count the team's bookings": () => countTeamBookings(db, who("cy"), teamId, { now: NOW }),
      "cancel a teammate's booking": () =>
        cancelByTeamAdmin(db, { actorId: who("cy"), teamId, bookingId: booking.id, now: NOW }),
      "read team Insights": () => resolveScope(db, who("cy"), insights),
    };
    const result = await refusals(cases);
    expect(result.filter(([, got]) => got !== "FORBIDDEN")).toEqual([]);
    // Routing forms and reassignment answer as if the team's resources were not there.
    expect(await code(createForm(db, who("cy"), teamId, teamForm))).toBe("NOT_FOUND");
    const other = booking.organizerId === "cy" ? "dee" : "cy";
    expect(
      await code(
        reassignBooking(db, { actorId: who(other), bookingId: booking.id, now: NOW }, { onReassigned: async () => {} }),
      ),
    ).toBe("FORBIDDEN");
  });

  it("does the same for a server admin who is in the team but does not manage it, through an app", async () => {
    expect(await code(listTeamBookings(db, viaApp("fay"), teamId, { tab: "upcoming", now: NOW }))).toBe("FORBIDDEN");
    expect(await code(listTeamBookings(db, who("fay"), teamId, { tab: "upcoming", now: NOW }))).toBe("OK");
  });
});

describe("hosts stay inside the team", () => {
  it("refuses a manager adding a non-member as host or reassigning to one", async () => {
    expect(await code(setHosts(db, who("bob"), teamId, et, rr(["cy", "eve"])))).toBe("NOT_A_HOST");
    expect(await code(setHosts(db, who("bob"), teamId, et, rr(["cy", "ada"])))).toBe("NOT_A_HOST");
    const booking = await bookTeam(MON("10:00"));
    const other = booking.organizerId === "cy" ? "dee" : "cy";
    const hooks = { onReassigned: async () => {} };
    expect(
      await code(reassignBooking(db, { actorId: who("bob"), bookingId: booking.id, toUserId: "eve", now: NOW }, hooks)),
    ).toBe("NOT_A_HOST");
    expect(
      await code(reassignBooking(db, { actorId: who("bob"), bookingId: booking.id, toUserId: "ada", now: NOW }, hooks)),
    ).toBe("NOT_A_HOST");
    expect(
      await code(reassignBooking(db, { actorId: who("bob"), bookingId: booking.id, toUserId: other, now: NOW }, hooks)),
    ).toBe("OK");
  });
});

describe("out of office for someone else", () => {
  const ooo = oooFormSchema.parse({ startDate: "2026-10-05", endDate: "2026-10-05" });

  it("is set by a manager of their team, not by an admin who does not manage it", async () => {
    expect(await code(createOoo(db, "bob", "cy", ooo, { now: NOW }))).toBe("OK");
    expect(await code(createOoo(db, "fay", "cy", ooo, { now: NOW }))).toBe("FORBIDDEN");
    expect(await code(createOoo(db, "ada", "cy", ooo, { now: NOW }))).toBe("NOT_FOUND");
    expect(await code(createOoo(db, "dee", "cy", ooo, { now: NOW }))).toBe("FORBIDDEN");
  });
});

describe("an app acting for an admin", () => {
  it("is refused on team routing forms what the signed-in admin may do", async () => {
    const teamForm = routingFormSchema.parse({
      name: "Qualify",
      fields: [{ key: "team", label: "Team", type: "text", required: false }],
      rules: [],
      fallback: { kind: "event_type", eventTypeId: et },
    });
    expect(await code(createForm(db, viaApp("ada"), teamId, teamForm))).toBe("NOT_FOUND");
    expect(await code(createForm(db, viaApp("fay"), teamId, teamForm))).toBe("NOT_FOUND");
    expect(await listManageableTeams(db, viaApp("ada"))).toEqual([]);
    const id = await createForm(db, who("ada"), teamId, teamForm);
    expect(await code(getManagedForm(db, viaApp("ada"), id))).toBe("NOT_FOUND");
    expect(await code(updateForm(db, viaApp("fay"), id, teamForm))).toBe("NOT_FOUND");
    expect((await listForms(db, viaApp("ada"))).map((f) => f.id)).toEqual([]);
    expect((await listForms(db, who("ada"))).map((f) => f.id)).toEqual([id]);
  });

  it("is refused a team booking reassign that the signed-in admin may make", async () => {
    const booking = await bookTeam(MON("10:00"));
    const other = booking.organizerId === "cy" ? "dee" : "cy";
    const hooks = { onReassigned: async () => {} };
    expect(
      await code(
        reassignBooking(db, { actorId: viaApp("ada"), bookingId: booking.id, toUserId: other, now: NOW }, hooks),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await code(
        reassignBooking(db, { actorId: viaApp("fay"), bookingId: booking.id, toUserId: other, now: NOW }, hooks),
      ),
    ).toBe("FORBIDDEN");
    expect(await code(listReassignCandidates(db, viaApp("ada"), booking.id, NOW))).toBe("NOT_FOUND");
    expect(
      await code(reassignBooking(db, { actorId: who("ada"), bookingId: booking.id, toUserId: other, now: NOW }, hooks)),
    ).toBe("OK");
  });

  it("is refused team bookings, Insights and a webhook step", async () => {
    const insights = insightsFilterSchema.parse({ from: "2026-10-05", to: "2026-10-11", teamId });
    expect(await code(listTeamBookings(db, viaApp("ada"), teamId, { tab: "upcoming", now: NOW }))).toBe("NOT_FOUND");
    expect(await code(resolveScope(db, viaApp("ada"), insights))).toBe("NOT_FOUND");
    await manager(db, teamId, "fay");
    expect(await code(createTeamWorkflow(db, viaApp("fay"), teamId, workflowWith([email, hook()]), cipher))).toBe(
      "FORBIDDEN",
    );
    expect(await code(createTeamWorkflow(db, who("fay"), teamId, workflowWith([email, hook()]), cipher))).toBe("OK");
  });
});

describe("an admin who has not joined the team", () => {
  it("reads the team's bookings and Insights", async () => {
    const booking = await bookTeam(MON("10:00"));
    expect((await listTeamBookings(db, who("ada"), teamId, { tab: "upcoming", now: NOW })).map((b) => b.id)).toEqual([
      booking.id,
    ]);
    expect(await countTeamBookings(db, who("ada"), teamId, { now: NOW })).toEqual({ upcoming: 1, unconfirmed: 0 });
    const scope = await resolveScope(
      db,
      who("ada"),
      insightsFilterSchema.parse({ from: "2026-10-05", to: "2026-10-11", teamId }),
    );
    expect(scope).toEqual({ kind: "team", teamId, memberId: null });
    expect((await kpis(db, scope, rangeOf("2026-10-05", "2026-10-11", "UTC"), null)).created).toBe(1);
    expect(await db.$count(membership, eq(membership.userId, "ada"))).toBe(0);
  });
});
