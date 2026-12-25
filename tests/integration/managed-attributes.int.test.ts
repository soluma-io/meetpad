import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { booking, eventType } from "@/db/schema";
import type { AttributeFilter } from "@/db/schema/attributes";
import { attributeInputSchema } from "@/features/attributes/schemas";
import { deleteAttribute, importAttributesCsv, listAttributes, saveAttribute, setMemberAttributes } from "@/features/attributes/server/service";
import { createBooking } from "@/features/bookings/server/service";
import { resolveBookingTarget } from "@/features/bookings/server/targets";
import { managedSchema } from "@/features/teams/schemas";
import { createEventType } from "@/features/event-types/server/service";
import { createTeamEventType, managedAssignment, setManaged } from "@/features/teams/server/event-types";
import { acceptInvitation, inviteMember, listMyInvitations } from "@/features/teams/server/service";
import { testDatabase } from "./helpers";
import { adminActor, booker, code, form, manager, MON, NOW, world } from "./team-fixtures";
import type { TeamActor } from "@/features/teams/server/access";

const ADMINS = new Set(["ada"]);
/** The person acting, as a signed-in session would carry them (the server admins among them as admins). */
const who = (id: string): TeamActor => ({ id, role: ADMINS.has(id) ? "admin" : "user" });

const { db, close } = testDatabase();
afterAll(close);

const session = vi.hoisted(() => ({ userId: "ada" }));
// These suites are not about the audit log (see audit-*.int.test.ts): the actions' audit source is the bare actor.
vi.mock("@/features/audit/server/request", () => ({ requestAuditSource: async (u: { id: string }) => ({ actor: { id: u.id } }) }));
vi.mock("@/lib/auth/session", () => ({ requireUser: async () => ({ id: session.userId }) }));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ APP_URL: "https://cal.test", meetingServer: null }) }));
vi.mock("@/lib/crypto/encryption", async (orig) => ({ ...(await orig<typeof import("@/lib/crypto/encryption")>()), cipherFromEnv: () => ({ encrypt: (s: string) => s, decrypt: (s: string) => s }) }));
vi.mock("@/lib/jobs/enqueue", () => ({ enqueue: async () => "job" }));

const { saveManagedAction } = await import("@/features/teams/server/actions");

let teamId: string;
let deptId: string;
let sales: string;
let support: string;

beforeEach(async () => {
  teamId = await world(db); // ada, bob, cy, dee in the team; eve outside it
  await manager(db, teamId, "ada"); // the session below acts as a manager
  await adminActor(db, "ada"); // and, outside the session, as a server admin who invites
  await manager(db, teamId, "bob");
  session.userId = "ada";
  deptId = await saveAttribute(
    db,
    who("bob"),
    teamId,
    null,
    attributeInputSchema.parse({
      name: "Department",
      slug: "department",
      type: "single_select",
      options: [{ value: "Sales" }, { value: "Support" }],
    }),
  );
  const options = (await listAttributes(db, who("bob"), teamId)).find((a) => a.id === deptId)!.options;
  sales = options.find((o) => o.value === "Sales")!.id;
  support = options.find((o) => o.value === "Support")!.id;
  const set = (userId: string, optionId: string) =>
    setMemberAttributes(db, who("bob"), teamId, userId, [{ attributeId: deptId, optionId, value: null, weight: null }]);
  await set("bob", sales);
  await set("dee", sales);
  await set("cy", support);
});

const filterOf = (operator: "in" | "not_in", optionId: string): AttributeFilter => ({
  match: "all",
  conditions: [{ attributeId: deptId, operator, value: { kind: "options", optionIds: [optionId] } }],
});
const copiesOf = (templateId: string) => db.select().from(eventType).where(eq(eventType.parentId, templateId));
const owners = async (templateId: string) => (await copiesOf(templateId)).map((c) => c.ownerUserId).sort();
const template = () => createTeamEventType(db, who("ada"), teamId, "managed", form({ slug: "intro" }));
const base = { lockedFields: ["title"], assignees: [] as string[], assignAll: true, now: NOW };

async function join(userId: string) {
  await inviteMember(db, who("ada"), teamId, { email: `${userId}@example.com` }, NOW);
  const me = { id: userId, email: `${userId}@example.com`, emailVerified: true };
  const [invite] = await listMyInvitations(db, me, NOW);
  await acceptInvitation(db, me, invite.id, NOW);
}

describe("managed event types filtered by attributes (TEAM-023)", () => {
  it("gives copies only to matching members", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { ...base, assigneeFilter: filterOf("in", sales) });
    expect(await owners(id)).toEqual(["bob", "dee"]);
    const [row] = await db.select().from(eventType).where(eq(eventType.id, id));
    expect(row.assigneeFilter).toEqual(filterOf("in", sales));
  });

  it("changing the filter removes copies of non-matching members (detaching those with bookings) and adds new matches", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { ...base, assigneeFilter: filterOf("in", sales) });
    const own = (await resolveBookingTarget(db, { username: "dee", slug: "intro" }))!;
    await createBooking(db, { host: own.host, eventType: own.eventType, start: MON("10:00"), durationMin: 30, booker: booker(1), guests: [], now: NOW });
    const result = await setManaged(db, who("ada"), teamId, id, { ...base, assigneeFilter: filterOf("in", support) });
    expect(await owners(id)).toEqual(["cy"]);
    expect(result.detached).toEqual(["dee"]);
    expect(result.matched).toBe(1);
    const kept = await db.select().from(eventType).where(and(eq(eventType.ownerUserId, "dee"), isNull(eventType.teamId)));
    expect(kept.map((k) => ({ slug: k.slug, parentId: k.parentId }))).toEqual([{ slug: "intro", parentId: null }]);
    expect(await db.select().from(booking).where(eq(booking.eventTypeId, kept[0].id))).toHaveLength(1);
    expect(await db.select().from(eventType).where(and(eq(eventType.ownerUserId, "bob"), isNull(eventType.teamId)))).toEqual([]);
  });

  it("turning the filter off gives everyone a copy again", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { ...base, assigneeFilter: filterOf("in", sales) });
    const result = await setManaged(db, who("ada"), teamId, id, { ...base, assigneeFilter: null });
    expect(await owners(id)).toEqual(["ada", "bob", "cy", "dee"]);
    expect(result.matched).toBe(4);
    const [row] = await db.select().from(eventType).where(eq(eventType.id, id));
    expect(row.assigneeFilter).toBeNull();
  });

  it("refuses a filter without assignAll and a filter with a field source", () => {
    const filter = filterOf("in", sales);
    const payload = { lockedFields: [], assignees: [] };
    expect(managedSchema.safeParse({ ...payload, assignAll: false, assigneeFilter: filter }).success).toBe(false);
    expect(managedSchema.safeParse({ ...payload, assignAll: true, assigneeFilter: filter }).success).toBe(true);
    const field = { match: "all", conditions: [{ attributeId: deptId, operator: "in", value: { kind: "field", fieldKey: "team" } }] };
    expect(managedSchema.safeParse({ ...payload, assignAll: true, assigneeFilter: field }).success).toBe(false);
    // Not sent is not "none": the service keeps what is stored (the Assignment screen never sends one).
    expect(managedSchema.parse(payload).assigneeFilter).toBeUndefined();
  });

  it("a save of the Assignment screen, which shows no filter, keeps it and its everyone assignment", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { ...base, assigneeFilter: filterOf("in", sales) });
    const data = new FormData();
    data.set("payload", JSON.stringify({ lockedFields: ["title", "locations"], assignees: ["bob", "dee"] }));
    const state = await saveManagedAction(teamId, id, { status: "idle" } as never, data);
    expect(state).toMatchObject({ status: "success" });
    const [row] = await db.select().from(eventType).where(eq(eventType.id, id));
    expect(row).toMatchObject({ assignAllTeamMembers: true, assigneeFilter: filterOf("in", sales), lockedFields: ["title", "locations"] });
    expect(await owners(id)).toEqual(["bob", "dee"]);
  });

  it("with assignAll off the service stores no filter", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, {
      ...base,
      assignAll: false,
      assignees: ["cy"],
      assigneeFilter: filterOf("in", sales),
    });
    const [row] = await db.select().from(eventType).where(eq(eventType.id, id));
    expect(row.assigneeFilter).toBeNull();
    expect(await owners(id)).toEqual(["cy"]);
  });

  it("a joiner gets no copy under an in filter", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { ...base, assigneeFilter: filterOf("in", sales) });
    await join("eve");
    expect(await owners(id)).not.toContain("eve");
  });

  it("a joiner gets a copy under a not_in filter", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { ...base, assigneeFilter: filterOf("not_in", support) });
    await join("eve");
    expect(await owners(id)).toContain("eve");
  });

  it("member cy cannot set a filter", async () => {
    const id = await template();
    expect(await code(setManaged(db, who("cy"), teamId, id, { ...base, assigneeFilter: filterOf("in", sales) }))).toBe(
      "FORBIDDEN",
    );
  });

  it("saveManagedAction parses the filter and reports how many matched", async () => {
    const id = await template();
    const data = new FormData();
    data.set("payload", JSON.stringify({ lockedFields: ["title"], assignees: [], assignAll: true, assigneeFilter: filterOf("in", sales) }));
    const state = await saveManagedAction(teamId, id, { status: "idle" } as never, data);
    expect(state.status).toBe("success");
    expect(state.matched).toBe(2);
    expect(await owners(id)).toEqual(["bob", "dee"]);
  });
});

/**
 * "Every team member who matches the filter gets a copy": also a member who comes to match when their attributes change,
 * in that change's transaction, as when they join. One who stops matching keeps theirs until the next save of the
 * Assignment screen, which says beforehand that it takes it away.
 */
describe("when a member's attributes change", () => {
  const setDept = (userId: string, optionId: string) =>
    setMemberAttributes(db, who("bob"), teamId, userId, [{ attributeId: deptId, optionId, value: null, weight: null }]);

  it("a member who comes to match gets a copy then", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { ...base, assigneeFilter: filterOf("in", sales) });
    await setDept("cy", sales);
    expect(await owners(id)).toEqual(["bob", "cy", "dee"]);
  });

  it("one who already uses the address is left out and named on the Assignment screen", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { ...base, assigneeFilter: filterOf("in", sales) });
    await createEventType(db, "cy", form({ slug: "intro" }));
    await setDept("cy", sales);
    expect(await owners(id)).toEqual(["bob", "dee"]);
    expect((await managedAssignment(db, who("ada"), teamId, id)).clashes).toEqual([{ userId: "cy", slug: "intro", newSlug: "intro-personal" }]);
  });

  it("a CSV import that makes a member match gives them a copy", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { ...base, assigneeFilter: filterOf("in", sales) });
    const result = await importAttributesCsv(db, who("bob"), teamId, "email,department\ncy@example.com,Sales\n");
    expect(result).toEqual({ updated: 1, failed: [] });
    expect(await owners(id)).toEqual(["bob", "cy", "dee"]);
  });

  it("deleting the attribute a not-one-of filter names makes everyone match: the rest get a copy", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { ...base, assigneeFilter: filterOf("not_in", support) });
    expect(await owners(id)).toEqual(["ada", "bob", "dee"]);
    await deleteAttribute(db, who("bob"), teamId, deptId);
    expect(await owners(id)).toEqual(["ada", "bob", "cy", "dee"]);
  });

  it("a member who stops matching keeps their copy until the next save, which takes it away", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { ...base, assigneeFilter: filterOf("in", sales) });
    await setDept("dee", support);
    expect(await owners(id)).toEqual(["bob", "dee"]);
    await setManaged(db, who("ada"), teamId, id, { ...base, assigneeFilter: filterOf("in", sales) });
    expect(await owners(id)).toEqual(["bob"]);
  });

  it("changes nothing for a template without the filter, or without every team member", async () => {
    const all = await template();
    await setManaged(db, who("ada"), teamId, all, { ...base, assigneeFilter: null });
    const picked = await createTeamEventType(db, who("ada"), teamId, "managed", form({ slug: "picked" }));
    await setManaged(db, who("ada"), teamId, picked, { ...base, assignAll: false, assignees: ["bob"] });
    await setDept("cy", sales);
    expect(await owners(all)).toEqual(["ada", "bob", "cy", "dee"]);
    expect(await owners(picked)).toEqual(["bob"]);
  });

  it("a change and a save at once: the member who comes to match gets one copy", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { ...base, assigneeFilter: filterOf("in", support) });
    await Promise.all([setDept("dee", support), setManaged(db, who("ada"), teamId, id, { ...base, assigneeFilter: filterOf("in", support) })]);
    expect(await owners(id)).toEqual(["cy", "dee"]);
  });
});
