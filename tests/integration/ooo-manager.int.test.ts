import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auditEvent, membership, outOfOffice, user } from "@/db/schema";
import { auditSourceOf } from "@/features/audit/server/source";
import { createApiOoo, deleteApiOoo, listApiOoo, patchApiOoo } from "@/features/api/server/ooo";
import { createOooAction, deleteOooAction, updateOooAction } from "@/features/out-of-office/server/actions";
import { oooFormSchema } from "@/features/out-of-office/schemas";
import { createOoo, listOoo, timeOffManageable, timeOffSubject } from "@/features/out-of-office/server/service";
import { createTeam } from "@/features/teams/server/service";
import { clearAuditLog, testDatabase } from "./helpers";
import { adminActor, code, manager, managedWorld, person } from "./team-fixtures";

/**
 * A manager adds, changes and removes a member's time off from the team's Availability tab (the page's
 * actions, with a `subjectId`): exactly whom the API lets them, no one more. "cy" is the member whose days
 * these are, in team acme with "dee" (a plain member) and "bob" (its manager). "hal" manages another team
 * cy is in, "ivy" a team cy is not in, and "gus" is a server admin in acme who manages nothing.
 */
const { db, close } = testDatabase();
afterAll(close);

const session = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/lib/auth/session", () => ({
  requireUser: async () => {
    const [row] = await db.select().from(user).where(eq(user.id, session.userId));
    return row;
  },
}));
vi.mock("@/features/audit/server/request", () => ({ requestAuditSource: async (u: { id: string; name: string; email: string }) => auditSourceOf(u, null, []) }));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/jobs/enqueue", () => ({ enqueue: async () => "job" }));

const NOW = Date.parse("2026-10-01T08:00:00Z");
const idle = { status: "idle" } as const;
const DAYS = { startDate: "2026-10-05", endDate: "2026-10-06" };
const GONE = { status: "error", message: "This entry or person no longer exists." };
const fd = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};
const as = <T,>(userId: string, work: () => Promise<T>) => {
  session.userId = userId;
  return work();
};
const entriesOf = (userId: string) => db.select().from(outOfOffice).where(eq(outOfOffice.userId, userId));

/** Every person the matrix asks about, and what each may do for cy's time off. */
const MAY = { cy: true, bob: true, hal: true, dee: false, ivy: false, gus: false, eve: false } as const;
type Who = keyof typeof MAY;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  const acme = await managedWorld(db); // ada and bob manage acme; cy and dee are in it; eve is an outsider
  for (const [id, name] of [["hal", "Hal"], ["ivy", "Ivy"], ["gus", "Gus"]] as const) await person(db, id, name);
  const beta = await createTeam(db, "hal", { name: "Beta", slug: "beta", logoUrl: null, brandColor: null });
  await manager(db, beta, "hal");
  await db.insert(membership).values({ teamId: beta, userId: "cy" });
  const gamma = await createTeam(db, "ivy", { name: "Gamma", slug: "gamma", logoUrl: null, brandColor: null });
  await manager(db, gamma, "ivy");
  await db.insert(membership).values([{ teamId: gamma, userId: "eve" }, { teamId: acme, userId: "gus" }]);
  await adminActor(db, "gus");
  await clearAuditLog(db);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("who may manage a member's time off", () => {
  it("the screen's list of people and the service's check agree for every role", async () => {
    const people = ["ada", "bob", "cy", "dee", "eve", "hal", "ivy", "gus"];
    for (const actor of people) {
      const drawn = await timeOffManageable(db, actor, people);
      for (const subject of people) {
        const allowed = (await code(listOoo(db, actor, subject, NOW))) === "OK";
        expect([actor, subject, drawn.has(subject)]).toEqual([actor, subject, allowed]);
      }
    }
    // cy's row is drawn for exactly the people the matrix names.
    for (const [who, may] of Object.entries(MAY)) expect([who, (await timeOffManageable(db, who, ["cy"])).has("cy")]).toEqual([who, may]);
    // A server admin who manages no team gets no one but themself; one who does gets that team's people.
    expect([...(await timeOffManageable(db, "gus", ["cy", "dee", "gus"]))]).toEqual(["gus"]);
    expect([...(await timeOffManageable(db, "ada", ["cy", "dee", "eve"]))].sort()).toEqual(["cy", "dee"]);
  });

  it("names the person and their time zone only to whom the check lets through", async () => {
    await db.update(user).set({ timeZone: "America/New_York" }).where(eq(user.id, "cy"));
    expect(await timeOffSubject(db, "bob", "cy")).toEqual({ id: "cy", name: "Cy", timeZone: "America/New_York" });
    expect(await code(timeOffSubject(db, "dee", "cy"))).toBe("FORBIDDEN");
    expect(await code(timeOffSubject(db, "ivy", "cy"))).toBe("NOT_FOUND");
    expect(await code(timeOffSubject(db, "gus", "cy"))).toBe("FORBIDDEN");
  });
});

describe("the page's actions for a member (subjectId)", () => {
  for (const [who, may] of Object.entries(MAY) as [Who, boolean][]) {
    it(`${who} ${may ? "adds, changes and removes" : "can neither add, change nor remove"} cy's time off, as the API lets them`, async () => {
      // Add.
      const added = await as(who, () => createOooAction(idle, fd({ subjectId: "cy", ...DAYS, reason: "sick", notes: "Called in" })));
      const api = await createApiOoo(db, who, "cy", { startDate: "2026-10-12", endDate: "2026-10-12" }, NOW);
      expect([who, added.status, api.ok]).toEqual([who, may ? "success" : "error", may]);
      if (!may) expect(added).toEqual(GONE);
      // cy's own entry, which the others then try to change and remove.
      const own = await createOoo(db, "cy", "cy", oooFormSchema.parse({ startDate: "2026-11-02", endDate: "2026-11-02", notes: "Mine" }), { now: NOW });
      const changed = await as(who, () => updateOooAction(idle, fd({ id: own, startDate: "2026-11-03", endDate: "2026-11-03", notes: "Changed" })));
      const apiChanged = await patchApiOoo(db, who, own, { notes: "By the API" }, NOW);
      expect([who, changed.status, apiChanged.ok]).toEqual([who, may ? "success" : "error", may]);
      if (!may) {
        expect(changed).toEqual(GONE);
        expect((await entriesOf("cy")).map((e) => e.notes)).toEqual(["Mine"]);
      }
      const removed = await as(who, () => deleteOooAction(idle, fd({ id: own })));
      expect([who, removed.status]).toEqual([who, may ? "success" : "error"]);
      if (!may) expect(removed).toEqual(GONE);
      expect([who, (await entriesOf("cy")).some((e) => e.id === own)]).toEqual([who, !may]);
      // The API's delete, on another entry of cy's, answers the same.
      const other = await createOoo(db, "cy", "cy", oooFormSchema.parse({ startDate: "2026-11-16", endDate: "2026-11-16" }), { now: NOW });
      expect([who, (await deleteApiOoo(db, who, other)).ok]).toEqual([who, may]);
    });
  }

  it("a manager's entry says who added it, on the member's list and in the API; the member's own says no one", async () => {
    await db.update(user).set({ name: "Bob Manager" }).where(eq(user.id, "bob"));
    expect(await as("bob", () => createOooAction(idle, fd({ subjectId: "cy", ...DAYS, reason: "sick" })))).toMatchObject({ status: "success" });
    await createOoo(db, "cy", "cy", oooFormSchema.parse({ startDate: "2026-10-20", endDate: "2026-10-20" }), { now: NOW });
    const list = await listOoo(db, "cy", "cy", NOW);
    expect(list.map((e) => [e.reason, e.createdById, e.createdByName])).toEqual([
      ["sick", "bob", "Bob Manager"],
      ["unspecified", null, null],
    ]);
    const api = await listApiOoo(db, "bob", { subjectId: "cy", now: NOW });
    expect(api.ok && api.data.map((e) => e.createdByName)).toEqual(["Bob Manager", null]);
  });

  it("the member changes and deletes what the manager added, as their own", async () => {
    await as("bob", () => createOooAction(idle, fd({ subjectId: "cy", ...DAYS })));
    const [entry] = await entriesOf("cy");
    expect(await as("cy", () => updateOooAction(idle, fd({ id: entry.id, startDate: "2026-10-05", endDate: "2026-10-09", notes: "Longer" })))).toMatchObject({ status: "success" });
    expect(await entriesOf("cy")).toMatchObject([{ id: entry.id, notes: "Longer", createdById: "bob" }]);
    expect(await as("cy", () => deleteOooAction(idle, fd({ id: entry.id })))).toMatchObject({ status: "success" });
    expect(await entriesOf("cy")).toEqual([]);
  });

  it("the audit log names the manager as the one who acted, and cy as whose days they were; never the note", async () => {
    await as("bob", () => createOooAction(idle, fd({ subjectId: "cy", ...DAYS, notes: "Private reason" })));
    const [entry] = await entriesOf("cy");
    await as("bob", () => updateOooAction(idle, fd({ id: entry.id, ...DAYS, notes: "Still private" })));
    await as("bob", () => deleteOooAction(idle, fd({ id: entry.id })));
    const rows = await db.select().from(auditEvent).orderBy(auditEvent.at);
    expect(rows.map((r) => [r.action, r.actorId, r.actorLabel, r.targetId, r.targetLabel])).toEqual([
      ["ooo.created_by_admin", "bob", "Bob <bob@example.com>", "cy", "cy@example.com"],
      ["ooo.updated_by_admin", "bob", "Bob <bob@example.com>", "cy", "cy@example.com"],
      ["ooo.deleted_by_admin", "bob", "Bob <bob@example.com>", "cy", "cy@example.com"],
    ]);
    expect(JSON.stringify(rows.map((r) => r.data))).not.toContain("private");
    // The person's own entries are not in the log, as before.
    await clearAuditLog(db);
    await as("cy", () => createOooAction(idle, fd(DAYS)));
    expect(await db.select().from(auditEvent)).toEqual([]);
  });

  it("an empty or missing member is the signed-in person; an unknown one is gone", async () => {
    expect(await as("cy", () => createOooAction(idle, fd({ subjectId: "", ...DAYS })))).toMatchObject({ status: "success" });
    expect(await entriesOf("cy")).toMatchObject([{ createdById: null }]);
    expect(await as("bob", () => createOooAction(idle, fd({ subjectId: "nobody", ...DAYS })))).toEqual(GONE);
    expect(await as("bob", () => createOooAction(idle, fd({ subjectId: "x".repeat(65), ...DAYS })))).toEqual(GONE);
    expect(await as("bob", () => updateOooAction(idle, fd({ id: "x".repeat(65), ...DAYS })))).toEqual(GONE);
  });
});
