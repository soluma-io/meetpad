import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auditEvent, bookingReassignment, outOfOffice } from "@/db/schema";
import { createApiOoo, deleteApiOoo, patchApiOoo } from "@/features/api/server/ooo";
import type { AuditSource } from "@/features/audit/server/source";
import { reassignBooking } from "@/features/bookings/server/reassign";
import { createBooking } from "@/features/bookings/server/service";
import { resolveBookingTarget } from "@/features/bookings/server/targets";
import { oooFormSchema } from "@/features/out-of-office/schemas";
import { createOoo, deleteOoo, updateOoo } from "@/features/out-of-office/server/service";
import type { TeamActor } from "@/features/teams/server/access";
import { createTeamEventType, setHosts } from "@/features/teams/server/event-types";
import { removeMember } from "@/features/teams/server/removal";
import { clearAuditLog, testDatabase } from "./helpers";
import { adminWorld, booker, code, form, MON, NOW } from "./team-fixtures";

/** ADM-010: reassignments and out-of-office entries made for someone else are in the audit log. */

const { db, close } = testDatabase();
afterAll(close);

const signedIn = vi.hoisted(() => ({ id: "ada" }));
vi.mock("@/lib/auth/session", async () => {
  const { user: users } = await import("@/db/schema");
  const { eq: same } = await import("drizzle-orm");
  return { requireUser: async () => (await db.select().from(users).where(same(users.id, signedIn.id)))[0], getSession: async () => null };
});
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "203.0.113.9, 10.0.0.2", "user-agent": "Audit test browser" }) }));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ APP_URL: "https://cal.test", TRUSTED_PROXIES: ["10.0.0.0/8"] }) }));
vi.mock("@/lib/jobs/enqueue", () => ({ enqueue: async () => "job" }));

const oooActions = await import("@/features/out-of-office/server/actions");

const who = (id: string): TeamActor => ({ id, role: id === "ada" ? "admin" : "user" });
const events = (action?: string) => db.select().from(auditEvent).where(action ? eq(auditEvent.action, action) : undefined);
const hooks = { onReassigned: async () => {} };
const noHooks = { onCancelled: async () => {}, onReassigned: async () => {} };
const ooo = (patch: Record<string, unknown> = {}) => oooFormSchema.parse({ startDate: "2026-10-05", endDate: "2026-10-05", notes: "private note", ...patch });
const source: AuditSource = { actor: { id: "bob", label: "Bob <bob@example.com>" }, ip: "203.0.113.9", userAgent: "UA" };

let teamId = "";

beforeEach(async () => {
  teamId = await adminWorld(db);
  signedIn.id = "ada";
});

async function roundRobinBooking() {
  const et = await createTeamEventType(db, who("ada"), teamId, "round_robin", form());
  await setHosts(db, who("ada"), teamId, et, { hosts: ["cy", "dee"].map((userId) => ({ userId, isFixed: false, weight: 100, priority: 2 })), roundRobinWindowDays: 30 });
  const target = (await resolveBookingTarget(db, { team: "acme", slug: "intro" }))!;
  const made = await createBooking(db, { host: target.host, hosts: target.hosts, hostsLabel: target.displayName, eventType: target.eventType, start: MON("09:00"), durationMin: 30, booker: booker(), guests: [], now: NOW });
  await clearAuditLog(db);
  return made.booking;
}

describe("reassignment (ADM-010)", () => {
  it("records a manual reassignment with its actor, source and reason, alongside the history row", async () => {
    const b = await roundRobinBooking();
    const to = b.organizerId === "cy" ? "dee" : "cy";
    await reassignBooking(db, { actorId: { ...who("bob"), source }, bookingId: b.id, toUserId: to, reason: "holiday", now: NOW }, hooks);
    expect(await db.select().from(bookingReassignment)).toHaveLength(1);
    expect(await events("booking.reassigned")).toMatchObject([
      {
        actorId: "bob",
        actorLabel: "Bob <bob@example.com>",
        ip: "203.0.113.9",
        targetType: "booking",
        targetId: b.id,
        targetLabel: b.title,
        data: { fromUserId: b.organizerId, toUserId: to, kind: "manual", reason: "holiday" },
      },
    ]);
  });

  it("records nothing when the reassignment is refused", async () => {
    const b = await roundRobinBooking();
    const other = b.organizerId === "cy" ? "dee" : "cy";
    expect(await code(reassignBooking(db, { actorId: who(other), bookingId: b.id, now: NOW }, hooks))).toBe("FORBIDDEN");
    expect(await code(reassignBooking(db, { actorId: who("eve"), bookingId: b.id, now: NOW }, hooks))).toBe("NOT_FOUND");
    expect(await events()).toEqual([]);
  });

  it("records nothing when the reassigning transaction rolls back", async () => {
    const b = await roundRobinBooking();
    const failing = { onReassigned: async () => Promise.reject(new Error("queue down")) };
    await expect(reassignBooking(db, { actorId: who("ada"), bookingId: b.id, now: NOW }, failing)).rejects.toThrow("queue down");
    expect(await db.select().from(bookingReassignment)).toEqual([]);
    expect(await events()).toEqual([]);
  });

  it("records the reassignments of a member's removal as the admin's", async () => {
    const b = await roundRobinBooking();
    await removeMember(db, { actorId: who("ada"), teamId, userId: b.organizerId, futureBookings: "reassign", now: NOW }, noHooks);
    expect(await events("booking.reassigned")).toMatchObject([{ actorId: "ada", targetId: b.id, data: { fromUserId: b.organizerId, kind: "member_removed" } }]);
    expect(await events("team.member_removed")).toMatchObject([{ actorId: "ada", data: { userId: b.organizerId, reassigned: 1, cancelled: 0 } }]);
  });
});

describe("out of office for someone else (ADM-010)", () => {
  beforeEach(async () => {
    // Days already over are refused: the clock reads the Thursday before the days these entries take off.
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    await clearAuditLog(db);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("records a manager's entries for a team member, without the notes", async () => {
    // "bob" manages the team "acme", which "cy" is in.
    const id = await createOoo(db, "bob", "cy", ooo(), { now: NOW }, {}, source);
    await updateOoo(db, "bob", id, ooo({ endDate: "2026-10-06" }), { now: NOW }, source);
    await deleteOoo(db, "bob", id, source);
    const rows = await events();
    expect(rows.map((e) => e.action).sort()).toEqual(["ooo.created_by_admin", "ooo.deleted_by_admin", "ooo.updated_by_admin"]);
    for (const row of rows) {
      expect(row).toMatchObject({ actorId: "bob", targetType: "user", targetId: "cy", targetLabel: "cy@example.com", ip: "203.0.113.9", data: { oooId: id } });
      expect(JSON.stringify(row.data)).not.toContain("private note");
    }
    const [updated] = await events("ooo.updated_by_admin");
    expect(updated.data).toMatchObject({ startAt: "2026-10-05T00:00:00.000Z", endAt: "2026-10-07T00:00:00.000Z" });
  });

  it("records nothing for a person's own entries, or for a refused one", async () => {
    const id = await createOoo(db, "cy", "cy", ooo(), { now: NOW });
    await updateOoo(db, "cy", id, ooo({ endDate: "2026-10-06" }), { now: NOW });
    await deleteOoo(db, "cy", id);
    expect(await code(createOoo(db, "dee", "cy", ooo(), { now: NOW }))).toBe("FORBIDDEN");
    expect(await code(createOoo(db, "eve", "cy", ooo(), { now: NOW }))).toBe("NOT_FOUND");
    expect(await events()).toEqual([]);
  });

  it("records a manager's entry for a member made through the API, as made through an app", async () => {
    // The API is where a team manager adds days away for a member: every entry made there is in the log.
    const made = await createApiOoo(db, "bob", "cy", { startDate: "2026-10-05", endDate: "2026-10-05" });
    expect(made).toMatchObject({ ok: true });
    const id = made.ok ? made.data.id : "";
    expect(await events("ooo.created_by_admin")).toMatchObject([{ actorId: "bob", targetType: "user", targetId: "cy", targetLabel: "cy@example.com", data: { oooId: id, viaApp: true } }]);
    expect(await patchApiOoo(db, "bob", id, { endDate: "2026-10-06" })).toMatchObject({ ok: true });
    expect(await deleteApiOoo(db, "bob", id)).toMatchObject({ ok: true });
    expect((await events()).map((e) => [e.action, e.actorId, e.targetId]).sort()).toEqual([
      ["ooo.created_by_admin", "bob", "cy"],
      ["ooo.deleted_by_admin", "bob", "cy"],
      ["ooo.updated_by_admin", "bob", "cy"],
    ]);
  });

  it("a manager's form that names a member is recorded as the API's is, and a refused one records nothing", async () => {
    // The team's Availability tab posts the member's id: the entry is the member's, and the log names the manager.
    signedIn.id = "bob";
    const data = new FormData();
    for (const [k, v] of Object.entries({ startDate: "2026-10-05", endDate: "2026-10-05", subjectId: "cy", notes: "private note" })) data.set(k, v);
    expect(await oooActions.createOooAction({ status: "idle" }, data)).toMatchObject({ status: "success" });
    const [made] = await db.select().from(outOfOffice);
    expect(made).toMatchObject({ userId: "cy", createdById: "bob" });

    const change = new FormData();
    for (const [k, v] of Object.entries({ id: made.id, startDate: "2026-10-05", endDate: "2026-10-06" })) change.set(k, v);
    expect(await oooActions.updateOooAction({ status: "idle" }, change)).toMatchObject({ status: "success" });
    expect(await oooActions.deleteOooAction({ status: "idle" }, change)).toMatchObject({ status: "success" });
    const rows = await events();
    expect(rows.map((e) => [e.action, e.actorId, e.targetId]).sort()).toEqual([
      ["ooo.created_by_admin", "bob", "cy"],
      ["ooo.deleted_by_admin", "bob", "cy"],
      ["ooo.updated_by_admin", "bob", "cy"],
    ]);
    for (const row of rows) expect(JSON.stringify(row.data)).not.toContain("private note");

    // A teammate who doesn't manage the team is refused, and nothing is written or recorded.
    await clearAuditLog(db);
    signedIn.id = "dee";
    expect(await oooActions.createOooAction({ status: "idle" }, data)).toMatchObject({ status: "error" });
    expect(await db.select().from(outOfOffice)).toEqual([]);
    expect(await events()).toEqual([]);
  });
});
