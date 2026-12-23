import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { outOfOffice } from "@/db/schema";
import { createOooAction, deleteOooAction, updateOooAction } from "@/features/out-of-office/server/actions";
import { testDatabase } from "./helpers";
import { person, world } from "./team-fixtures";

/**
 * Time off on days already over, through the actions the Time off page calls: "today" is the
 * person's own, in their profile time zone. A new entry starts today or later; no entry ends before
 * today; an entry that has begun keeps its first day and can still be changed and deleted.
 */

const { db, close } = testDatabase();
afterAll(close);

const session = vi.hoisted(() => ({ userId: "cy" }));
vi.mock("@/features/audit/server/request", () => ({ requestAuditSource: async (u: { id: string }) => ({ actor: { id: u.id } }) }));
vi.mock("@/lib/auth/session", () => ({ requireUser: async () => ({ id: session.userId }) }));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

/** Wednesday 7 October 2026, noon UTC: still the 7th in UTC, already the 8th in Auckland (UTC+13). */
const NOW = Date.parse("2026-10-07T12:00:00Z");
const idle = { status: "idle" } as const;
const fd = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};
const inPast = (field: "startDate" | "endDate") => ({ status: "error", fieldErrors: { [field]: "Pick today or a later day" } });
const rows = (userId = "cy") => db.select().from(outOfOffice).where(eq(outOfOffice.userId, userId));
const utcDay = (date: string) => new Date(`${date}T00:00:00Z`);

beforeEach(async () => {
  await world(db);
  session.userId = "cy";
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a new entry on the Time off page", () => {
  it("starts today or later, and nothing is saved when it does not", async () => {
    expect(await createOooAction(idle, fd({ startDate: "2026-10-06", endDate: "2026-10-08" }))).toMatchObject(inPast("startDate"));
    expect(await createOooAction(idle, fd({ startDate: "2026-10-05", endDate: "2026-10-06" }))).toMatchObject(inPast("startDate"));
    expect(await rows()).toEqual([]);
    expect(await createOooAction(idle, fd({ startDate: "2026-10-07", endDate: "2026-10-07" }))).toMatchObject({ status: "success" });
    expect(await rows()).toHaveLength(1);
  });

  it("counts the days in the person's own time zone", async () => {
    await person(db, "fay", "Fay", { timeZone: "Pacific/Auckland" });
    session.userId = "fay";
    // Fay's today is already the 8th.
    expect(await createOooAction(idle, fd({ startDate: "2026-10-07", endDate: "2026-10-09" }))).toMatchObject(inPast("startDate"));
    expect(await createOooAction(idle, fd({ startDate: "2026-10-08", endDate: "2026-10-09" }))).toMatchObject({ status: "success" });
    // Cy's, in UTC, is still the 7th.
    session.userId = "cy";
    expect(await createOooAction(idle, fd({ startDate: "2026-10-07", endDate: "2026-10-07" }))).toMatchObject({ status: "success" });
  });
});

describe("an entry that has begun", () => {
  /** Monday the 5th through Friday the 9th: under way on the 7th. */
  async function begun(): Promise<string> {
    await db.insert(outOfOffice).values({ id: "away", userId: "cy", startAt: utcDay("2026-10-05"), endAt: utcDay("2026-10-10"), reason: "vacation" });
    return "away";
  }

  it("keeps its first day: the rest can change, the first day can't move to another day already over", async () => {
    const id = await begun();
    const change = (fields: Record<string, string>) => updateOooAction(idle, fd({ id, reason: "vacation", ...fields }));
    expect(await change({ startDate: "2026-10-05", endDate: "2026-10-12", notes: "Longer" })).toMatchObject({ status: "success" });
    expect((await rows())[0]).toMatchObject({ startAt: utcDay("2026-10-05"), endAt: utcDay("2026-10-13"), notes: "Longer" });
    expect(await change({ startDate: "2026-10-04", endDate: "2026-10-12" })).toMatchObject(inPast("startDate"));
    expect(await change({ startDate: "2026-10-06", endDate: "2026-10-12" })).toMatchObject(inPast("startDate"));
    // Ending it yesterday would leave nothing to show: today is the earliest last day.
    expect(await change({ startDate: "2026-10-05", endDate: "2026-10-06" })).toMatchObject(inPast("endDate"));
    expect((await rows())[0]).toMatchObject({ startAt: utcDay("2026-10-05"), endAt: utcDay("2026-10-13") });
    expect(await change({ startDate: "2026-10-05", endDate: "2026-10-07" })).toMatchObject({ status: "success" });
    // Moving its first day to today or later is a change like any other.
    expect(await change({ startDate: "2026-10-07", endDate: "2026-10-07" })).toMatchObject({ status: "success" });
    expect((await rows())[0]).toMatchObject({ startAt: utcDay("2026-10-07"), endAt: utcDay("2026-10-08") });
  });

  it("can be deleted", async () => {
    const id = await begun();
    expect(await deleteOooAction(idle, fd({ id }))).toMatchObject({ status: "success" });
    expect(await rows()).toEqual([]);
  });
});
