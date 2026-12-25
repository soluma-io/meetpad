import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { booking, eventType } from "@/db/schema";
import { createBooking } from "@/features/bookings/server/service";
import { resolveBookingTarget } from "@/features/bookings/server/targets";
import { createEventType } from "@/features/event-types/server/service";
import { managedSchema } from "@/features/teams/schemas";
import { TeamError, type TeamActor } from "@/features/teams/server/access";
import { acceptInvitation, createTeam, inviteMember, listMyInvitations } from "@/features/teams/server/service";
import { createTeamEventType, setManaged } from "@/features/teams/server/event-types";
import { adminActor, booker, code, form, manager, NOW, world } from "./team-fixtures";
import { testDatabase } from "./helpers";

/**
 * The Assignment screen of a managed event type (TEAM-008) when an assigned member already uses its address:
 * the save names every such member, offers the take-over for that save only, keeps the settings the screen
 * doesn't show, and lets only the team's managers take an address over, from the team's members only.
 */

const ADMINS = new Set(["ada"]);
const who = (id: string): TeamActor => ({ id, role: ADMINS.has(id) ? "admin" : "user" });

const { db, close } = testDatabase();
afterAll(close);

const session = vi.hoisted(() => ({ userId: "ada" as string | null }));
const queued = vi.hoisted(() => ({ fail: false, jobs: [] as { key: string; payload: { to: string; sealed: string; template?: string } }[] }));
vi.mock("@/features/audit/server/request", () => ({ requestAuditSource: async (u: { id: string }) => ({ actor: { id: u.id } }) }));
// Like the real one: no session, no action (it redirects to sign-in, which throws).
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
  enqueue: async (key: string, payload: { to: string; sealed: string }) => {
    if (queued.fail) throw new Error("the queue is down");
    queued.jobs.push({ key, payload });
    return "job";
  },
}));

const { saveManagedAction } = await import("@/features/teams/server/actions");

let teamId: string;
beforeEach(async () => {
  teamId = await world(db); // ada, bob, cy, dee in the team; eve outside it
  await manager(db, teamId, "ada");
  await adminActor(db, "ada");
  queued.jobs.length = 0;
  queued.fail = false;
  session.userId = "ada";
});

const copiesOf = (templateId: string) => db.select().from(eventType).where(eq(eventType.parentId, templateId));
const owners = async (templateId: string) => (await copiesOf(templateId)).map((c) => c.ownerUserId).sort();
const personal = (userId: string, slug: string) =>
  db.select().from(eventType).where(and(eq(eventType.ownerUserId, userId), isNull(eventType.teamId), eq(eventType.slug, slug)));
const row = async (id: string) => (await db.select().from(eventType).where(eq(eventType.id, id)))[0];
const template = (slug = "intro") => createTeamEventType(db, who("ada"), teamId, "managed", form({ slug }));

/** What the Assignment screen posts: its payload, and a `takeOverFor` field for each member the person agreed for. */
function screenPost(payload: { lockedFields: string[]; assignees: string[] }, takeOverFor: string[] = []) {
  const data = new FormData();
  data.set("payload", JSON.stringify(payload));
  for (const id of takeOverFor) data.append("takeOverFor", id);
  return data;
}
const save = (id: string, data: FormData) => saveManagedAction(teamId, id, { status: "idle" } as never, data);

describe("a member who already uses the template's address", () => {
  it("is named with the address, every such member at once, and nothing is saved", async () => {
    await createEventType(db, "cy", form({ slug: "intro" }));
    await createEventType(db, "dee", form({ slug: "intro" }));
    await createEventType(db, "dee", form({ slug: "intro-personal" }));
    const id = await template();
    const error = await setManaged(db, who("ada"), teamId, id, { lockedFields: ["title", "locations"], assignees: ["bob", "cy", "dee"], now: NOW }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TeamError);
    expect((error as TeamError).code).toBe("SLUG_TAKEN");
    expect((error as { clashes?: unknown }).clashes).toEqual([
      { userId: "cy", slug: "intro", newSlug: "intro-personal" },
      { userId: "dee", slug: "intro", newSlug: "intro-personal-2" },
    ]);
    expect(await copiesOf(id)).toEqual([]);
    expect((await row(id)).lockedFields).toEqual([]);
    expect(await personal("cy", "intro")).toHaveLength(1);
  });

  it("the screen's save answers with each clash for the list, and the highlighted fields", async () => {
    await createEventType(db, "cy", form({ slug: "intro" }));
    await createEventType(db, "dee", form({ slug: "intro" }));
    const id = await template();
    const state = await save(id, screenPost({ lockedFields: ["title"], assignees: ["bob", "cy", "dee"] }));
    expect(state).toMatchObject({
      status: "error",
      message: "Please fix the highlighted fields.",
      clashes: [
        { userId: "cy", slug: "intro", newSlug: "intro-personal" },
        { userId: "dee", slug: "intro", newSlug: "intro-personal" },
      ],
    });
    expect(state.fieldErrors).toHaveProperty("assignees.cy");
    expect(state.fieldErrors).toHaveProperty("assignees.dee");
    expect(await copiesOf(id)).toEqual([]);
    expect(queued.jobs).toEqual([]);
  });

  it("agreed for one member: theirs is renamed and hidden, they get the mail, and the take-over is not stored", async () => {
    const mine = await createEventType(db, "cy", form({ slug: "intro" }));
    const id = await template();
    const state = await save(id, screenPost({ lockedFields: ["title"], assignees: ["cy"] }, ["cy"]));
    expect(state.status).toBe("success");
    expect(await owners(id)).toEqual(["cy"]);
    expect(await row(mine)).toMatchObject({ slug: "intro-personal", hidden: true, parentId: null });
    expect(queued.jobs.map((j) => [j.payload.to, j.payload.template])).toEqual([["cy@example.com", "event-type-renamed"]]);
    // That save only: the template never learns to take addresses over by itself.
    expect((await row(id)).managedSlugTakeover).toBe(false);
  });

  it("agreed for one of two: the other is still named and nothing is saved, not even the agreed rename", async () => {
    const mine = await createEventType(db, "cy", form({ slug: "intro" }));
    await createEventType(db, "dee", form({ slug: "intro" }));
    const id = await template();
    const state = await save(id, screenPost({ lockedFields: ["title"], assignees: ["cy", "dee"] }, ["cy"]));
    expect(state).toMatchObject({ status: "error", clashes: [{ userId: "dee", slug: "intro", newSlug: "intro-personal" }] });
    expect(await copiesOf(id)).toEqual([]);
    expect(await row(mine)).toMatchObject({ slug: "intro", hidden: false });
    expect(queued.jobs).toEqual([]);
  });

  it("saved twice with the same answer: one rename, one mail", async () => {
    const mine = await createEventType(db, "cy", form({ slug: "intro" }));
    const id = await template();
    expect((await save(id, screenPost({ lockedFields: [], assignees: ["cy"] }, ["cy"]))).status).toBe("success");
    expect((await save(id, screenPost({ lockedFields: [], assignees: ["cy"] }, ["cy"]))).status).toBe("success");
    expect(await row(mine)).toMatchObject({ slug: "intro-personal", hidden: true });
    expect(await personal("cy", "intro-personal-2")).toEqual([]);
    expect(queued.jobs).toHaveLength(1);
  });

  it("a mail that can't be queued takes the rename back with it: nothing is saved", async () => {
    const mine = await createEventType(db, "cy", form({ slug: "intro" }));
    const id = await template();
    queued.fail = true;
    await expect(save(id, screenPost({ lockedFields: [], assignees: ["cy"] }, ["cy"]))).rejects.toThrow(/the queue is down/);
    expect(await row(mine)).toMatchObject({ slug: "intro", hidden: false });
    expect(await copiesOf(id)).toEqual([]);
  });

  it("two saves at once: one copy, one rename, one mail, and neither fails", async () => {
    await createEventType(db, "cy", form({ slug: "intro" }));
    const id = await template();
    const states = await Promise.all([1, 2].map(() => save(id, screenPost({ lockedFields: [], assignees: ["cy"] }, ["cy"]))));
    expect(states.map((s) => s.status)).toEqual(["success", "success"]);
    expect(await owners(id)).toEqual(["cy"]);
    expect(await personal("cy", "intro-personal")).toHaveLength(1);
    expect(queued.jobs).toHaveLength(1);
  });
});

describe("what the screen doesn't show is kept", () => {
  it("an everyone assignment and its stored take-over survive a save of the screen (the filter: managed-attributes)", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { lockedFields: [], assignees: [], assignAll: true, takeOverSlugs: true, now: NOW });
    const state = await save(id, screenPost({ lockedFields: ["title"], assignees: ["cy"] }));
    expect(state.status).toBe("success");
    expect(await row(id)).toMatchObject({ lockedFields: ["title"], assignAllTeamMembers: true, managedSlugTakeover: true });
    expect(await owners(id)).toEqual(["ada", "bob", "cy", "dee"]);
  });

  it("the schema leaves them out when they are not sent", () => {
    const parsed = managedSchema.parse({ lockedFields: [], assignees: [] });
    expect(parsed.assignAll).toBeUndefined();
    expect(parsed.takeOverSlugs).toBeUndefined();
    expect(parsed.assigneeFilter).toBeUndefined();
  });
});

/** 10:00 UTC on a Monday at least a week ahead: upcoming for the action, which saves at the real now. */
function nextMonday10(): number {
  const day = new Date(Date.now() + 7 * 86_400_000);
  day.setUTCDate(day.getUTCDate() + ((8 - day.getUTCDay()) % 7));
  day.setUTCHours(10, 0, 0, 0);
  return day.getTime();
}

describe("copies kept for their bookings", () => {
  async function bookedCopies(n: number) {
    const id = await template();
    const people = ["bob", "cy", "dee"].slice(0, n);
    await setManaged(db, who("ada"), teamId, id, { lockedFields: [], assignees: people, now: NOW });
    for (const [i, username] of people.entries()) {
      const target = (await resolveBookingTarget(db, { username, slug: "intro" }))!;
      await createBooking(db, { host: target.host, eventType: target.eventType, start: nextMonday10(), durationMin: 30, booker: booker(i + 1), guests: [], now: Date.now() });
    }
    return id;
  }

  it("says one copy in the singular", async () => {
    const id = await bookedCopies(1);
    const state = await save(id, screenPost({ lockedFields: [], assignees: [] }));
    expect(state.message).toBe("Saved. 1 member copy with upcoming bookings was kept as a personal event type.");
  });

  it("says two copies in the plural", async () => {
    const id = await bookedCopies(2);
    const state = await save(id, screenPost({ lockedFields: [], assignees: [] }));
    expect(state.message).toBe("Saved. 2 member copies with upcoming bookings were kept as personal event types.");
    expect(await db.select().from(booking)).toHaveLength(2);
  });
});

async function join(userId: string) {
  await inviteMember(db, who("ada"), teamId, { email: `${userId}@example.com` }, NOW);
  const me = { id: userId, email: `${userId}@example.com`, emailVerified: true };
  const [invite] = await listMyInvitations(db, me, NOW);
  await acceptInvitation(db, me, invite.id, NOW);
}

describe("another team's managed copy on the address", () => {
  /** Cy has team Other's managed copy at /intro; returns that copy's id. */
  async function otherTeamsCopy() {
    const other = await createTeam(db, "ada", { name: "Other", slug: "other", logoUrl: null, brandColor: null });
    await manager(db, other, "cy");
    const theirs = await createTeamEventType(db, who("ada"), other, "managed", form({ slug: "intro" }));
    await setManaged(db, who("ada"), other, theirs, { lockedFields: [], assignees: ["cy"], now: NOW });
    const [copy] = await copiesOf(theirs);
    return { theirs, copy: copy.id };
  }

  it("is named without the take-over, and an agreed take-over still renames nothing", async () => {
    const { copy } = await otherTeamsCopy();
    const id = await template();
    const state = await save(id, screenPost({ lockedFields: [], assignees: ["cy"] }, ["cy"]));
    expect(state).toMatchObject({ status: "error", clashes: [{ userId: "cy", slug: "intro", newSlug: null }] });
    expect(await row(copy)).toMatchObject({ slug: "intro", hidden: false });
    expect(queued.jobs).toEqual([]);
  });

  it("is not taken over by a template that takes addresses over either", async () => {
    const { copy, theirs } = await otherTeamsCopy();
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { lockedFields: [], assignees: [], assignAll: true, takeOverSlugs: true, now: NOW }).catch(() => {});
    expect(await row(copy)).toMatchObject({ slug: "intro", hidden: false, parentId: theirs });
    // and the other team still saves its template
    expect(await code(setManaged(db, who("ada"), (await row(theirs)).teamId!, theirs, { lockedFields: ["title"], assignees: ["cy"], now: NOW }))).toBe("OK");
  });
});

describe("every team member, with one who already uses the address", () => {
  it("a member left out when they joined doesn't block saving: the save goes through and names them", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { lockedFields: [], assignees: [], assignAll: true, now: NOW });
    await createEventType(db, "eve", form({ slug: "intro" }));
    await join("eve");
    expect(await owners(id)).not.toContain("eve");
    const state = await save(id, screenPost({ lockedFields: ["title"], assignees: [] }));
    expect(state).toMatchObject({ status: "success", clashes: [{ userId: "eve", slug: "intro", newSlug: "intro-personal" }] });
    expect(await row(id)).toMatchObject({ lockedFields: ["title"], assignAllTeamMembers: true });
    expect(await owners(id)).not.toContain("eve");
    // Agreed in the next save: she gets her copy.
    expect(await save(id, screenPost({ lockedFields: ["title"], assignees: [] }, ["eve"]))).toMatchObject({ status: "success" });
    expect(await owners(id)).toContain("eve");
    expect(await personal("eve", "intro-personal")).toHaveLength(1);
  });
});

describe("who may take an address over", () => {
  it("a plain member of the team may not: refused, and nothing of hers changes", async () => {
    const mine = await createEventType(db, "cy", form({ slug: "intro" }));
    const id = await template();
    session.userId = "dee";
    const state = await save(id, screenPost({ lockedFields: [], assignees: ["cy"] }, ["cy"]));
    expect(state).toMatchObject({ status: "error", message: "Your role in this team doesn't allow that." });
    expect(await row(mine)).toMatchObject({ slug: "intro", hidden: false });
    expect(await copiesOf(id)).toEqual([]);
  });

  it("another team's manager may not: the team is not found for them", async () => {
    const mine = await createEventType(db, "cy", form({ slug: "intro" }));
    const id = await template();
    const other = await createTeam(db, "ada", { name: "Other", slug: "other", logoUrl: null, brandColor: null });
    await manager(db, other, "eve");
    expect(await code(setManaged(db, who("eve"), teamId, id, { lockedFields: [], assignees: ["cy"], takeOverFor: ["cy"], now: NOW }))).toBe("NOT_FOUND");
    expect(await row(mine)).toMatchObject({ slug: "intro", hidden: false });
  });

  it("a signed-out caller may not", async () => {
    const mine = await createEventType(db, "cy", form({ slug: "intro" }));
    const id = await template();
    session.userId = null;
    await expect(save(id, screenPost({ lockedFields: [], assignees: ["cy"] }, ["cy"]))).rejects.toThrow(/NEXT_REDIRECT/);
    expect(await row(mine)).toMatchObject({ slug: "intro", hidden: false });
  });

  it("only from the team's members: an outsider assigned is refused, an outsider only named is left alone", async () => {
    const hers = await createEventType(db, "eve", form({ slug: "intro" }));
    const id = await template();
    const refused = await save(id, screenPost({ lockedFields: [], assignees: ["eve"] }, ["eve"]));
    expect(refused).toMatchObject({ status: "error", message: "Hosts must be members of the team." });
    const named = await save(id, screenPost({ lockedFields: [], assignees: ["cy"] }, ["eve"]));
    expect(named.status).toBe("success");
    expect(await row(hers)).toMatchObject({ slug: "intro", hidden: false });
    expect(queued.jobs).toEqual([]);
  });

  it("an agreed take-over for a member who is not assigned in that save renames nothing", async () => {
    const mine = await createEventType(db, "dee", form({ slug: "intro" }));
    const id = await template();
    expect((await save(id, screenPost({ lockedFields: [], assignees: ["cy"] }, ["dee"]))).status).toBe("success");
    expect(await row(mine)).toMatchObject({ slug: "intro", hidden: false });
  });
});
