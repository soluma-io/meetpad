import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eventType, membership, team } from "@/db/schema";
import { deleteApiEventType } from "@/features/api/server/event-types";
import { deleteEventType, duplicateEventType, setEventTypeEnabled } from "@/features/event-types/server/service";
import type { TeamActor } from "@/features/teams/server/access";
import { lockedCopies } from "@/features/teams/server/copy-locks";
import { createTeamEventType, detachCopies, setManaged } from "@/features/teams/server/event-types";
import { createTeam } from "@/features/teams/server/service";
import { testDatabase } from "./helpers";
import { adminActor, code, form, manager, NOW, world } from "./team-fixtures";

/**
 * A member's copy of a team's managed event type (TEAM-008): its owner may turn it on or off but
 * not delete or duplicate it; the team's managers and the server's admins keep both. A detached
 * copy is the owner's own again. Pages (server actions) and the API refuse alike.
 */

const { db, close } = testDatabase();
afterAll(close);

const session = vi.hoisted(() => ({ user: { id: "cy", role: "user" as string } }));
const redirects = vi.hoisted(() => ({ to: [] as string[] }));
vi.mock("@/lib/auth/session", () => ({ requireUser: async () => session.user }));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => void redirects.to.push(to) }));
vi.mock("@/features/bookings/server/public-context", () => ({ invalidatePublicContext: () => {} }));

const { deleteEventTypeAction, duplicateEventTypeAction } = await import("@/features/event-types/server/actions");

const user = (id: string): TeamActor => ({ id, role: "user" });
let teamId: string;
/** ada: a server admin in the team (not a manager); bob: the team's manager; cy, dee: members. */
let admin: TeamActor;

beforeEach(async () => {
  teamId = await world(db);
  await manager(db, teamId, "bob");
  admin = await adminActor(db, "ada");
  await db.insert(membership).values({ teamId, userId: "ada" });
  redirects.to.length = 0;
  session.user = { id: "cy", role: "user" };
});

/** A managed template assigned to `owners`; each owner's copy by owner. */
async function copies(owners: string[]): Promise<Record<string, string>> {
  const template = await createTeamEventType(db, user("bob"), teamId, "managed", form({ title: "Demo", slug: "demo" }));
  await setManaged(db, user("bob"), teamId, template, { lockedFields: ["title"], assignees: owners, now: NOW });
  const rows = await db.select().from(eventType).where(eq(eventType.parentId, template));
  return Object.fromEntries(rows.map((r) => [r.ownerUserId, r.id]));
}
const exists = async (id: string) => (await db.select().from(eventType).where(eq(eventType.id, id))).length === 1;
/** The person's own event types (a team's template also names its maker as owner). */
const ownedBy = async (owner: string) => (await db.select().from(eventType).where(and(eq(eventType.ownerUserId, owner), isNull(eventType.teamId)))).length;
const apiCode = async (p: ReturnType<typeof deleteApiEventType>) => {
  const r = await p;
  return r.ok ? "OK" : r.code;
};

describe("a member's managed copy (TEAM-008)", () => {
  it("can't be deleted or duplicated by its owner, but can still be turned off and on", async () => {
    const { cy } = await copies(["cy"]);
    expect(await code(deleteEventType(db, user("cy"), cy, NOW))).toBe("MANAGED_COPY");
    expect(await code(duplicateEventType(db, user("cy"), cy))).toBe("MANAGED_COPY");
    expect(await exists(cy)).toBe(true);
    expect(await ownedBy("cy")).toBe(1);
    await setEventTypeEnabled(db, "cy", cy, false);
    await setEventTypeEnabled(db, "cy", cy, true);
  });

  it("is refused by the page's actions with a code the list knows", async () => {
    const { cy } = await copies(["cy"]);
    await deleteEventTypeAction(cy);
    await duplicateEventTypeAction(cy);
    expect(redirects.to).toEqual(["/event-types?error=managed", "/event-types?error=managed"]);
    expect(await exists(cy)).toBe(true);
    expect(await ownedBy("cy")).toBe(1);
  });

  it("is refused through the API with 403 forbidden", async () => {
    const { cy } = await copies(["cy"]);
    const result = await deleteApiEventType(db, { id: "cy", role: "user", viaApp: true }, cy, NOW);
    expect(result).toMatchObject({ ok: false, code: "forbidden" });
    expect(await exists(cy)).toBe(true);
  });

  it("stays the team's when its owner manages another team", async () => {
    const other = await createTeam(db, "eve", { name: "Other", slug: "other", logoUrl: null, brandColor: null });
    await manager(db, other, "cy");
    const { cy } = await copies(["cy"]);
    expect(await code(deleteEventType(db, user("cy"), cy, NOW))).toBe("MANAGED_COPY");
  });

  it("can be deleted and duplicated by its owner who manages the team, on the page and through the API", async () => {
    const { bob } = await copies(["bob", "cy"]);
    session.user = { id: "bob", role: "user" };
    await duplicateEventTypeAction(bob);
    expect(redirects.to).toEqual([]);
    expect(await ownedBy("bob")).toBe(2);
    expect(await apiCode(deleteApiEventType(db, { id: "bob", role: "user", viaApp: true }, bob, NOW))).toBe("OK");
  });

  it("can be deleted and duplicated by its owner who is a server admin, but not by an app acting for them", async () => {
    const { ada } = await copies(["ada"]);
    expect(await apiCode(deleteApiEventType(db, { id: "ada", role: "admin", viaApp: true }, ada, NOW))).toBe("forbidden");
    expect(await code(duplicateEventType(db, admin, ada))).toBe("OK");
    expect(await code(deleteEventType(db, admin, ada, NOW))).toBe("OK");
  });

  it("is the owner's own again once detached (left the team, or unassigned with bookings)", async () => {
    const { cy } = await copies(["cy"]);
    await db.transaction((tx) => detachCopies(tx, eq(eventType.id, cy)));
    expect(await code(duplicateEventType(db, user("cy"), cy))).toBe("OK");
    expect(await code(deleteEventType(db, user("cy"), cy, NOW))).toBe("OK");
  });

  it("is still another person's to nobody else: not found, as before", async () => {
    const { cy } = await copies(["cy"]);
    for (const actor of [user("dee"), user("bob"), user("eve"), admin]) {
      expect(await code(deleteEventType(db, actor, cy, NOW))).toBe("NOT_FOUND");
      expect(await code(duplicateEventType(db, actor, cy))).toBe("NOT_FOUND");
    }
  });

  it("is locked for the list's controls exactly when the server refuses", async () => {
    const template = await createTeamEventType(db, user("bob"), teamId, "managed", form({ slug: "demo" }));
    const [{ name }] = await db.select({ name: team.name }).from(team).where(eq(team.id, teamId));
    expect([...(await lockedCopies(db, user("cy"), [template, null]))]).toEqual([[template, { team: name }]]);
    expect((await lockedCopies(db, user("bob"), [template])).size).toBe(0);
    expect((await lockedCopies(db, admin, [template])).size).toBe(0);
    expect((await lockedCopies(db, { ...admin, viaApp: true }, [template])).size).toBe(1);
  });
});
