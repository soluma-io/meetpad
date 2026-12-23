import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auditEvent, outOfOffice } from "@/db/schema";
import { patchApiOoo } from "@/features/api/server/ooo";
import { updateOooAction } from "@/features/out-of-office/server/actions";
import { oooFormSchema } from "@/features/out-of-office/schemas";
import { createOoo } from "@/features/out-of-office/server/service";
import { clearAuditLog, ownerDb, testDatabase } from "./helpers";
import { managedWorld } from "./team-fixtures";

/**
 * A delete that lands while a change to the same entry is being saved. The change has read the entry
 * under the person's lock (a delete does not take it); its UPDATE then waits for the delete and finds
 * no row. The change answers as for an entry that does not exist, on the Time off page and in the API,
 * and writes no audit row.
 */

const { db, close } = testDatabase();
afterAll(close);

const session = vi.hoisted(() => ({ userId: "cy" }));
vi.mock("@/features/audit/server/request", () => ({ requestAuditSource: async (u: { id: string }) => ({ actor: { id: u.id } }) }));
vi.mock("@/lib/auth/session", () => ({ requireUser: async () => ({ id: session.userId }) }));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const NOW = Date.parse("2026-10-01T00:00:00Z");
const idle = { status: "idle" } as const;
const DAYS = { startDate: "2026-10-05", endDate: "2026-10-06" };
const fd = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

beforeEach(async () => {
  await managedWorld(db);
  await clearAuditLog(db);
  session.userId = "cy";
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

type Settled<T> = { value: T } | { error: unknown };

/**
 * Deletes the entry in a transaction left open, starts `save`, waits until the save's UPDATE waits on
 * that delete, then commits the delete.
 */
async function deletedWhileSaving<T>(id: string, save: () => Promise<T>): Promise<Settled<T>> {
  let commit!: () => void;
  const open = new Promise<void>((resolve) => (commit = resolve));
  let deleted!: () => void;
  const ready = new Promise<void>((resolve) => (deleted = resolve));
  const deleting = ownerDb(db).transaction(async (tx) => {
    await tx.delete(outOfOffice).where(eq(outOfOffice.id, id));
    deleted();
    await open;
  });
  await ready;
  let ended = false;
  const saving = save().then(
    (value): Settled<T> => ((ended = true), { value }),
    (error: unknown): Settled<T> => ((ended = true), { error }),
  );
  const waiting = async () =>
    Number(
      (
        await ownerDb(db).execute<{ n: number }>(
          sql`select count(*)::int as n from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock' and query ilike 'update "out_of_office"%'`,
        )
      ).rows[0].n,
    );
  let seen = false;
  for (let i = 0; i < 200 && !ended && !(seen = (await waiting()) > 0); i++) await new Promise((resolve) => setTimeout(resolve, 25));
  commit();
  await deleting;
  // The race was run: the save reached its UPDATE before the delete committed.
  expect(seen).toBe(true);
  return saving;
}

const audits = () => ownerDb(db).select({ action: auditEvent.action }).from(auditEvent);

describe("a delete while a change is saved", () => {
  it("the Time off page says the entry no longer exists", async () => {
    const id = await createOoo(db, "cy", "cy", oooFormSchema.parse(DAYS), { now: NOW });
    const result = await deletedWhileSaving(id, () => updateOooAction(idle, fd({ id, ...DAYS, notes: "Back on Wednesday" })));
    expect(result).toEqual({ value: { status: "error", message: "This entry or person no longer exists." } });
    expect(await db.select().from(outOfOffice)).toEqual([]);
  });

  it("the API answers not_found, and a manager's change leaves no audit row", async () => {
    const id = await createOoo(db, "bob", "cy", oooFormSchema.parse(DAYS), { now: NOW });
    await clearAuditLog(db);
    const result = await deletedWhileSaving(id, () => patchApiOoo(db, "bob", id, { notes: "Back on Wednesday" }, NOW));
    expect(result).toEqual({ value: { ok: false, code: "not_found", message: "No such out-of-office entry.", details: undefined } });
    expect(await audits()).toEqual([]);
  });
});
