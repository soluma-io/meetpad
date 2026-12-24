import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { holidaySetting, membership, organization, outOfOffice, team, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { createOooAction, deleteOooAction, updateOooAction } from "@/features/out-of-office/server/actions";
import { saveHolidaysAction } from "@/features/out-of-office/server/holiday-actions";
import { getHolidaySetting } from "@/features/out-of-office/server/holidays";
import { oooFormSchema } from "@/features/out-of-office/schemas";
import { patchApiOoo } from "@/features/api/server/ooo";
import { forwardFor } from "@/features/out-of-office/server/forward";
import { createOoo, forwardCandidates, listOoo, lockTimeOff, OooError, updateOoo } from "@/features/out-of-office/server/service";
import { resetDatabase, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * Time off between two organizations in one database (ADR-0023), through the actions the page calls,
 * on the app role under row-level security: a person of B who knows the ids of A's entry and person
 * reads nothing, changes nothing and is told no more than for an entry that does not exist.
 */
let db: Database;
const session = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/features/audit/server/request", () => ({ requestAuditSource: async (u: { id: string }) => ({ actor: { id: u.id } }) }));
vi.mock("@/lib/auth/session", () => ({ requireUser: async () => ({ id: session.userId }) }));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const A = "org-a";
const B = "org-b";
const NOW = Date.parse("2026-10-01T00:00:00Z");
const idle = { status: "idle" } as const;
const DAYS = { startDate: "2026-10-05", endDate: "2026-10-06" };
const fd = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};
/** Runs as `org`'s member, signed in there. */
const as = <T>(org: string, work: () => Promise<T>) => {
  session.userId = `${org}_maya`;
  return runAsTenant(org, work);
};

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };

beforeAll(async () => {
  owner = testDatabase();
  await createAppRole(owner.db);
  app = createTenantDatabase(appRoleUrl(owner.url), 2);
  db = app.db;
});
afterAll(async () => {
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  await app.close();
  await owner.close();
});
afterEach(() => {
  vi.useRealTimers();
});
beforeEach(async () => {
  // Days already over are refused: the clock reads the morning of the 1st.
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  for (const org of [A, B]) {
    await owner.db.insert(organization).values({ id: org, name: org.toUpperCase(), slug: org });
    await owner.db.insert(user).values({ id: `${org}_maya`, organizationId: org, name: "Maya", email: "maya@example.com", username: "maya", emailVerified: true });
  }
});

describe("time off in another organization", () => {
  it("is neither read, changed nor deleted, with its ids known", async () => {
    expect(await as(A, () => createOooAction(idle, fd({ ...DAYS, notes: "Private" })))).toMatchObject({ status: "success" });
    const [entry] = await owner.db.select().from(outOfOffice);
    expect(entry).toMatchObject({ userId: `${A}_maya`, notes: "Private" });

    const gone = { status: "error", message: "This entry or person no longer exists." };
    await expect(as(B, () => listOoo(db, `${B}_maya`, `${A}_maya`, NOW))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await as(B, () => listOoo(db, `${B}_maya`, `${B}_maya`, NOW))).toEqual([]);
    expect(await as(B, () => updateOooAction(idle, fd({ id: entry.id, ...DAYS, notes: "Changed" })))).toEqual(gone);
    expect(await as(B, () => deleteOooAction(idle, fd({ id: entry.id })))).toEqual(gone);
    // A's person named for the days (as a team's tab names a member) is one that does not exist for B.
    expect(await as(B, () => createOooAction(idle, fd({ subjectId: `${A}_maya`, startDate: "2026-10-12", endDate: "2026-10-12" })))).toEqual(gone);
    expect(await owner.db.select().from(outOfOffice).where(eq(outOfOffice.userId, `${A}_maya`))).toEqual([entry]);
    expect(await as(B, () => createOooAction(idle, fd({ startDate: "2026-10-12", endDate: "2026-10-12" })))).toMatchObject({ status: "success" });
    // The database itself holds it back: with no condition at all, each organization selects its own rows.
    const all = (org: string) => as(org, async () => (await db.select().from(outOfOffice)).map((row) => row.userId));
    expect(await all(B)).toEqual([`${B}_maya`]);
    expect(await all(A)).toEqual([`${A}_maya`]);

    // The same address by A's own member still works, so the refusals above are about who asks.
    expect(await as(A, () => deleteOooAction(idle, fd({ id: entry.id })))).toMatchObject({ status: "success" });
    expect(await owner.db.select().from(outOfOffice).where(eq(outOfOffice.userId, `${A}_maya`))).toEqual([]);
  });

  it("holds for the public holidays: each saves and reads only their own", async () => {
    expect(await as(A, () => saveHolidaysAction(idle, fd({ countryCode: "DE", disabledDates: "2027-01-01" })))).toMatchObject({ status: "success" });
    expect(await as(B, () => getHolidaySetting(db, `${A}_maya`))).toEqual({ countryCode: null, disabledDates: [] });
    expect(await as(B, () => saveHolidaysAction(idle, fd({ countryCode: "FR", userId: `${A}_maya` })))).toMatchObject({ status: "success" });
    const rows = await owner.db.select().from(holidaySetting);
    expect(rows.map(({ userId, countryCode }) => [userId, countryCode]).sort()).toEqual([[`${A}_maya`, "DE"], [`${B}_maya`, "FR"]]);
  });
});

describe("a teammate to send people to, in another organization", () => {
  it("is never offered or accepted, and the booking page never links to one", async () => {
    for (const org of [A, B]) {
      await owner.db.insert(user).values({ id: `${org}_sam`, organizationId: org, name: "Sam", email: "sam@example.com", username: `sam-${org}`, emailVerified: true });
      await owner.db.insert(team).values({ id: `${org}_team`, organizationId: org, name: "Sales", slug: "sales" });
      await owner.db.insert(membership).values([
        { organizationId: org, teamId: `${org}_team`, userId: `${org}_maya` },
        { organizationId: org, teamId: `${org}_team`, userId: `${org}_sam` },
      ]);
    }
    expect(await as(B, () => forwardCandidates(db, `${B}_maya`))).toEqual([{ id: `${B}_sam`, name: "Sam" }]);
    expect(await as(B, () => forwardCandidates(db, `${A}_maya`, `${B}_maya`))).toEqual([]);
    const refused = { status: "error", message: "Please fix the highlighted fields.", fieldErrors: { forwardToUserId: "Pick a teammate from one of your teams" } };
    expect(await as(B, () => createOooAction(idle, fd({ ...DAYS, forwardToUserId: `${A}_sam` })))).toEqual(refused);
    expect(await as(B, () => createOooAction(idle, fd({ ...DAYS, forwardToUserId: `${B}_sam` })))).toMatchObject({ status: "success" });
    // B's booking page links to B's teammate, by B's own address; no row can name A's (the key includes the organization).
    expect(await as(B, () => forwardFor(db, `${B}_maya`, null, Date.parse("2026-10-05T12:00:00Z")))).toEqual({ until: Date.parse("2026-10-07T00:00:00Z"), to: { name: "Sam", href: `/sam-${B}` } });
    // Through the API, A's person answers as an id nobody has: the refusal says nothing of who exists elsewhere.
    const [entry] = await as(B, () => listOoo(db, `${B}_maya`, `${B}_maya`, 0));
    const patch = (to: string) => as(B, () => patchApiOoo(db, `${B}_maya`, entry.id, { forwardToUserId: to }, Date.parse("2026-10-01T12:00:00Z")));
    const [other, nobody] = [await patch(`${A}_sam`), await patch("nobody-has-this-id")];
    expect(other).toMatchObject({ ok: false, details: [{ path: "forwardToUserId" }] });
    expect(other).toEqual(nobody);
    // A change that leaves the cover alone keeps B's teammate.
    expect(await as(B, () => patchApiOoo(db, `${B}_maya`, entry.id, { notes: "Back Wednesday" }, Date.parse("2026-10-01T12:00:00Z")))).toMatchObject({ ok: true, data: { forwardToUserId: `${B}_sam` } });
  });
});

describe("two saves of one person's time off at once", () => {
  const maya = `${A}_maya`;
  const day = (date: string) => new Date(`${date}T00:00:00Z`);

  /**
   * Runs `save` while another save of Maya's time off is half done: it holds her lock and has written
   * an entry for the 5th and 6th, not yet committed. Once `save` waits on the lock (or, with no lock to
   * wait on, has finished), the other commits. The answer is what `save` ended with.
   */
  async function whileAnotherSaves(save: () => Promise<unknown>): Promise<string> {
    let commit!: () => void;
    let written!: () => void;
    const open = new Promise<void>((resolve) => (commit = resolve));
    const ready = new Promise<void>((resolve) => (written = resolve));
    const other = as(A, () =>
      db.transaction(async (tx) => {
        await lockTimeOff(tx, maya);
        await tx.insert(outOfOffice).values({ id: "other", userId: maya, startAt: day("2026-10-05"), endAt: day("2026-10-07") });
        written();
        await open;
      }),
    );
    await ready;
    let ended: string | undefined;
    const saving = as(A, save).then(
      () => (ended = "saved"),
      (error: unknown) => (ended = error instanceof OooError ? error.code : String(error)),
    );
    // Someone waiting on Maya's lock in this database: a one-number advisory lock shows its low 32 bits as objid.
    const key = sql`hashtext(${`meetpad:out-of-office:${maya}`})::bigint`;
    const waiting = async () =>
      Number(
        (
          await owner.db.execute<{ n: number }>(
            sql`select count(*)::int as n from pg_locks
                where locktype = 'advisory' and not granted and objsubid = 1
                  and database = (select oid from pg_database where datname = current_database())
                  and objid::bigint = (${key} & 4294967295) and classid::bigint = ((${key} >> 32) & 4294967295)`,
          )
        ).rows[0].n,
      );
    for (let i = 0; i < 200 && ended === undefined && (await waiting()) === 0; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    commit();
    await other;
    return saving;
  }

  it("a create waits for the other and then finds the overlap", async () => {
    expect(await whileAnotherSaves(() => createOoo(db, maya, maya, oooFormSchema.parse({ startDate: "2026-10-06", endDate: "2026-10-08" }), { now: NOW }))).toBe("OVERLAPS");
    expect((await owner.db.select().from(outOfOffice)).map((row) => row.id)).toEqual(["other"]);
  });

  it("so does a change moving an entry onto the other's days", async () => {
    const id = await as(A, () => createOoo(db, maya, maya, oooFormSchema.parse({ startDate: "2026-10-12", endDate: "2026-10-12" }), { now: NOW }));
    expect(await whileAnotherSaves(() => updateOoo(db, maya, id, oooFormSchema.parse({ startDate: "2026-10-06", endDate: "2026-10-06" }), { now: NOW }))).toBe("OVERLAPS");
    expect(await owner.db.select({ startAt: outOfOffice.startAt }).from(outOfOffice).where(eq(outOfOffice.id, id))).toEqual([{ startAt: day("2026-10-12") }]);
  });
});

describe("saving the holidays twice", () => {
  it("the same list again changes nothing, and the last of two lists is what stays", async () => {
    const save = (dates: string[]) =>
      as(A, () => {
        const data = fd({ countryCode: "DE" });
        for (const date of dates) data.append("disabledDates", date);
        return saveHolidaysAction(idle, data);
      });
    const stored = () => as(A, () => getHolidaySetting(db, `${A}_maya`));
    await save(["2027-01-01"]);
    await save(["2027-01-01"]);
    expect(await stored()).toEqual({ countryCode: "DE", disabledDates: ["2027-01-01"] });
    // The page sends the second of two quick flips with the first one in it.
    await save(["2027-01-01", "2026-12-25"]);
    expect(await stored()).toEqual({ countryCode: "DE", disabledDates: ["2026-12-25", "2027-01-01"] });
    // At the same moment (a double send): one row, no error.
    const both = await Promise.all([save(["2027-01-01"]), save(["2027-01-01"])]);
    expect(both.map((r) => r.status)).toEqual(["success", "success"]);
    expect(await stored()).toEqual({ countryCode: "DE", disabledDates: ["2027-01-01"] });
    expect(await owner.db.select().from(holidaySetting)).toHaveLength(1);
  });
});
