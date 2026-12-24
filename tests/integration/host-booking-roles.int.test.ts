import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { booking, eventType, membership, user } from "@/db/schema";
import { apiBookingTarget } from "@/features/api/server/booking-create";
import { mayBookAnyTime } from "@/features/bookings/server/any-time";
import { bookableEventTypes } from "@/features/bookings/server/bookable";
import { hostCreateBooking, type HostBookingInput, hostSlots } from "@/features/bookings/server/host-booking";
import { createEventType, setEventTypeEnabled } from "@/features/event-types/server/service";
import { createTeamEventType, setHosts } from "@/features/teams/server/event-types";
import type { TeamActor } from "@/features/teams/server/access";
import { createTeam } from "@/features/teams/server/service";
import { testDatabase } from "./helpers";
import { booker, form, managedWorld, manager, MON, NOW, person } from "./team-fixtures";

/**
 * Bookings' "+ Booking" (BKG-017): the event types a person may book for someone, their times, and the booking,
 * for the roles the screen tells apart: a member, the team's manager, a manager of another team and an
 * administrator who runs no team. The list is exactly what `apiBookingTarget` allows. Another organization:
 * `tenant-host-booking`.
 */
const { db, close } = testDatabase();
afterAll(close);

vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ APP_URL: "https://cal.test", JITSI_BASE_URL: "https://meet.jit.si", meetingServer: null }) }));
vi.mock("@/lib/crypto/encryption", async (orig) => ({ ...(await orig<typeof import("@/lib/crypto/encryption")>()), cipherFromEnv: () => ({ encrypt: (s: string) => s, decrypt: (s: string) => s }) }));

const as = (id: string, role: "user" | "admin" = "user"): TeamActor => ({ id, role });
const deps = { cipher: { encrypt: (s: string) => s, decrypt: (s: string) => s } as never, enqueue: (async () => "job") as never, now: NOW };
const ids: Record<string, string> = {};
const WINDOW = { start: MON("00:00"), end: MON("23:59") };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  const teamId = await managedWorld(db); // ada, bob manage acme; cy, dee members; eve outside
  await person(db, "hal", "Hal");
  await person(db, "gus", "Gus", { role: "admin" });
  const other = await createTeam(db, "hal", { name: "Other", slug: "other", logoUrl: null, brandColor: null });
  await manager(db, other, "hal");
  const rr = async (team: string, by: string, slug: string, host: string | null) => {
    const id = await createTeamEventType(db, as(by), team, "round_robin", form({ slug, title: slug }));
    if (host) await setHosts(db, as(by), team, id, { hosts: [{ userId: host, isFixed: false, weight: 100, priority: 2 }], roundRobinWindowDays: 30 });
    return id;
  };
  ids.cyOwn = await createEventType(db, "cy", form({ slug: "cy-own", title: "Cy own" }), { defaultReminder: false });
  ids.cyOff = await createEventType(db, "cy", form({ slug: "cy-off", title: "Cy off" }), { defaultReminder: false });
  await setEventTypeEnabled(db, "cy", ids.cyOff, false);
  ids.gusOwn = await createEventType(db, "gus", form({ slug: "gus-own", title: "Gus own" }), { defaultReminder: false });
  ids.rrCy = await rr(teamId, "ada", "rr-cy", "cy");
  ids.rrDee = await rr(teamId, "ada", "rr-dee", "dee");
  ids.noHosts = await rr(teamId, "ada", "no-hosts", null);
  ids.rrOff = await rr(teamId, "ada", "rr-off", "cy");
  await db.update(eventType).set({ enabled: false }).where(eq(eventType.id, ids.rrOff));
  ids.template = await createTeamEventType(db, as("ada"), teamId, "managed", form({ slug: "tmpl", title: "Template" }));
  ids.rrHal = await rr(other, "hal", "rr-hal", "hal");
});
afterEach(() => vi.useRealTimers());

const listed = async (actor: TeamActor) => (await bookableEventTypes(db, actor)).map((t) => t.id).toSorted();
const names = (...keys: string[]) => keys.map((k) => ids[k]).toSorted();

describe("the event types a person may book for someone", () => {
  it("lists for each role what the booking allows", async () => {
    expect(await listed(as("cy"))).toEqual(names("cyOwn", "rrCy"));
    expect(await listed(as("dee"))).toEqual(names("rrDee"));
    expect(await listed(as("bob"))).toEqual(names("rrCy", "rrDee"));
    expect(await listed(as("hal"))).toEqual(names("rrHal"));
    expect(await listed(as("gus", "admin"))).toEqual(names("gusOwn", "rrCy", "rrDee", "rrHal"));
    expect(await listed(as("eve"))).toEqual([]);
  });

  it("is exactly apiBookingTarget's set, for every event type and every role", async () => {
    const all = (await db.select({ id: eventType.id }).from(eventType)).map((r) => r.id);
    for (const actor of [as("ada"), as("bob"), as("cy"), as("dee"), as("eve"), as("hal"), as("gus", "admin"), as("gus")]) {
      const list = new Set(await listed(actor));
      for (const id of all) expect([actor.id, actor.role, id, list.has(id)]).toEqual([actor.id, actor.role, id, (await apiBookingTarget(db, actor, id)) !== null]);
    }
  });

  it("stays apiBookingTarget's set once hosts are disabled, unverified or gone from the team, and an owner is disabled", async () => {
    const [{ teamId }] = await db.select({ teamId: eventType.teamId }).from(eventType).where(eq(eventType.id, ids.rrCy));
    const team = teamId!;
    const make = async (kind: "round_robin" | "collective", slug: string, hosts: { userId: string; isFixed: boolean }[]) => {
      const id = await createTeamEventType(db, as("ada"), team, kind, form({ slug, title: slug }));
      await setHosts(db, as("ada"), team, id, { hosts: hosts.map((h) => ({ ...h, weight: 100, priority: 2 })), roundRobinWindowDays: 30 });
    };
    await make("collective", "col-cy-dee", [{ userId: "cy", isFixed: true }, { userId: "dee", isFixed: true }]);
    await make("round_robin", "rr-fixed-dee", [{ userId: "cy", isFixed: false }, { userId: "dee", isFixed: true }]);
    await make("round_robin", "rr-pool-dee", [{ userId: "cy", isFixed: false }, { userId: "dee", isFixed: false }]);
    await make("round_robin", "rr-only-bob", [{ userId: "bob", isFixed: false }]);
    await createEventType(db, "dee", form({ slug: "dee-own", title: "Dee own" }), { defaultReminder: false });
    const all = (await db.select({ id: eventType.id }).from(eventType)).map((r) => r.id);
    const actors = [as("ada"), as("bob"), as("cy"), as("dee"), as("hal"), as("gus", "admin"), as("gus")];
    const same = async () => {
      for (const actor of actors) {
        const list = new Set(await listed(actor));
        for (const id of all) expect([actor.id, id, list.has(id)]).toEqual([actor.id, id, (await apiBookingTarget(db, actor, id)) !== null]);
      }
    };
    await same();
    await db.update(user).set({ disabledAt: new Date(NOW) }).where(eq(user.id, "dee"));
    await same();
    await db.update(user).set({ disabledAt: null, emailVerified: false }).where(eq(user.id, "dee"));
    await same();
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, "dee"));
    await db.delete(membership).where(eq(membership.userId, "bob"));
    await same();
  });

  it("offers any time on every listed type, as the booking allows it", async () => {
    for (const actor of [as("cy"), as("bob"), as("hal"), as("gus", "admin")]) {
      const list = await bookableEventTypes(db, actor);
      expect(list.every((t) => t.anyTime)).toBe(true);
      for (const t of list) {
        const [et] = await db.select().from(eventType).where(eq(eventType.id, t.id));
        expect([actor.id, t.id, await mayBookAnyTime(db, et, actor)]).toEqual([actor.id, t.id, true]);
      }
    }
  });
});

const input = (eventTypeId: string, patch: Partial<HostBookingInput> = {}): HostBookingInput => ({
  eventTypeId,
  start: MON("10:00"),
  durationMin: 30,
  attendee: booker(),
  guests: [],
  responses: {},
  anyTime: false,
  ...patch,
});
const NO_TYPE = { ok: false, message: "No such event type of yours." };

describe("times and the booking for someone else's event type", () => {
  it("refuses a member who doesn't host it, a manager of another team and an outsider, as for no such type", async () => {
    for (const [actor, key] of [[as("cy"), "rrDee"], [as("hal"), "rrCy"], [as("bob"), "rrHal"], [as("eve"), "cyOwn"], [as("dee"), "cyOwn"], [as("gus", "admin"), "cyOwn"]] as const) {
      expect(await hostSlots(db, actor, { eventTypeId: ids[key], durationMin: 30, ...WINDOW }, NOW)).toEqual(NO_TYPE);
      expect(await hostCreateBooking(db, actor, input(ids[key]), deps)).toEqual(NO_TYPE);
    }
    expect(await db.select().from(booking)).toHaveLength(0);
  });

  it("gives the team's manager and an administrator in no team the team's times and booking", async () => {
    const slots = await hostSlots(db, as("bob"), { eventTypeId: ids.rrCy, durationMin: 30, ...WINDOW }, NOW);
    expect(slots.ok && slots.slots.some((s) => s.start === MON("10:00"))).toBe(true);
    expect(await hostSlots(db, as("gus", "admin"), { eventTypeId: ids.rrHal, durationMin: 30, ...WINDOW }, NOW)).toMatchObject({ ok: true });
    const made = await hostCreateBooking(db, as("bob"), input(ids.rrCy), deps);
    expect(made).toMatchObject({ ok: true });
    // bob doesn't host it: it opens in the team's view. (cy hosts it, so her own booking goes at 11:00.)
    expect(made.ok && made.href).toMatch(/^\/bookings\?team=.+&booking=/);
    const own = await hostCreateBooking(db, as("cy"), input(ids.cyOwn, { attendee: booker(2), start: MON("11:00") }), deps);
    expect(own.ok && own.href).toBe(`/bookings?booking=${own.ok && own.uid}`);
  });

  it("books any time outside the hours, and still refuses a clash with a booking", async () => {
    const late = MON("22:00");
    expect(await hostCreateBooking(db, as("cy"), input(ids.cyOwn, { start: late }), deps)).toEqual({ ok: false, message: "That time is not available." });
    expect(await hostCreateBooking(db, as("cy"), input(ids.cyOwn, { start: late, anyTime: true }), deps)).toMatchObject({ ok: true });
    expect(await hostCreateBooking(db, as("cy"), input(ids.cyOwn, { start: late, anyTime: true, attendee: booker(3) }), deps)).toEqual({ ok: false, message: "That time is not available." });
  });
});

describe("sending the sheet twice, and the limits", () => {
  it("makes one booking for one key, and answers the second send with it", async () => {
    const once = input(ids.cyOwn, { idempotencyKey: "0f2c6d1e-6c39-4f7e-9d0a-5b2f1c3e4d5a" });
    const [a, b] = [await hostCreateBooking(db, as("cy"), once, deps), await hostCreateBooking(db, as("cy"), once, deps)];
    expect(a).toMatchObject({ ok: true });
    expect(b).toEqual(a);
    expect(await db.select().from(booking)).toHaveLength(1);
  });

  it("answers a retry with its booking, even once the attendee's address is at the limit", async () => {
    const once = input(ids.cyOwn, { idempotencyKey: "7b1e0c4a-2d4f-4b8e-8a7c-1f2e3d4c5b6a" });
    const first = await hostCreateBooking(db, as("cy"), once, deps);
    // The attendee's address reaches the limit with refused sends; the retry of the one that was made still gets it.
    for (let i = 0; i < 10; i++) await hostCreateBooking(db, as("cy"), input(ids.rrHal), deps);
    expect(await hostCreateBooking(db, as("cy"), once, deps)).toEqual(first);
    // Another person sending the same key makes no claim on cy's booking.
    expect(await hostCreateBooking(db, as("bob"), { ...once, eventTypeId: ids.rrCy }, deps)).toEqual({ ok: false, message: "Too many bookings for this email address. Try again later." });
  });

  it("answers two sends at once with the one booking they make", async () => {
    // One host: the second send waits on the host and then finds the slot taken, by its own first send.
    const twice = input(ids.cyOwn, { attendee: booker(40), start: MON("14:00"), idempotencyKey: "3c9d8e7f-6a5b-4c3d-9e2f-1a0b9c8d7e6f" });
    const [a, b] = await Promise.all([hostCreateBooking(db, as("cy"), twice, deps), hostCreateBooking(db, as("cy"), twice, deps)]);
    expect(a).toMatchObject({ ok: true });
    expect(b).toEqual(a);
    expect(await db.select().from(booking).where(eq(booking.startAt, new Date(MON("14:00"))))).toHaveLength(1);
  });

  it("counts the attendee's address and each guest's against the booking page's limits", async () => {
    // Refused bookings count too: the limit comes before anything else, as on the booking page and in the API.
    for (let i = 0; i < 10; i++) await hostCreateBooking(db, as("cy"), input(ids.rrHal), deps);
    expect(await hostCreateBooking(db, as("cy"), input(ids.cyOwn), deps)).toEqual({ ok: false, message: "Too many bookings for this email address. Try again later." });
    const guest = (n: number) => input(ids.rrHal, { attendee: booker(10 + n), guests: ["pat@example.com", "pat@example.com"] });
    for (let i = 0; i < 10; i++) await hostCreateBooking(db, as("cy"), guest(i), deps);
    expect(await hostCreateBooking(db, as("cy"), input(ids.cyOwn, { attendee: booker(30), guests: ["pat@example.com"] }), deps)).toEqual({ ok: false, message: "Too many bookings list this guest. Try again later." });
    expect(await db.select().from(booking)).toHaveLength(0);
  });
});

describe("reading the list", () => {
  /** The reads `bookableEventTypes` sends for `actor`. */
  async function reads(actor: TeamActor): Promise<number> {
    const spies = [vi.spyOn(db, "select"), vi.spyOn(db, "selectDistinct"), vi.spyOn(db, "execute")];
    try {
      await bookableEventTypes(db, actor);
      return spies.reduce((n, spy) => n + spy.mock.calls.length, 0);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }

  it("takes as many reads for an administrator or a manager with many types as with few", async () => {
    const before = { gus: await reads(as("gus", "admin")), bob: await reads(as("bob")) };
    const [{ teamId }] = await db.select({ teamId: eventType.teamId }).from(eventType).where(eq(eventType.id, ids.rrCy));
    for (let i = 0; i < 6; i++) {
      const id = await createTeamEventType(db, as("ada"), teamId!, "round_robin", form({ slug: `more-${i}`, title: `More ${i}` }));
      await setHosts(db, as("ada"), teamId!, id, { hosts: [{ userId: "cy", isFixed: false, weight: 100, priority: 2 }], roundRobinWindowDays: 30 });
      await createEventType(db, "gus", form({ slug: `gus-${i}`, title: `Gus ${i}` }), { defaultReminder: false });
    }
    expect((await bookableEventTypes(db, as("gus", "admin"))).length).toBe(names("gusOwn", "rrCy", "rrDee", "rrHal").length + 12);
    expect({ gus: await reads(as("gus", "admin")), bob: await reads(as("bob")) }).toEqual(before);
  });
});

describe("the times' limit for a signed-in person", () => {
  const ask = (who: TeamActor, key: string, now: number) => hostSlots(db, who, { eventTypeId: ids[key], durationMin: 30, ...WINDOW }, now);

  it("takes 120 asks a minute from one person, refuses the next, and counts nobody else's", async () => {
    // A minute of its own: the limiter keeps its counts in the process.
    const minute = NOW + 3_600_000;
    for (let i = 0; i < 120; i++) expect((await ask(as("cy"), "cyOwn", minute)).ok).toBe(true);
    expect(await ask(as("cy"), "cyOwn", minute)).toEqual({ ok: false, message: "Too many requests for times. Try again in a minute." });
    expect((await ask(as("bob"), "rrCy", minute)).ok).toBe(true);
    expect((await ask(as("cy"), "cyOwn", minute + 60_000)).ok).toBe(true);
  });
});
