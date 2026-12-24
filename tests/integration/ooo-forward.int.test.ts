import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { outOfOffice, user } from "@/db/schema";
import { createBooking } from "@/features/bookings/server/service";
import { reassignBooking } from "@/features/bookings/server/reassign";
import { resolveBookingTarget } from "@/features/bookings/server/targets";
import { createEventType } from "@/features/event-types/server/service";
import { oooFormSchema } from "@/features/out-of-office/schemas";
import { createOooAction, deleteOooAction, updateOooAction } from "@/features/out-of-office/server/actions";
import { forwardFor } from "@/features/out-of-office/server/forward";
import { createOoo } from "@/features/out-of-office/server/service";
import { createTeamEventType, setHosts } from "@/features/teams/server/event-types";
import { testDatabase } from "./helpers";
import { booker, form, MON, NOW, managedWorld } from "./team-fixtures";
import type { TeamActor } from "@/features/teams/server/access";

/** The person acting, as a signed-in session would carry them. */
const who = (id: string): TeamActor => ({ id, role: "user" });

const { db, close } = testDatabase();
afterAll(close);

// The actions read the session and the shared database handle; both are replaced here.
const session = vi.hoisted(() => ({ userId: "cy" }));
// These suites are not about the audit log (see audit-*.int.test.ts): the actions' audit source is the bare actor.
vi.mock("@/features/audit/server/request", () => ({ requestAuditSource: async (u: { id: string }) => ({ actor: { id: u.id } }) }));
vi.mock("@/lib/auth/session", () => ({ requireUser: async () => ({ id: session.userId }) }));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const ooo = (patch: Record<string, unknown> = {}) => oooFormSchema.parse({ startDate: "2026-10-05", endDate: "2026-10-05", ...patch });
const fd = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const idle = { status: "idle" } as const;
const during = MON("12:00");

let teamId: string;
beforeEach(async () => {
  teamId = await managedWorld(db);
  session.userId = "cy";
  // The actions refuse days already over: the clock reads the Thursday before the days these suites take off.
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("forwardFor (AVL-009)", () => {
  it("is null when there is no active entry", async () => {
    expect(await forwardFor(db, "cy", "own", during)).toBeNull();
    await createOoo(db, "cy", "cy", ooo({ startDate: "2026-10-06", endDate: "2026-10-06" }), { now: NOW });
    expect(await forwardFor(db, "cy", "own", during)).toBeNull();
  });

  // Being away is the person's own business: the page tells bookers only when they chose someone to send them to.
  it("shows nothing when nobody is named", async () => {
    await createOoo(db, "cy", "cy", ooo({ notes: "Back soon" }), { now: NOW });
    expect(await forwardFor(db, "cy", "own", during)).toBeNull();
  });

  it("shows nothing for a teammate with no page of their own", async () => {
    await createOoo(db, "cy", "cy", ooo({ forwardToUserId: "dee" }), { now: NOW });
    await db.update(user).set({ username: null }).where(eq(user.id, "dee"));
    expect(await forwardFor(db, "cy", "own", during)).toBeNull();
  });

  it("gives until when and the teammate for a manager's entry with cover, and nothing without", async () => {
    const named = await createOoo(db, "ada", "cy", ooo({ forwardToUserId: "dee" }), { now: NOW });
    expect(await forwardFor(db, "cy", "own", during)).toEqual({ until: Date.parse("2026-10-06T00:00:00Z"), to: { name: "Dee", href: "/dee" } });
    await db.delete(outOfOffice).where(eq(outOfOffice.id, named));
    await createOoo(db, "ada", "cy", ooo(), { now: NOW });
    expect(await forwardFor(db, "cy", "own", during)).toBeNull();
  });

  it("links to the same slug when the target has it, else to the profile", async () => {
    await createOoo(db, "cy", "cy", ooo({ forwardToUserId: "dee" }), { now: NOW });
    expect((await forwardFor(db, "cy", "own", during))?.to).toEqual({ name: "Dee", href: "/dee" });
    await createEventType(db, "dee", form({ slug: "own" }));
    expect((await forwardFor(db, "cy", "own", during))?.to).toEqual({ name: "Dee", href: "/dee/own" });
    expect((await forwardFor(db, "cy", null, during))?.to?.href).toBe("/dee");
  });

  it("ignores a hidden event type on the target", async () => {
    await createOoo(db, "cy", "cy", ooo({ forwardToUserId: "dee" }), { now: NOW });
    await createEventType(db, "dee", form({ slug: "own", hidden: true }));
    expect((await forwardFor(db, "cy", "own", during))?.to?.href).toBe("/dee");
  });

  it("shows nothing when the teammate is disabled", async () => {
    await createOoo(db, "cy", "cy", ooo({ forwardToUserId: "dee" }), { now: NOW });
    await db.update(user).set({ disabledAt: new Date(NOW) }).where(eq(user.id, "dee"));
    expect(await forwardFor(db, "cy", "own", during)).toBeNull();
  });
});

describe("out-of-office actions", () => {
  const entry = { startDate: "2026-10-05", endDate: "2026-10-06" };

  it("create, update and delete round-trip for yourself", async () => {
    expect(await createOooAction(idle, fd({ ...entry, reason: "vacation", notes: "", forwardToUserId: "dee" }))).toMatchObject({ status: "success" });
    const [row] = await db.select().from(outOfOffice);
    expect(row).toMatchObject({ userId: "cy", reason: "vacation", notes: null, forwardToUserId: "dee", createdById: null });
    expect(await updateOooAction(idle, fd({ id: row.id, startDate: "2026-10-05", endDate: "2026-10-05", forwardToUserId: "" }))).toMatchObject({ status: "success" });
    const [after] = await db.select().from(outOfOffice);
    expect(after.forwardToUserId).toBeNull();
    expect(after.endAt.getTime()).toBe(Date.parse("2026-10-06T00:00:00Z"));
    expect(await deleteOooAction(idle, fd({ id: row.id }))).toMatchObject({ status: "success" });
    expect(await db.select().from(outOfOffice)).toEqual([]);
  });

  it("maps invalid input and service codes to messages", async () => {
    expect(await createOooAction(idle, fd({ startDate: "2026-10-06", endDate: "2026-10-05" }))).toMatchObject({ status: "error", fieldErrors: { endDate: expect.any(String) } });
    expect(await createOooAction(idle, fd({ ...entry, forwardToUserId: "eve" }))).toMatchObject({ status: "error", fieldErrors: { forwardToUserId: expect.any(String) } });
    await createOooAction(idle, fd(entry));
    expect(await createOooAction(idle, fd(entry))).toMatchObject({ status: "error", fieldErrors: { startDate: expect.any(String) } });
    expect(await deleteOooAction(idle, fd({ id: "missing" }))).toMatchObject({ status: "error" });
  });

  it("act for the signed-in person or a member of a team they manage: a teammate and a stranger change nothing of theirs", async () => {
    const gone = { status: "error", message: "This entry or person no longer exists." };
    expect(await createOooAction(idle, fd({ ...entry, notes: "Mine" }))).toMatchObject({ status: "success" });
    const [mine] = await db.select().from(outOfOffice);
    expect(mine).toMatchObject({ userId: "cy", notes: "Mine" });

    // "dee" is in the team "cy" is in without managing it; "eve" is in no team with them.
    for (const other of ["dee", "eve"]) {
      session.userId = other;
      expect(await updateOooAction(idle, fd({ id: mine.id, ...entry, notes: "Theirs" })), `${other} updates`).toEqual(gone);
      expect(await deleteOooAction(idle, fd({ id: mine.id })), `${other} deletes`).toEqual(gone);
      expect(await createOooAction(idle, fd({ startDate: "2026-10-12", endDate: "2026-10-12", subjectId: "cy" })), `${other} creates`).toEqual(gone);
      expect(await db.select().from(outOfOffice).where(eq(outOfOffice.userId, "cy")), other).toEqual([mine]);
      expect(await db.select().from(outOfOffice).where(eq(outOfOffice.userId, other)), other).toEqual([]);
    }

    // "bob" manages that team: the same forms act for "cy", and the entry says who added it.
    session.userId = "bob";
    expect(await updateOooAction(idle, fd({ id: mine.id, ...entry, notes: "Theirs" })), "bob updates").toMatchObject({ status: "success" });
    expect(await createOooAction(idle, fd({ startDate: "2026-10-12", endDate: "2026-10-12", subjectId: "cy" })), "bob creates").toMatchObject({ status: "success" });
    expect(await db.select().from(outOfOffice).where(eq(outOfOffice.userId, "cy"))).toMatchObject([
      { id: mine.id, notes: "Theirs" },
      { createdById: "bob" },
    ]);
    expect(await db.select().from(outOfOffice).where(eq(outOfOffice.userId, "bob"))).toEqual([]);
    const [, added] = await db.select().from(outOfOffice).where(eq(outOfOffice.userId, "cy"));
    expect(await deleteOooAction(idle, fd({ id: added.id })), "bob deletes").toMatchObject({ status: "success" });

    // The member's own still work, on an entry a manager made through the API too.
    const made = await createOoo(db, "bob", "cy", ooo({ startDate: "2026-10-20", endDate: "2026-10-20" }), { now: NOW });
    session.userId = "cy";
    expect(await updateOooAction(idle, fd({ id: made, startDate: "2026-10-21", endDate: "2026-10-21" }))).toMatchObject({ status: "success" });
    expect(await deleteOooAction(idle, fd({ id: made }))).toMatchObject({ status: "success" });
    expect(await deleteOooAction(idle, fd({ id: mine.id }))).toMatchObject({ status: "success" });
    expect(await db.select().from(outOfOffice).where(eq(outOfOffice.userId, "cy"))).toEqual([]);
  });
});

describe("reassignment honours out of office", () => {
  const hooks = { onReassigned: async () => {} };

  async function bookedPool() {
    const et = await createTeamEventType(db, who("ada"), teamId, "round_robin", form());
    await setHosts(db, who("ada"), teamId, et, {
      hosts: ["cy", "dee", "ada"].map((userId) => ({ userId, isFixed: false, weight: 100, priority: 2 })),
      roundRobinWindowDays: 30,
    });
    const t = (await resolveBookingTarget(db, { team: "acme", slug: "intro" }))!;
    const b = (await createBooking(db, { host: t.host, hosts: t.hosts, hostsLabel: t.displayName, eventType: t.eventType, start: MON("09:00"), durationMin: 30, booker: booker(1), guests: [], now: NOW })).booking;
    const others = ["cy", "dee", "ada"].filter((id) => id !== b.organizerId);
    return { b, away: others[0], free: others[1] };
  }

  it("never picks a host who is away", async () => {
    const { b, away, free } = await bookedPool();
    await createOoo(db, away, away, ooo(), { now: NOW });
    const out = await reassignBooking(db, { actorId: who("bob"), bookingId: b.id, now: NOW }, hooks);
    expect(out.toUserId).toBe(free);
  });

  it("naming an away host gives HOST_BUSY", async () => {
    const { b, away } = await bookedPool();
    await createOoo(db, away, away, ooo(), { now: NOW });
    await expect(
      reassignBooking(db, { actorId: who("bob"), bookingId: b.id, toUserId: away, now: NOW }, hooks),
    ).rejects.toMatchObject({ code: "HOST_BUSY" });
  });
});
