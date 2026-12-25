import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { attendee, booking, bookingHost, bookingReassignment, eventType, membership, user } from "@/db/schema";
import { INSIGHTS_COLUMNS, INSIGHTS_KINDS, insightsFilterSchema } from "@/features/insights/schemas";
import { bookingsOverTime, busiest, byEventType, byMember, cancellationReasons, kpis, kpisSql, type QueryRange } from "@/features/insights/server/queries";
import { resolveScope } from "@/features/insights/server/scope";
import { createEventType } from "@/features/event-types/server/service";
import { createTeamEventType, setManaged } from "@/features/teams/server/event-types";
import { createTeam } from "@/features/teams/server/service";
import { testDatabase } from "./helpers";
import { adminActor, code, form, manager, NOW, managedWorld, person } from "./team-fixtures";
import type { TeamActor } from "@/features/teams/server/access";
import type { BookingWording } from "@/db/schema/scheduling";

/** The person acting, as a signed-in session would carry them. */
const who = (id: string): TeamActor => ({ id, role: "user" });

const { db, close } = testDatabase();
afterAll(close);

// The route reads the session and the shared database handle; both are replaced here.
const session = vi.hoisted(() => ({ userId: "bob" }));
vi.mock("@/lib/auth/session", () => ({
  requireUser: async () => {
    const [row] = await db.select({ id: user.id, role: user.role }).from(user).where(eq(user.id, session.userId));
    return row;
  },
}));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
// The downloader's language; English unless a test asks for another.
const language = vi.hoisted(() => ({ locale: "en" as "en" | "de" }));
vi.mock("@/lib/i18n/request", () => ({ requestLocale: async () => language.locale }));

const d = (s: string) => Date.parse(`${s}Z`);
const WEEK: QueryRange = { start: d("2026-10-05T00:00:00"), end: d("2026-10-12T00:00:00"), tz: "UTC" };
const IST: QueryRange = { start: d("2026-10-04T18:30:00"), end: d("2026-10-11T18:30:00"), tz: "Asia/Kolkata" };

let teamId: string;
let rr: string;
let own: string;
let managedCopy: string;
let seq = 0;

type Seed = {
  et: string;
  org: string;
  hosts?: string[];
  status?: "accepted" | "pending" | "cancelled";
  at: string; // 2026-10-05T09:00
  mins?: number;
  reason?: string;
  by?: "attendee" | "host" | "system";
  wording?: BookingWording;
  rescheduled?: boolean;
  hostNoShow?: boolean;
};

async function put(s: Seed): Promise<string> {
  const id = `bk${++seq}`;
  const status = s.status ?? "accepted";
  const start = new Date(d(`${s.at}:00`));
  const end = new Date(start.getTime() + (s.mins ?? 30) * 60_000);
  await db.insert(booking).values({
    id,
    uid: `uid${seq}`,
    manageTokenHash: `h${seq}`,
    icalUid: `ical${seq}`,
    eventTypeId: s.et,
    organizerId: s.org,
    status,
    title: "Meeting",
    startAt: start,
    endAt: end,
    timeZone: "UTC",
    cancellationReason: s.reason ?? null,
    cancelledBy: s.by ?? null,
    wording: s.wording ?? null,
    rescheduled: s.rescheduled ?? false,
    hostNoShow: s.hostNoShow ?? false,
  });
  for (const userId of s.hosts ?? [s.org]) {
    await db.insert(bookingHost).values({ bookingId: id, userId, blockedStart: start, blockedEnd: end, active: status !== "cancelled" });
  }
  return id;
}

beforeEach(async () => {
  teamId = await managedWorld(db);
  rr = await createTeamEventType(db, who("ada"), teamId, "round_robin", form({ slug: "rr", title: "Round robin" }));
  const managed = await createTeamEventType(
    db,
    who("ada"),
    teamId,
    "managed",
    form({ slug: "managed", title: "Managed" }),
  );
  await setManaged(db, who("ada"), teamId, managed, { lockedFields: [], assignees: ["cy"], now: NOW });
  const [copy] = await db.select({ id: eventType.id }).from(eventType).where(eq(eventType.parentId, managed));
  managedCopy = copy.id;
  own = await createEventType(db, "cy", form({ title: "Own", slug: "own" }));

  await put({ et: rr, org: "cy", at: "2026-10-05T09:00" }); // Mon
  await put({ et: rr, org: "cy", at: "2026-10-05T09:30" });
  await put({ et: rr, org: "dee", at: "2026-10-06T14:00", hostNoShow: true }); // Tue
  await put({ et: rr, org: "dee", at: "2026-10-07T10:00", status: "cancelled", reason: "Sick " }); // Wed
  await put({ et: rr, org: "cy", at: "2026-10-07T11:00", status: "cancelled", reason: "sick" });
  await put({ et: rr, org: "dee", at: "2026-10-08T10:00", status: "cancelled", rescheduled: true, reason: "moved" }); // Thu
  const moved = await put({ et: rr, org: "dee", at: "2026-10-08T10:00" });
  await db.insert(attendee).values({ id: "att1", bookingId: moved, name: "Guest", email: "g@example.com", timeZone: "UTC", noShow: true });
  await db.insert(bookingReassignment).values({ id: "re1", bookingId: moved, fromUserId: "cy", toUserId: "dee", actorId: "bob", kind: "manual" });
  await put({ et: own, org: "cy", at: "2026-10-09T09:00" }); // Fri, personal
  await put({ et: rr, org: "dee", at: "2026-10-09T12:00", status: "pending" });
  await put({ et: rr, org: "cy", at: "2026-10-12T09:00" }); // after the week
  await put({ et: managedCopy, org: "cy", at: "2026-10-10T20:00" }); // Sat, managed copy
  await put({ et: own, org: "cy", hosts: ["dee"], at: "2026-10-11T08:00" }); // organizer cy, but only dee is a host
  session.userId = "bob";
});

const TEAM = { kind: "team", teamId: "", memberId: null } as const;
const team = (memberId: string | null = null) => ({ ...TEAM, teamId, memberId });
const self = (userId: string) => ({ kind: "self", userId }) as const;

describe("scope (INS-002)", () => {
  const filter = (patch: Record<string, unknown>) => insightsFilterSchema.parse({ from: "2026-10-05", to: "2026-10-11", ...patch });

  it("gives everyone their own scope without a team", async () => {
    expect(await resolveScope(db, who("cy"), filter({}))).toEqual({ kind: "self", userId: "cy" });
  });
  it("lets owners and admins into team scope, refuses members and hides the team from outsiders", async () => {
    expect(await resolveScope(db, who("bob"), filter({ teamId }))).toEqual({ kind: "team", teamId, memberId: null });
    expect(await code(resolveScope(db, who("ada"), filter({ teamId, memberId: "cy" })))).toBe("OK");
    expect(await code(resolveScope(db, who("cy"), filter({ teamId })))).toBe("FORBIDDEN");
    expect(await code(resolveScope(db, who("eve"), filter({ teamId })))).toBe("NOT_FOUND");
  });
  it("rejects a member filter that is not on the team", async () => {
    expect(await code(resolveScope(db, who("bob"), filter({ teamId, memberId: "eve" })))).toBe("MEMBER_NOT_FOUND");
  });
  it("validates the dates", () => {
    expect(insightsFilterSchema.safeParse({ from: "2026-10-11", to: "2026-10-05" }).success).toBe(false);
    expect(insightsFilterSchema.safeParse({ from: "2026-02-30", to: "2026-03-01" }).success).toBe(false);
    expect(insightsFilterSchema.safeParse({ from: "2020-01-01", to: "2026-03-01" }).success).toBe(false);
  });
});

describe("queries", () => {
  it("kpis for the team, managed copies included and personal bookings left out", async () => {
    expect(await kpis(db, team(), WEEK, null)).toEqual({ created: 9, completed: 5, cancelled: 2, rescheduled: 1, noShowHost: 1, noShowAttendee: 1, reassigned: 1 });
  });

  it("completed counts only bookings that have ended by `now`", async () => {
    const k = await kpis(db, team(), { ...WEEK, now: d("2026-10-06T00:00:00") }, null);
    expect(k.completed).toBe(2);
  });

  it("kpis narrow to a member or an event type", async () => {
    expect((await kpis(db, team("cy"), WEEK, null)).created).toBe(4); // two rr, the cancelled one, the managed copy
    expect(await kpis(db, team(), WEEK, rr)).toMatchObject({ created: 8, completed: 4, cancelled: 2 });
    expect(await kpis(db, team(), WEEK, managedCopy)).toMatchObject({ created: 1, completed: 1 });
  });

  it("self scope counts only bookings the user hosts in booking_host", async () => {
    expect(await kpis(db, self("cy"), WEEK, null)).toMatchObject({ created: 5, completed: 4, cancelled: 1 });
    // The Sunday booking has cy as organizer but dee as the only host.
    expect(await kpis(db, self("dee"), WEEK, null)).toMatchObject({ created: 6, completed: 3, cancelled: 1, rescheduled: 1, noShowHost: 1 });
    expect(await kpis(db, self("eve"), WEEK, null)).toMatchObject({ created: 0 });
  });

  it("bookingsOverTime buckets by local day and week", async () => {
    expect(await bookingsOverTime(db, team(), WEEK, null, "day")).toEqual([
      { bucket: "2026-10-05", accepted: 2, cancelled: 0 },
      { bucket: "2026-10-06", accepted: 1, cancelled: 0 },
      { bucket: "2026-10-07", accepted: 0, cancelled: 2 },
      { bucket: "2026-10-08", accepted: 1, cancelled: 0 },
      { bucket: "2026-10-09", accepted: 0, cancelled: 0 },
      { bucket: "2026-10-10", accepted: 1, cancelled: 0 },
    ]);
    expect(await bookingsOverTime(db, team(), WEEK, null, "week")).toEqual([{ bucket: "2026-10-05", accepted: 5, cancelled: 2 }]);
    expect(await bookingsOverTime(db, team(), WEEK, null, "month")).toEqual([{ bucket: "2026-10-01", accepted: 5, cancelled: 2 }]);
  });

  it("bookingsOverTime follows the viewer's zone", async () => {
    const days = await bookingsOverTime(db, team(), IST, null, "day");
    // Saturday 20:00 UTC is Sunday 01:30 in Kolkata.
    expect(days.at(-1)).toEqual({ bucket: "2026-10-11", accepted: 1, cancelled: 0 });
  });

  it("byMember ranks hosts, lists members with none, and shares add up", async () => {
    expect(await byMember(db, team(), WEEK, null)).toEqual([
      { userId: "cy", name: "Cy", bookings: 3, weight: null, sharePct: 60, noShows: 0 },
      { userId: "dee", name: "Dee", bookings: 2, weight: null, sharePct: 40, noShows: 1 },
      { userId: "ada", name: "Ada", bookings: 0, weight: null, sharePct: 0, noShows: 0 },
      { userId: "bob", name: "Bob", bookings: 0, weight: null, sharePct: 0, noShows: 0 },
    ]);
  });

  it("byMember reports the round-robin weight on a filtered event type", async () => {
    await db.execute(sql`INSERT INTO event_type_host (event_type_id, user_id, weight) VALUES (${rr}, 'cy', 200), (${rr}, 'dee', 100)`);
    const rows = await byMember(db, team(), WEEK, rr);
    expect(rows.map((r) => [r.userId, r.bookings, r.weight])).toEqual([["cy", 2, 200], ["dee", 2, 100], ["ada", 0, null], ["bob", 0, null]]);
  });

  it("byMember gives no weight on an event type of another team", async () => {
    // cy is also in Beta, with a weight on Beta's round robin; Acme's report must not say what it is.
    await person(db, "hal", "Hal");
    const beta = await createTeam(db, "hal", { name: "Beta", slug: "beta", logoUrl: null, brandColor: null });
    await manager(db, beta, "hal");
    await db.insert(membership).values({ teamId: beta, userId: "cy" });
    const betaRr = await createTeamEventType(db, who("hal"), beta, "round_robin", form({ slug: "beta-rr", title: "Beta" }));
    await db.execute(sql`INSERT INTO event_type_host (event_type_id, user_id, weight) VALUES (${betaRr}, 'cy', 7)`);
    const rows = await byMember(db, team(), WEEK, betaRr);
    expect(rows.find((r) => r.userId === "cy")?.weight).toBeNull();
    expect((await byMember(db, { kind: "team", teamId: beta, memberId: null }, WEEK, betaRr)).find((r) => r.userId === "cy")?.weight).toBe(7);
  });

  it("byMember in self scope is the user alone", async () => {
    expect(await byMember(db, self("cy"), WEEK, null)).toEqual([{ userId: "cy", name: "Cy", bookings: 4, weight: null, sharePct: 100, noShows: 0 }]);
  });

  it("byEventType counts booked bookings per event type", async () => {
    expect(await byEventType(db, team(), WEEK, null)).toEqual([
      { eventTypeId: rr, title: "Round robin", bookings: 4 },
      { eventTypeId: managedCopy, title: "Managed", bookings: 1 },
    ]);
  });

  it("busiest groups by weekday and hour, and shifts with the zone", async () => {
    expect(await busiest(db, team(), WEEK, null)).toEqual([
      { weekday: 1, hour: 9, bookings: 2 },
      { weekday: 2, hour: 14, bookings: 1 },
      { weekday: 4, hour: 10, bookings: 1 },
      { weekday: 6, hour: 20, bookings: 1 },
    ]);
    expect(await busiest(db, team(), IST, null)).toEqual([
      { weekday: 0, hour: 1, bookings: 1 },
      { weekday: 1, hour: 14, bookings: 1 },
      { weekday: 1, hour: 15, bookings: 1 },
      { weekday: 2, hour: 19, bookings: 1 },
      { weekday: 4, hour: 15, bookings: 1 },
    ]);
  });

  it("cancellationReasons trims and lower-cases, and leaves out reschedules", async () => {
    expect(await cancellationReasons(db, team(), WEEK, null)).toEqual([{ reason: "sick", count: 2 }]);
  });

  it("cancellationReasons groups the app's own reasons by their key, worded in the reader's language", async () => {
    const removed = { by: "system", reason: "The host is no longer available.", wording: { reason: "host_removed" } } as const;
    await put({ et: rr, org: "cy", at: "2026-10-06T09:00", status: "cancelled", ...removed });
    await put({ et: rr, org: "dee", at: "2026-10-06T10:00", status: "cancelled", ...removed });
    // Cancelled when the host's account went, before 0.56.0 kept the key: still the app's own.
    await put({ et: rr, org: "dee", at: "2026-10-06T11:00", status: "cancelled", by: "system", reason: "The host deleted their account." });
    // A person who typed the same words: theirs, grouped as typed.
    await put({ et: rr, org: "cy", at: "2026-10-06T12:00", status: "cancelled", by: "attendee", reason: "The host deleted their account." });
    expect(await cancellationReasons(db, team(), WEEK, null)).toEqual([
      { reason: "The host is no longer available.", count: 2 },
      { reason: "sick", count: 2 },
      { reason: "The host deleted their account.", count: 1 },
      { reason: "the host deleted their account.", count: 1 },
    ]);
    expect(await cancellationReasons(db, team(), WEEK, null, "de")).toEqual([
      { reason: "Der Gastgeber ist nicht mehr verfügbar.", count: 2 },
      { reason: "sick", count: 2 },
      { reason: "Der Gastgeber hat sein Konto gelöscht.", count: 1 },
      { reason: "the host deleted their account.", count: 1 },
    ]);
  });
});

describe("query plans (20,000 bookings)", () => {
  const JAN: QueryRange = { start: d("2025-06-01T00:00:00"), end: d("2025-06-08T00:00:00"), tz: "UTC" };

  async function explain(statement: ReturnType<typeof kpisSql>, { noSeqScan = false } = {}): Promise<string> {
    return db.transaction(async (tx) => {
      if (noSeqScan) await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      const result = await tx.execute<{ "QUERY PLAN": unknown }>(sql`EXPLAIN (FORMAT JSON) ${statement}`);
      return JSON.stringify(result.rows[0]["QUERY PLAN"]);
    });
  }

  beforeEach(async () => {
    const started = Date.now();
    await db.execute(sql`
      INSERT INTO "user" (id, name, email, username, email_verified, time_zone)
      SELECT 'bulku' || i, 'Bulk ' || i, 'bulku' || i || '@example.com', 'bulku' || i, true, 'UTC' FROM generate_series(2, 99) AS i`);
    await db.execute(sql`
      INSERT INTO booking (id, uid, manage_token_hash, ical_uid, event_type_id, organizer_id, status, title, start_at, end_at, time_zone)
      SELECT 'bulk' || i, 'bulkuid' || i, 'bh' || i, 'bical' || i,
        CASE WHEN i % 4 = 0 THEN ${own} ELSE ${rr} END,
        CASE i % 100 WHEN 0 THEN 'cy' WHEN 1 THEN 'dee' ELSE 'bulku' || (i % 100) END,
        'accepted', 'Bulk',
        timestamptz '2025-01-01 00:00:00+00' + ((i % 400) || ' days')::interval + ((i / 400) || ' hours')::interval,
        timestamptz '2025-01-01 00:30:00+00' + ((i % 400) || ' days')::interval + ((i / 400) || ' hours')::interval,
        'UTC'
      FROM generate_series(1, 20000) AS i`);
    await db.execute(sql`
      INSERT INTO booking_host (booking_id, user_id, blocked_start, blocked_end, active)
      SELECT id, organizer_id, start_at, end_at, false FROM booking WHERE id LIKE 'bulk%'`);
    await db.execute(sql`ANALYZE booking`);
    await db.execute(sql`ANALYZE booking_host`);
    await db.execute(sql`ANALYZE event_type`);
    console.info(`insights plan fixture seeded in ${Date.now() - started} ms`);
  });

  it("team scope uses booking_event_type_start_idx and never scans booking sequentially", async () => {
    const plan = await explain(kpisSql(team(), JAN, null));
    expect(plan).toContain("booking_event_type_start_idx");
    expect(plan).not.toMatch(/"Node Type":"Seq Scan"[^}]*"Relation Name":"booking"/);
    const started = Date.now();
    const k = await kpis(db, team(), JAN, null);
    console.info(`team kpis over 20,000 bookings: ${Date.now() - started} ms`);
    expect(k.created).toBeGreaterThan(0);
  });

  it("self scope uses booking_host_user_idx or booking_organizer_start_idx", async () => {
    // At 20,000 rows (about 200 pages) a sequential scan is honestly the cheapest plan for the self query, so
    // the planner is told not to use one: the test proves the indexes are usable, which is what scales.
    const plan = await explain(kpisSql(self("cy"), JAN, null), { noSeqScan: true });
    expect(plan).toMatch(/booking_host_user_idx|booking_organizer_start_idx/);
    expect(plan).not.toMatch(/"Node Type":"Seq Scan"[^}]*"Relation Name":"booking"/);
    const started = Date.now();
    await kpis(db, self("cy"), JAN, null);
    console.info(`self kpis over 20,000 bookings: ${Date.now() - started} ms`);
  });
});

describe("GET /api/insights/{kind} (INS-004)", () => {
  const url = (kind: string, qs: Record<string, string> = {}) =>
    `http://localhost/api/insights/${kind}?${new URLSearchParams({ from: "2026-10-05", to: "2026-10-11", ...qs })}`;
  async function get(kind: string, qs: Record<string, string> = {}) {
    const { GET } = await import("@/app/api/insights/[kind]/route");
    return GET(new Request(url(kind, qs)), { params: Promise.resolve({ kind }) } as never);
  }

  it("returns CSV with a header row and a download name", async () => {
    session.userId = "bob";
    const res = await get("members", { teamId });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="insights-members-2026-10-05-2026-10-11.csv"');
    const lines = (await res.text()).trimEnd().split("\r\n");
    expect(lines[0]).toBe("userId,name,bookings,weight,sharePct,noShows");
    expect(lines[1]).toBe("cy,Cy,3,,60,0");
  });

  it("serves every kind, self scope by default", async () => {
    session.userId = "cy";
    for (const kind of INSIGHTS_KINDS) {
      const res = await get(kind);
      expect(res.status).toBe(200);
      // The header an empty report gets is the one a full one has.
      expect([kind, (await res.text()).split("\r\n")[0]]).toEqual([kind, INSIGHTS_COLUMNS[kind].join(",")]);
    }
    expect((await (await get("kpis")).text()).split("\r\n")[0]).toBe("created,completed,cancelled,rescheduled,noShowHost,noShowAttendee,reassigned");
  });

  it("words the app's own cancel reasons in the downloader's language", async () => {
    await put({ et: rr, org: "cy", at: "2026-10-06T09:00", status: "cancelled", by: "system", reason: "The host is no longer available.", wording: { reason: "host_removed" } });
    session.userId = "bob";
    const csv = async () => (await (await get("cancellations", { teamId })).text()).trimEnd().split("\r\n");
    expect(await csv()).toEqual(["reason,count", "sick,2", "The host is no longer available.,1"]);
    language.locale = "de";
    try {
      expect(await csv()).toEqual(["reason,count", "sick,2", "Der Gastgeber ist nicht mehr verfügbar.,1"]);
    } finally {
      language.locale = "en";
    }
  });

  it("writes a typed reason with its count, safe for a spreadsheet: comma, quote, line break and a leading =", async () => {
    for (const at of ["2026-10-06T09:00", "2026-10-06T10:00", "2026-10-06T11:00"])
      await put({ et: rr, org: "cy", at, status: "cancelled", by: "attendee", reason: '=Late, "really"\nSorry ' });
    session.userId = "bob";
    const res = await get("cancellations", { teamId });
    expect(res.status).toBe(200);
    // Grouped like every typed reason (trimmed, lower-cased); quoted per RFC 4180, the = made plain text.
    expect(await res.text()).toBe('reason,count\r\n"\'=late, ""really""\nsorry",3\r\nsick,2\r\n');
  });

  it("enforces the scope rules", async () => {
    session.userId = "cy";
    expect((await get("kpis", { teamId })).status).toBe(403);
    session.userId = "eve";
    expect((await get("kpis", { teamId })).status).toBe(404);
  });

  it("answers each role as the screen offers it: own bookings for all, the team's for its managers and admins", async () => {
    // hal manages another team (Beta), not this one; gus is a server admin who manages no team and is in none.
    for (const [id, name] of [["hal", "Hal"], ["gus", "Gus"]] as const) await person(db, id, name);
    const beta = await createTeam(db, "hal", { name: "Beta", slug: "beta", logoUrl: null, brandColor: null });
    await manager(db, beta, "hal");
    await adminActor(db, "gus");
    const status = async (who: string, qs: Record<string, string> = {}) => {
      session.userId = who;
      return (await get("over-time", qs)).status;
    };
    const answers: Record<string, [number, number, number]> = {};
    for (const who of ["cy", "bob", "hal", "gus"]) answers[who] = [await status(who), await status(who, { teamId }), await status(who, { teamId, memberId: "cy" })];
    expect(answers).toEqual({
      cy: [200, 403, 403], // a member: their own only
      bob: [200, 200, 200], // the team's manager
      hal: [200, 404, 404], // a manager of another team
      gus: [200, 200, 200], // an admin who manages no team: every team's bookings, as in the Bookings list
    });
    // A member of another team is no member of this one.
    session.userId = "bob";
    expect((await get("members", { teamId, memberId: "hal" })).status).toBe(404);
  });

  it("writes the header of an empty report", async () => {
    session.userId = "eve";
    expect((await (await get("over-time")).text())).toBe("bucket,accepted,cancelled\r\n");
    expect((await (await get("routing-hosts")).text())).toBe("userId,name,routed,booked\r\n");
  });

  it("rejects bad input", async () => {
    session.userId = "bob";
    expect((await get("nope")).status).toBe(404);
    expect((await get("kpis", { from: "2026-10-12" })).status).toBe(400);
  });
});
