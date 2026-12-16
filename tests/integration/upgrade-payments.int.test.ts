import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from "@/db/migrate";

/**
 * NFR-013 for 0.18.0: a database written by MeetPad 0.17.0 (migrations up to 0033) with a paid
 * booking upgrades without a manual step, its payments intact, and from then on a payment outlives
 * its booking (PAY-003/004: refunds and Stripe's webhooks still find it). Runs in its own database.
 */

const RELEASE_0_17_LAST_MIGRATION = "0033_admin_security";

function migrationsUpTo(tag: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "meetpad-migrations-"));
  cpSync(DEFAULT_MIGRATIONS_FOLDER, dir, { recursive: true });
  const journalPath = path.join(dir, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { idx: number; tag: string }[] };
  const last = journal.entries.find((e) => e.tag === tag);
  if (!last) throw new Error(`No migration ${tag}`);
  writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx <= last.idx) }));
  return dir;
}

const admin = new Pool({ connectionString: inject("databaseUrl"), max: 1 });
const dbName = `upgrade_pay_${Date.now().toString(36)}`;
let pool: Pool | undefined;
const folders: string[] = [];

afterAll(async () => {
  await pool?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.end();
  for (const f of folders) rmSync(f, { recursive: true, force: true });
});

describe("upgrade from 0.17.0 (NFR-013)", () => {
  it("keeps the payments and lets them outlive a deleted host", async () => {
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(inject("databaseUrl"));
    url.pathname = `/${dbName}`;
    pool = new Pool({ connectionString: url.toString(), max: 2 });

    const previous = migrationsUpTo(RELEASE_0_17_LAST_MIGRATION);
    folders.push(previous);
    await runMigrations(pool, previous);

    // Data as 0.17.0 wrote it: a host, a paid event type, a paid booking and an open checkout.
    await pool.query(`INSERT INTO "user" (id, name, email, email_verified, username) VALUES ('u1', 'Ada', 'ada@example.com', true, 'ada')`);
    await pool.query(`INSERT INTO event_type (id, owner_user_id, title, slug, duration_minutes, price_amount, price_currency) VALUES ('et1', 'u1', 'Paid', 'paid', 30, 5000, 'EUR')`);
    for (const [id, status] of [
      ["b1", "accepted"],
      ["b2", "awaiting_payment"],
    ]) {
      await pool.query(
        `INSERT INTO booking (id, uid, manage_token_hash, ical_uid, event_type_id, organizer_id, status, title, start_at, end_at, time_zone)
         VALUES ($1, $1, 'hash', $1, 'et1', 'u1', $2, 'Paid', '2030-01-07T10:00:00Z', '2030-01-07T10:30:00Z', 'UTC')`,
        [id, status],
      );
    }
    await pool.query(
      `INSERT INTO payment (id, booking_id, provider, external_id, external_payment_id, amount, currency, status, hold_until, paid_at)
       VALUES ('p1', 'b1', 'stripe', 'cs_1', 'pi_1', 5000, 'EUR', 'paid', now(), now()),
              ('p2', 'b2', 'stripe', 'cs_2', NULL, 5000, 'EUR', 'pending', now(), NULL)`,
    );

    // Upgrade with no manual step, twice (the second run must be a no-op).
    await runMigrations(pool);
    await runMigrations(pool);

    const kept = await pool.query(`SELECT id, booking_id, status, amount FROM payment ORDER BY id`);
    expect(kept.rows).toEqual([
      { id: "p1", booking_id: "b1", status: "paid", amount: 5000 },
      { id: "p2", booking_id: "b2", status: "pending", amount: 5000 },
    ]);

    // The host goes; the bookings cascade with them, the payments stay, unlinked.
    await pool.query(`DELETE FROM "user" WHERE id = 'u1'`);
    expect((await pool.query(`SELECT count(*)::int AS n FROM booking`)).rows[0].n).toBe(0);
    const after = await pool.query(`SELECT id, booking_id, status, external_id FROM payment ORDER BY id`);
    expect(after.rows).toEqual([
      { id: "p1", booking_id: null, status: "paid", external_id: "cs_1" },
      { id: "p2", booking_id: null, status: "pending", external_id: "cs_2" },
    ]);
  });
});
