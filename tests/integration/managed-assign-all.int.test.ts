import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { booking, eventType, eventTypeHost } from "@/db/schema";
import { createBooking } from "@/features/bookings/server/service";
import { resolveBookingTarget } from "@/features/bookings/server/targets";
import { createEventType } from "@/features/event-types/server/service";
import { managedSchema } from "@/features/teams/schemas";
import { createTeamEventType, setManaged } from "@/features/teams/server/event-types";
import { acceptInvitation, inviteMember, listMyInvitations } from "@/features/teams/server/service";
import { adminActor, booker, code, form, manager, MON, NOW, world } from "./team-fixtures";
import { testDatabase } from "./helpers";
import type { TeamActor } from "@/features/teams/server/access";

const ADMINS = new Set(["ada"]);
/** The person acting, as a signed-in session would carry them (the server admins among them as admins). */
const who = (id: string): TeamActor => ({ id, role: ADMINS.has(id) ? "admin" : "user" });

const { db, close } = testDatabase();
afterAll(close);

const session = vi.hoisted(() => ({ userId: "ada" }));
const queued = vi.hoisted(() => ({ jobs: [] as { key: string; payload: { to: string; sealed: string; template?: string } }[] }));
// These suites are not about the audit log (see audit-*.int.test.ts): the actions' audit source is the bare actor.
vi.mock("@/features/audit/server/request", () => ({ requestAuditSource: async (u: { id: string }) => ({ actor: { id: u.id } }) }));
vi.mock("@/lib/auth/session", () => ({ requireUser: async () => ({ id: session.userId }) }));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ APP_URL: "https://cal.test", meetingServer: null }) }));
vi.mock("@/lib/crypto/encryption", async (orig) => ({ ...(await orig<typeof import("@/lib/crypto/encryption")>()), cipherFromEnv: () => ({ encrypt: (s: string) => s, decrypt: (s: string) => s }) }));
vi.mock("@/lib/jobs/enqueue", () => ({
  enqueue: async (key: string, payload: { to: string; sealed: string }) => {
    queued.jobs.push({ key, payload });
    return "job";
  },
}));

const { saveManagedAction } = await import("@/features/teams/server/actions");

let teamId: string;
beforeEach(async () => {
  teamId = await world(db); // ada, bob, cy, dee in the team; eve outside it
  await manager(db, teamId, "ada"); // the session below acts as the team's manager
  await adminActor(db, "ada"); // and, outside the session, as a server admin who invites
  queued.jobs.length = 0;
  session.userId = "ada";
});

const copiesOf = (templateId: string) => db.select().from(eventType).where(eq(eventType.parentId, templateId));
const personal = (userId: string, slug: string) =>
  db.select().from(eventType).where(and(eq(eventType.ownerUserId, userId), isNull(eventType.teamId), eq(eventType.slug, slug)));
const owners = async (templateId: string) => (await copiesOf(templateId)).map((c) => c.ownerUserId).sort();

async function join(userId: string) {
  await inviteMember(db, who("ada"), teamId, { email: `${userId}@example.com` }, NOW);
  const me = { id: userId, email: `${userId}@example.com`, emailVerified: true };
  const [invite] = await listMyInvitations(db, me, NOW);
  await acceptInvitation(db, me, invite.id, NOW);
}

const template = (slug = "intro") => createTeamEventType(db, who("ada"), teamId, "managed", form({ slug }));
const base = { lockedFields: ["title"], assignees: [] as string[], now: NOW };

describe("managed event types for every member (TEAM-020)", () => {
  it("assignAll gives every current member a copy", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { ...base, assignAll: true });
    expect(await owners(id)).toEqual(["ada", "bob", "cy", "dee"]);
    const [row] = await db.select().from(eventType).where(eq(eventType.id, id));
    expect(row.assignAllTeamMembers).toBe(true);
  });

  it("a member who joins later gets a copy and a host row in the joining transaction", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { ...base, assignAll: true });
    await join("eve");
    expect(await owners(id)).toContain("eve");
    const hosts = await db.select().from(eventTypeHost).where(eq(eventTypeHost.eventTypeId, id));
    expect(hosts.map((h) => h.userId)).toContain("eve");
  });

  it("a joiner with a clashing slug gets no copy unless the template opted in", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { ...base, assignAll: true });
    await createEventType(db, "eve", form({ slug: "intro" }));
    await join("eve");
    expect(await owners(id)).not.toContain("eve");
    expect(await personal("eve", "intro")).toHaveLength(1);
  });

  it("a joiner's clashing event type is renamed and hidden, without email, when the template opted in", async () => {
    const id = await template();
    await setManaged(db, who("ada"), teamId, id, { ...base, assignAll: true, takeOverSlugs: true });
    await createEventType(db, "eve", form({ slug: "intro" }));
    await join("eve");
    expect(await owners(id)).toContain("eve");
    const [renamed] = await personal("eve", "intro-personal");
    expect(renamed.hidden).toBe(true);
    expect(queued.jobs).toEqual([]);
  });

  it("without takeOverSlugs a clashing slug still fails and saves nothing", async () => {
    await createEventType(db, "cy", form({ slug: "intro" }));
    const id = await template();
    expect(await code(setManaged(db, who("ada"), teamId, id, { ...base, assignees: ["cy"] }))).toBe("SLUG_TAKEN:cy");
    expect(await copiesOf(id)).toEqual([]);
    expect(await personal("cy", "intro")).toHaveLength(1);
  });

  it("with takeOverSlugs it renames and hides her event type, keeps her bookings, and reports it", async () => {
    const mine = await createEventType(db, "cy", form({ slug: "intro" }));
    const own = (await resolveBookingTarget(db, { username: "cy", slug: "intro" }))!;
    await createBooking(db, { host: own.host, eventType: own.eventType, start: MON("10:00"), durationMin: 30, booker: booker(1), guests: [], now: NOW });
    const id = await template();
    const result = await setManaged(db, who("ada"), teamId, id, { ...base, assignees: ["cy"], takeOverSlugs: true });
    expect(result.takenOver).toEqual([{ userId: "cy", eventTypeId: mine, oldSlug: "intro", newSlug: "intro-personal" }]);
    const [old] = await db.select().from(eventType).where(eq(eventType.id, mine));
    expect(old).toMatchObject({ slug: "intro-personal", hidden: true, parentId: null });
    expect((await personal("cy", "intro")).map((r) => r.parentId)).toEqual([id]);
    const bookings = await db.select().from(booking).where(eq(booking.eventTypeId, mine));
    expect(bookings).toHaveLength(1);
  });

  it("saveManagedAction emails the member whose event type was renamed", async () => {
    const mine = await createEventType(db, "cy", form({ slug: "intro" }));
    const id = await template();
    const data = new FormData();
    data.set("payload", JSON.stringify({ lockedFields: ["title"], assignees: ["cy"], assignAll: false, takeOverSlugs: true }));
    const state = await saveManagedAction(teamId, id, { status: "idle" } as never, data);
    expect(state.status).toBe("success");
    expect(queued.jobs).toHaveLength(1);
    expect(queued.jobs[0].payload.to).toBe("cy@example.com");
    // The worker words it in the member's language; the job carries only the facts and the editor's address.
    expect(queued.jobs[0].payload.template).toBe("event-type-renamed");
    expect(JSON.parse(queued.jobs[0].payload.sealed)).toEqual({ oldSlug: "intro", newSlug: "intro-personal", url: `https://cal.test/event-types/${mine}` });
  });

  it("a member cannot set assignAll", async () => {
    const id = await template();
    expect(await code(setManaged(db, who("cy"), teamId, id, { ...base, assignAll: true }))).toBe("FORBIDDEN");
  });

  it("the schema defaults both flags to false", () => {
    expect(managedSchema.parse({ lockedFields: [], assignees: [] })).toMatchObject({ assignAll: false, takeOverSlugs: false });
  });
});
