import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eventType, eventTypeHost } from "@/db/schema";
import { createEventType } from "@/features/event-types/server/service";
import type { TeamActor } from "@/features/teams/server/access";
import { createTeamEventType, managedAssignment } from "@/features/teams/server/event-types";
import { acceptInvitation, createTeam, inviteMember, listMyInvitations } from "@/features/teams/server/service";
import { testDatabase } from "./helpers";
import { adminActor, code, form, manager, NOW, world } from "./team-fixtures";

/**
 * "Assign all team members" on the Assignment screen of a managed event type (TEAM-020): switched on, everyone gets a
 * copy and a member already on the address is named, never blocking the save; switched off, today's members stay; a
 * member left out when they joined is named on the screen with the take-over; two saves, or a save and a join, at once.
 */

const ADMINS = new Set(["ada"]);
const who = (id: string): TeamActor => ({ id, role: ADMINS.has(id) ? "admin" : "user" });

const { db, close } = testDatabase();
afterAll(close);

const session = vi.hoisted(() => ({ userId: "ada" as string | null }));
/** `hold`: the take-over mail, queued inside the save's transaction, waits for it (a save caught in the middle). */
const queue = vi.hoisted(() => ({ jobs: [] as string[], hold: null as Promise<void> | null, reached: () => {} }));
vi.mock("@/features/audit/server/request", () => ({ requestAuditSource: async (u: { id: string }) => ({ actor: { id: u.id } }) }));
vi.mock("@/lib/auth/session", () => ({
  requireUser: async () => {
    if (!session.userId) throw new Error("NEXT_REDIRECT;/login");
    return { id: session.userId };
  },
}));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ APP_URL: "https://cal.test", meetingServer: null }) }));
vi.mock("@/lib/crypto/encryption", async (orig) => ({ ...(await orig<typeof import("@/lib/crypto/encryption")>()), cipherFromEnv: () => ({ encrypt: (s: string) => s, decrypt: (s: string) => s }) }));
vi.mock("@/lib/jobs/enqueue", () => ({
  enqueue: async (key: string) => {
    queue.reached();
    if (queue.hold) await queue.hold;
    queue.jobs.push(key);
    return "job";
  },
}));

const { saveManagedAction } = await import("@/features/teams/server/actions");

let teamId: string;
beforeEach(async () => {
  teamId = await world(db); // ada, bob, cy, dee in the team; eve outside it
  await manager(db, teamId, "ada");
  await adminActor(db, "ada");
  session.userId = "ada";
  queue.jobs.length = 0;
  queue.hold = null;
  queue.reached = () => {};
});

const copiesOf = (templateId: string) => db.select().from(eventType).where(eq(eventType.parentId, templateId));
const owners = async (templateId: string) => (await copiesOf(templateId)).map((c) => c.ownerUserId).sort();
const hostsOf = async (templateId: string) => (await db.select().from(eventTypeHost).where(eq(eventTypeHost.eventTypeId, templateId))).map((h) => h.userId).sort();
const row = async (id: string) => (await db.select().from(eventType).where(eq(eventType.id, id)))[0];
const personal = (userId: string, slug: string) =>
  db.select().from(eventType).where(and(eq(eventType.ownerUserId, userId), isNull(eventType.teamId), eq(eventType.slug, slug)));
const template = (slug = "intro") => createTeamEventType(db, who("ada"), teamId, "managed", form({ slug }));

type Payload = { lockedFields: string[]; assignees: string[]; assignAll: boolean; assigneeFilter: null };
/** What the Assignment screen posts now that it shows the switch: always the switch and its filter. */
function screenPost(payload: Payload, takeOverFor: string[] = []) {
  const data = new FormData();
  data.set("payload", JSON.stringify(payload));
  for (const id of takeOverFor) data.append("takeOverFor", id);
  return data;
}
const on: Payload = { lockedFields: [], assignees: [], assignAll: true, assigneeFilter: null };
const off = (assignees: string[]): Payload => ({ lockedFields: [], assignees, assignAll: false, assigneeFilter: null });
const save = (id: string, data: FormData) => saveManagedAction(teamId, id, { status: "idle" } as never, data);

async function join(userId: string) {
  await inviteMember(db, who("ada"), teamId, { email: `${userId}@example.com` }, NOW);
  const me = { id: userId, email: `${userId}@example.com`, emailVerified: true };
  const [invite] = await listMyInvitations(db, me, NOW);
  await acceptInvitation(db, me, invite.id, NOW);
}

describe("switching every team member on", () => {
  it("gives everyone a copy; a member already on the address is named with the offer and doesn't block the save", async () => {
    await createEventType(db, "cy", form({ slug: "intro" }));
    const id = await template();
    const state = await save(id, screenPost(on));
    expect(state).toMatchObject({ status: "success", clashes: [{ userId: "cy", slug: "intro", newSlug: "intro-personal" }] });
    expect(await row(id)).toMatchObject({ assignAllTeamMembers: true, assigneeFilter: null });
    expect(await owners(id)).toEqual(["ada", "bob", "dee"]);
    expect(await hostsOf(id)).toEqual(["ada", "bob", "dee"]);
    // The offer, agreed in the next save: hers is renamed, and she gets her copy.
    expect(await save(id, screenPost(on, ["cy"]))).toMatchObject({ status: "success" });
    expect(await owners(id)).toEqual(["ada", "bob", "cy", "dee"]);
    expect(await personal("cy", "intro-personal")).toHaveLength(1);
    expect(queue.jobs).toEqual(["emailSend"]);
  });
});

describe("switching it off", () => {
  it("keeps today's members, ticked, so nobody loses a copy by that alone", async () => {
    const id = await template();
    await save(id, screenPost(on));
    const before = await copiesOf(id);
    const state = await save(id, screenPost(off(["ada", "bob", "cy", "dee"])));
    expect(state).toMatchObject({ status: "success", message: "Assignments saved." });
    expect(await row(id)).toMatchObject({ assignAllTeamMembers: false, assigneeFilter: null });
    // The same copies, not new ones.
    expect((await copiesOf(id)).map((c) => c.id).sort()).toEqual(before.map((c) => c.id).sort());
  });

  it("then a member who joins gets no copy", async () => {
    const id = await template();
    await save(id, screenPost(on));
    await save(id, screenPost(off(["ada", "bob", "cy", "dee"])));
    await join("eve");
    expect(await owners(id)).not.toContain("eve");
  });
});

describe("a member left out when they joined", () => {
  it("is named on the screen, with the take-over, until a save takes it", async () => {
    const id = await template();
    await save(id, screenPost(on));
    await createEventType(db, "eve", form({ slug: "intro" }));
    await join("eve");
    expect(await owners(id)).not.toContain("eve");
    expect(await managedAssignment(db, who("ada"), teamId, id)).toEqual({
      copies: ["ada", "bob", "cy", "dee"],
      clashes: [{ userId: "eve", slug: "intro", newSlug: "intro-personal" }],
    });
    expect(await save(id, screenPost(on, ["eve"]))).toMatchObject({ status: "success" });
    expect(await managedAssignment(db, who("ada"), teamId, id)).toEqual({ copies: ["ada", "bob", "cy", "dee", "eve"], clashes: [] });
  });

  it("names a member on the address who isn't assigned too, so ticking them shows it before saving", async () => {
    await createEventType(db, "cy", form({ slug: "intro" }));
    const id = await template();
    expect(await managedAssignment(db, who("ada"), teamId, id)).toEqual({ copies: [], clashes: [{ userId: "cy", slug: "intro", newSlug: "intro-personal" }] });
  });

  it("is shown only to the team's managers: a plain member is refused, another team's manager finds nothing", async () => {
    const id = await template();
    expect(await code(managedAssignment(db, who("dee"), teamId, id))).toBe("FORBIDDEN");
    const other = await createTeam(db, "ada", { name: "Other", slug: "other", logoUrl: null, brandColor: null });
    await manager(db, other, "eve");
    expect(await code(managedAssignment(db, who("eve"), teamId, id))).toBe("NOT_FOUND");
  });
});

describe("who may switch it", () => {
  it("a plain member may not: refused, and nothing changes", async () => {
    const id = await template();
    session.userId = "dee";
    expect(await save(id, screenPost(on))).toMatchObject({ status: "error", message: "Your role in this team doesn't allow that." });
    expect(await row(id)).toMatchObject({ assignAllTeamMembers: false });
    expect(await copiesOf(id)).toEqual([]);
  });

  it("a signed-out caller may not", async () => {
    const id = await template();
    session.userId = null;
    await expect(save(id, screenPost(on))).rejects.toThrow(/NEXT_REDIRECT/);
    expect(await row(id)).toMatchObject({ assignAllTeamMembers: false });
  });
});

describe("at the same time", () => {
  it("two saves switching it on: one copy each, and neither fails", async () => {
    const id = await template();
    const states = await Promise.all([1, 2].map(() => save(id, screenPost(on))));
    expect(states.map((s) => s.status)).toEqual(["success", "success"]);
    expect(await owners(id)).toEqual(["ada", "bob", "cy", "dee"]);
    expect(await hostsOf(id)).toEqual(["ada", "bob", "cy", "dee"]);
  });

  /** A save that takes cy's address over is held while it queues her mail, inside its transaction. */
  async function heldSave(id: string, payload: Payload) {
    let release = () => {};
    queue.hold = new Promise<void>((r) => (release = r));
    const reached = new Promise<void>((r) => (queue.reached = r));
    const saving = save(id, screenPost(payload, ["cy"]));
    await reached;
    return { saving, release };
  }

  it("a join during a save that switches it on waits for the save, then gets a copy", async () => {
    await createEventType(db, "cy", form({ slug: "intro" }));
    const id = await template();
    const { saving, release } = await heldSave(id, on);
    let joined = false;
    const joining = join("eve").then(() => (joined = true));
    await new Promise((r) => setTimeout(r, 300));
    expect(joined).toBe(false);
    release();
    expect((await saving).status).toBe("success");
    await joining;
    expect(await owners(id)).toEqual(["ada", "bob", "cy", "dee", "eve"]);
    expect(await hostsOf(id)).toEqual(["ada", "bob", "cy", "dee", "eve"]);
  });

  it("a join during a save that switches it off gets no copy", async () => {
    await createEventType(db, "cy", form({ slug: "intro" }));
    const id = await template();
    await save(id, screenPost(on)); // cy is left out: her take-over is what holds the next save
    const { saving, release } = await heldSave(id, off(["ada", "bob", "cy", "dee"]));
    const joining = join("eve");
    await new Promise((r) => setTimeout(r, 300));
    release();
    expect((await saving).status).toBe("success");
    await joining;
    expect(await owners(id)).toEqual(["ada", "bob", "cy", "dee"]);
    expect(await row(id)).toMatchObject({ assignAllTeamMembers: false });
  });
});
