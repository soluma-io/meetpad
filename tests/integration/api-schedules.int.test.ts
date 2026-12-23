import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { booking, eventType, membership, outOfOffice, user, webhookDelivery } from "@/db/schema";
import { createBooking } from "@/features/bookings/server/service";
import { resolveBookingTarget } from "@/features/bookings/server/targets";
import { createEventType } from "@/features/event-types/server/service";
import { createWebhook } from "@/features/webhooks/server/service";
import { resetApiRates } from "@/lib/api/auth";
import { createCipher } from "@/lib/crypto/encryption";
import { testDatabase } from "./helpers";
import { adminActor, apiAuth, type ApiAuth, booker, form, manager, MON, NOW, world } from "./team-fixtures";

/** Schedules, out-of-office entries and booking limits through the REST API (API-009). */

const { db, close } = testDatabase();
afterAll(close);
const cipher = createCipher({ current: Buffer.alloc(32, 7).toString("base64") });

const queued = vi.hoisted(() => ({ jobs: [] as { key: string; payload: Record<string, unknown> }[] }));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("@/lib/env", () => ({
  getEnv: () => ({ APP_URL: "https://cal.test", AUTH_SECRET: "test-secret-test-secret-test-secret-00", CAPTCHA: "none", JITSI_BASE_URL: "https://meet.jit.si", meetingServer: null }),
}));
vi.mock("@/lib/jobs/enqueue", () => ({
  enqueue: async (key: string, payload: Record<string, unknown>) => {
    queued.jobs.push({ key, payload });
    return "job";
  },
}));

const schedules = await import("@/app/api/v1/schedules/route");
const schedule = await import("@/app/api/v1/schedules/[id]/route");
const oooList = await import("@/app/api/v1/ooo/route");
const oooOne = await import("@/app/api/v1/ooo/[id]/route");
const limits = await import("@/app/api/v1/me/booking-limits/route");

const req = (key: ApiAuth, method: string, path: string, body?: unknown) =>
  new Request(`https://cal.test${path}`, {
    method,
    headers: { ...key, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const idCtx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over an untyped envelope
const json = async (res: Response) => (await res.json()) as { data: any; error: { code: string; message: string; details?: { path: string }[] } | null };

const week = (weekday: number, start = "09:00", end = "17:00") => ({ weekday, start, end });

let teamId = "";

beforeEach(async () => {
  teamId = await world(db);
  resetApiRates();
  queued.jobs.length = 0;
  // The OOO list hides entries that have ended, relative to the clock.
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("schedules (API-009)", () => {
  it("creates, patches one weekday, makes it the default, and refuses to delete the default", async () => {
    const key = await apiAuth(db, "ada", ["schedules:read", "schedules:write"]);
    const created = await schedules.POST(req(key, "POST", "/api/v1/schedules", { name: "Evenings", timeZone: "Europe/Berlin", rules: [week(1, "17:00", "21:00"), week(2, "17:00", "21:00")], overrides: [] }));
    expect(created.status).toBe(201);
    const { data: made } = await json(created);
    expect(made).toMatchObject({ name: "Evenings", isDefault: false, timeZone: "Europe/Berlin" });

    const list = (await json(await schedules.GET(req(key, "GET", "/api/v1/schedules")))).data as { id: string; isDefault: boolean }[];
    expect(list).toHaveLength(2);

    // Only Tuesday's rules change; the name stays.
    const patched = await json(await schedule.PATCH(req(key, "PATCH", `/api/v1/schedules/${made.id}`, { rules: [week(1, "17:00", "21:00"), week(2, "18:00", "20:00")] }), idCtx(made.id)));
    expect(patched.data.name).toBe("Evenings");
    expect(patched.data.rules).toEqual([week(1, "17:00", "21:00"), week(2, "18:00", "20:00")]);

    expect((await schedule.PATCH(req(key, "PATCH", `/api/v1/schedules/${made.id}`, { nope: 1 }), idCtx(made.id))).status).toBe(400);
    expect((await schedule.PATCH(req(key, "PATCH", `/api/v1/schedules/${made.id}`, { isDefault: false }), idCtx(made.id))).status).toBe(400);

    const promoted = await json(await schedule.PATCH(req(key, "PATCH", `/api/v1/schedules/${made.id}`, { isDefault: true }), idCtx(made.id)));
    expect(promoted.data.isDefault).toBe(true);
    const after = (await json(await schedules.GET(req(key, "GET", "/api/v1/schedules")))).data as { id: string; isDefault: boolean }[];
    expect(after.filter((s) => s.isDefault).map((s) => s.id)).toEqual([made.id]);

    expect((await schedule.DELETE(req(key, "DELETE", `/api/v1/schedules/${made.id}`), idCtx(made.id))).status).toBe(409);
  });

  it("deletes a non-default schedule an event type uses; the event type falls back to the default", async () => {
    const key = await apiAuth(db, "ada", ["schedules:read", "schedules:write"]);
    const { data: made } = await json(await schedules.POST(req(key, "POST", "/api/v1/schedules", { name: "Side", timeZone: "UTC", rules: [week(3)], overrides: [] })));
    const et = await createEventType(db, "ada", form({ slug: "uses", scheduleId: made.id }), { defaultReminder: false });
    expect((await schedule.DELETE(req(key, "DELETE", `/api/v1/schedules/${made.id}`), idCtx(made.id))).status).toBe(200);
    const [row] = await db.select().from(eventType).where(eq(eventType.id, et));
    expect(row.scheduleId).toBeNull();
    expect((await schedule.GET(req(key, "GET", `/api/v1/schedules/${made.id}`), idCtx(made.id))).status).toBe(404);
  });

  it("gives another person 404 and a read-only key 403 on writes", async () => {
    const adaKey = await apiAuth(db, "ada", ["schedules:read", "schedules:write"]);
    const mine = (await json(await schedules.GET(req(adaKey, "GET", "/api/v1/schedules")))).data[0];
    const bobKey = await apiAuth(db, "bob", ["schedules:read", "schedules:write"]);
    expect((await schedule.GET(req(bobKey, "GET", `/api/v1/schedules/${mine.id}`), idCtx(mine.id))).status).toBe(404);
    expect((await schedule.PATCH(req(bobKey, "PATCH", `/api/v1/schedules/${mine.id}`, { name: "x" }), idCtx(mine.id))).status).toBe(404);
    expect((await schedule.DELETE(req(bobKey, "DELETE", `/api/v1/schedules/${mine.id}`), idCtx(mine.id))).status).toBe(404);

    const readOnly = await apiAuth(db, "ada", ["schedules:read"]);
    expect((await schedules.POST(req(readOnly, "POST", "/api/v1/schedules", { name: "x", timeZone: "UTC", rules: [], overrides: [] }))).status).toBe(403);
    expect((await schedules.GET(req(readOnly, "GET", "/api/v1/schedules"))).status).toBe(200);
  });

  it("reports validation problems with their paths", async () => {
    const key = await apiAuth(db, "ada", ["schedules:read", "schedules:write"]);
    const res = await schedules.POST(req(key, "POST", "/api/v1/schedules", { name: "x", timeZone: "Nowhere/City", rules: [], overrides: [] }));
    expect(res.status).toBe(400);
    expect((await json(res)).error?.details?.map((d) => d.path)).toContain("timeZone");
  });
});

describe("out of office (API-009)", () => {
  const entry = (patch: Record<string, unknown> = {}) => ({ startDate: "2026-10-05", endDate: "2026-10-06", reason: "vacation", ...patch });

  it("creates an entry that forwards to bob and queues an OOO_CREATED delivery; an overlap is 409", async () => {
    // Forwarding goes to someone who shares a team.
    await db.insert(membership).values({ teamId, userId: "ada" });
    await createWebhook(db, cipher, "ada", { url: "https://hooks.example.com/x", eventTypeId: null, triggers: ["OOO_CREATED"] });
    const key = await apiAuth(db, "ada", ["schedules:read", "schedules:write"]);
    const res = await oooList.POST(req(key, "POST", "/api/v1/ooo", entry({ forwardToUserId: "bob", notes: "Back soon" })));
    expect(res.status).toBe(201);
    const { data } = await json(res);
    expect(data).toMatchObject({ userId: "ada", startDate: "2026-10-05", endDate: "2026-10-06", reason: "vacation", forwardToUserId: "bob", forwardToName: "Bob" });
    const deliveries = await db.select().from(webhookDelivery);
    expect(deliveries).toHaveLength(1);
    expect(queued.jobs.filter((j) => j.key === "webhookDeliver").map((j) => j.payload.deliveryId)).toEqual([deliveries[0].id]);

    expect((await oooList.POST(req(key, "POST", "/api/v1/ooo", entry({ startDate: "2026-10-06", endDate: "2026-10-08" })))).status).toBe(409);
    expect((await oooList.POST(req(key, "POST", "/api/v1/ooo", entry({ startDate: "2026-11-05", endDate: "2026-11-05", forwardToUserId: "eve" })))).status).toBe(409);
    expect((await oooList.POST(req(key, "POST", "/api/v1/ooo", entry({ startDate: "2026-11-09", endDate: "2026-11-05" })))).status).toBe(400);
  });

  it("refuses an entry that ends before today, and takes one that began earlier or a first day moved to another day already over", async () => {
    // The clock reads Thursday 1 October 2026; ada's profile is in UTC.
    const key = await apiAuth(db, "ada", ["schedules:read", "schedules:write"]);
    const refusedAt = async (res: Response, path: string) => {
      expect(res.status, path).toBe(400);
      const { error } = await json(res);
      expect(error?.code, path).toBe("validation_failed");
      expect(error?.message, path).toBe("Invalid body.");
      expect(error?.details?.map((d) => d.path), path).toEqual([path]);
    };
    await refusedAt(await oooList.POST(req(key, "POST", "/api/v1/ooo", entry({ startDate: "2026-09-28", endDate: "2026-09-30" }))), "endDate");
    expect(await db.select().from(outOfOffice)).toHaveLength(0);

    // Recorded late: began on Monday, ends tomorrow.
    const made = await oooList.POST(req(key, "POST", "/api/v1/ooo", entry({ startDate: "2026-09-28", endDate: "2026-10-02" })));
    expect(made.status).toBe(201);
    const { data } = await json(made);
    expect(data).toMatchObject({ startDate: "2026-09-28", endDate: "2026-10-02" });

    const patch = (body: Record<string, unknown>) => oooOne.PATCH(req(key, "PATCH", `/api/v1/ooo/${data.id}`, body), idCtx(data.id));
    expect((await json(await patch({ notes: "Sent late" }))).data).toMatchObject({ startDate: "2026-09-28", notes: "Sent late" });
    // A late-recorded start corrected by the system it came from: an earlier day, already over too.
    expect((await json(await patch({ startDate: "2026-09-25" }))).data).toMatchObject({ startDate: "2026-09-25", endDate: "2026-10-02" });
    await refusedAt(await patch({ endDate: "2026-09-30" }), "endDate");
    expect((await json(await patch({ startDate: "2026-10-01" }))).data).toMatchObject({ startDate: "2026-10-01", endDate: "2026-10-02", notes: "Sent late" });
    expect(await db.select().from(outOfOffice)).toHaveLength(1);
  });

  it("changes an entry that has ended while its days stay as they are; its end can't move to another day already over", async () => {
    const key = await apiAuth(db, "ada", ["schedules:read", "schedules:write"]);
    // The 21st through the 25th of September, over before Thursday the 1st.
    await db.insert(outOfOffice).values({ id: "ended", userId: "ada", startAt: new Date("2026-09-21T00:00:00Z"), endAt: new Date("2026-09-26T00:00:00Z"), reason: "vacation" });
    const patch = (body: Record<string, unknown>) => oooOne.PATCH(req(key, "PATCH", "/api/v1/ooo/ended", body), idCtx("ended"));
    const noted = await patch({ notes: "Synced" });
    expect(noted.status).toBe(200);
    expect((await json(noted)).data).toMatchObject({ startDate: "2026-09-21", endDate: "2026-09-25", notes: "Synced" });
    const moved = await patch({ endDate: "2026-09-24" });
    expect(moved.status).toBe(400);
    expect((await json(moved)).error?.details?.map((d) => d.path)).toEqual(["endDate"]);
    expect((await db.select().from(outOfOffice))[0]).toMatchObject({ endAt: new Date("2026-09-26T00:00:00Z"), notes: "Synced" });
  });

  it("keeps an entry's stored instants when its days stay as they are, after the person moves to another time zone", async () => {
    const key = await apiAuth(db, "ada", ["schedules:read", "schedules:write"]);
    // Saved in UTC: the 5th and 6th of October from midnight UTC.
    const { data } = await json(await oooList.POST(req(key, "POST", "/api/v1/ooo", entry())));
    const [before] = await db.select().from(outOfOffice);
    expect(before).toMatchObject({ startAt: new Date("2026-10-05T00:00:00Z"), endAt: new Date("2026-10-07T00:00:00Z") });
    await db.update(user).set({ timeZone: "Pacific/Honolulu" }).where(eq(user.id, "ada"));
    const res = await oooOne.PATCH(req(key, "PATCH", `/api/v1/ooo/${data.id}`, { notes: "Moved" }), idCtx(data.id));
    expect(res.status).toBe(200);
    expect((await db.select().from(outOfOffice))[0]).toMatchObject({ startAt: before.startAt, endAt: before.endAt, notes: "Moved" });
  });

  it("patches and deletes an entry, keeping the keys not sent", async () => {
    const key = await apiAuth(db, "ada", ["schedules:read", "schedules:write"]);
    const { data } = await json(await oooList.POST(req(key, "POST", "/api/v1/ooo", entry({ notes: "Hi" }))));
    const patched = await json(await oooOne.PATCH(req(key, "PATCH", `/api/v1/ooo/${data.id}`, { endDate: "2026-10-09" }), idCtx(data.id)));
    expect(patched.data).toMatchObject({ startDate: "2026-10-05", endDate: "2026-10-09", reason: "vacation", notes: "Hi" });
    expect((await oooOne.DELETE(req(key, "DELETE", `/api/v1/ooo/${data.id}`), idCtx(data.id))).status).toBe(200);
    expect(await db.select().from(outOfOffice)).toHaveLength(0);
  });

  it("lets bob, who manages cy's team, create for cy and list cy's entries; cy cannot touch bob's", async () => {
    await manager(db, teamId, "bob");
    const bob = await apiAuth(db, "bob", ["schedules:read", "schedules:write"]);
    const cy = await apiAuth(db, "cy", ["schedules:read", "schedules:write"]);
    const res = await oooList.POST(req(bob, "POST", "/api/v1/ooo", { ...entry(), subjectId: "cy" }));
    expect(res.status).toBe(201);
    expect((await json(res)).data).toMatchObject({ userId: "cy", createdByName: "Bob" });

    const listed = await json(await oooList.GET(req(bob, "GET", "/api/v1/ooo?subjectId=cy")));
    expect(listed.data.map((e: { userId: string }) => e.userId)).toEqual(["cy"]);
    expect((await json(await oooList.GET(req(cy, "GET", "/api/v1/ooo")))).data).toHaveLength(1);

    expect((await oooList.POST(req(cy, "POST", "/api/v1/ooo", { ...entry(), subjectId: "bob" }))).status).toBe(403);
    expect((await oooList.GET(req(cy, "GET", "/api/v1/ooo?subjectId=bob"))).status).toBe(403);
    expect((await oooList.GET(req(await apiAuth(db, "eve", ["schedules:read", "schedules:write"]), "GET", "/api/v1/ooo?subjectId=cy"))).status).toBe(404);

    const [row] = await db.select().from(outOfOffice);
    expect((await oooOne.DELETE(req(cy, "DELETE", `/api/v1/ooo/${row.id}`), idCtx(row.id))).status).toBe(200);
  });

  it("gives an admin no out of office for someone else: in cy's team but not its manager, 403", async () => {
    await adminActor(db, "ada");
    await db.insert(membership).values({ teamId, userId: "ada" });
    const ada = await apiAuth(db, "ada", ["schedules:read", "schedules:write"]);
    expect((await oooList.POST(req(ada, "POST", "/api/v1/ooo", { ...entry(), subjectId: "cy" }))).status).toBe(403);
    expect((await oooList.GET(req(ada, "GET", "/api/v1/ooo?subjectId=cy"))).status).toBe(403);
    expect(await db.select().from(outOfOffice)).toHaveLength(0);
  });

  it("filters the list by from and to", async () => {
    const key = await apiAuth(db, "ada", ["schedules:read", "schedules:write"]);
    await oooList.POST(req(key, "POST", "/api/v1/ooo", entry()));
    await oooList.POST(req(key, "POST", "/api/v1/ooo", entry({ startDate: "2026-11-02", endDate: "2026-11-03" })));
    const dates = async (q: string) => (await json(await oooList.GET(req(key, "GET", `/api/v1/ooo${q}`)))).data.map((e: { startDate: string }) => e.startDate);
    expect(await dates("")).toEqual(["2026-10-05", "2026-11-02"]);
    expect(await dates("?from=2026-10-20")).toEqual(["2026-11-02"]);
    expect(await dates("?to=2026-10-20")).toEqual(["2026-10-05"]);
    expect((await oooList.GET(req(key, "GET", "/api/v1/ooo?from=nope"))).status).toBe(400);
  });
});

describe("booking limits (API-009)", () => {
  it("reads defaults, stores a PUT, and the limit takes effect on the sixth booking of the week", async () => {
    const key = await apiAuth(db, "ada", ["schedules:read", "schedules:write"]);
    expect((await json(await limits.GET(req(key, "GET", "/api/v1/me/booking-limits")))).data).toEqual({ bookingLimits: {}, durationLimits: {} });
    expect((await limits.PUT(req(key, "PUT", "/api/v1/me/booking-limits", { bookingLimits: { week: 5 } }))).status).toBe(200);
    expect((await json(await limits.GET(req(key, "GET", "/api/v1/me/booking-limits")))).data).toEqual({ bookingLimits: { week: 5 }, durationLimits: {} });

    await createEventType(db, "ada", form({ slug: "lim" }), { defaultReminder: false });
    const t = (await resolveBookingTarget(db, { username: "ada", slug: "lim" }))!;
    const book = (start: number, n: number) =>
      createBooking(db, { host: t.host, hosts: t.hosts, hostsLabel: t.displayName, eventType: t.eventType, start, durationMin: 30, booker: booker(n), guests: [], now: NOW });
    for (let i = 0; i < 5; i++) await book(MON("09:00") + i * 86_400_000, i + 1);
    await expect(book(MON("10:00"), 6)).rejects.toBeDefined();
    expect(await db.select().from(booking)).toHaveLength(5);
  });

  it("refuses unknown keys, bad values and a read-only key", async () => {
    const key = await apiAuth(db, "ada", ["schedules:read", "schedules:write"]);
    expect((await limits.PUT(req(key, "PUT", "/api/v1/me/booking-limits", { bookings: { week: 5 } }))).status).toBe(400);
    expect((await limits.PUT(req(key, "PUT", "/api/v1/me/booking-limits", { bookingLimits: { week: 0 } }))).status).toBe(400);
    expect((await limits.PUT(req(await apiAuth(db, "ada", ["schedules:read"]), "PUT", "/api/v1/me/booking-limits", { bookingLimits: { week: 2 } }))).status).toBe(403);
  });
});
