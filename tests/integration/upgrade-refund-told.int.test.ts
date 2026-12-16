import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from "@/db/migrate";

/**
 * NFR-013 for 0.24.0: a database written by MeetPad 0.23.0 (migrations up to 0035) upgrades without
 * a manual step. Bookers of cancelled or declined paid bookings told before the upgrade (more than a
 * day ago) are recorded as told, so a later deletion does not email them again; recent ones, ones
 * still holding a notice and bookings still on are left to the paths that tell them.
 */

const RELEASE_0_20_LAST_MIGRATION = "0035_payment_refund_notice";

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
const dbName = `upgrade_told_${Date.now().toString(36)}`;
let pool: Pool | undefined;
const folders: string[] = [];

afterAll(async () => {
  await pool?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.end();
  for (const f of folders) rmSync(f, { recursive: true, force: true });
});

describe("upgrade from 0.20.2 (NFR-013)", () => {
  it("records the refunds bookers were told of before the upgrade, and nothing else", async () => {
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(inject("databaseUrl"));
    url.pathname = `/${dbName}`;
    pool = new Pool({ connectionString: url.toString(), max: 2 });

    const previous = migrationsUpTo(RELEASE_0_20_LAST_MIGRATION);
    folders.push(previous);
    await runMigrations(pool, previous);

    await pool.query(`INSERT INTO "user" (id, name, email, email_verified, username) VALUES ('u1', 'Ada', 'ada@example.com', true, 'ada')`);
    await pool.query(`INSERT INTO event_type (id, owner_user_id, title, slug, duration_minutes, price_amount, price_currency) VALUES ('et1', 'u1', 'Paid', 'paid', 30, 5000, 'EUR')`);
    // [booking status, cancelled how long ago (days), refunded, notice kept]
    const rows: [string, string, number | null, number, boolean][] = [
      ["old_cancel", "cancelled", 5, 2500, false],
      ["old_none", "cancelled", 5, 0, false],
      ["old_decline", "rejected", 3, 5000, false],
      ["recent", "cancelled", 0, 5000, false],
      ["noticed", "cancelled", 5, 5000, true],
      ["on", "accepted", null, 0, false],
    ];
    for (const [id, status, daysAgo, refunded, noticed] of rows) {
      await pool.query(
        `INSERT INTO booking (id, uid, manage_token_hash, ical_uid, event_type_id, organizer_id, status, title, start_at, end_at, time_zone, cancelled_at, decided_at)
         VALUES ($1, $1, 'hash', $1, 'et1', 'u1', $2::booking_status, 'Paid', '2030-01-07T10:00:00Z', '2030-01-07T10:30:00Z', 'UTC',
                 CASE WHEN $2::text = 'cancelled' THEN now() - make_interval(days => $3::int) END, CASE WHEN $2::text = 'rejected' THEN now() - make_interval(days => $3::int) END)`,
        [id, status, daysAgo ?? 0],
      );
      await pool.query(
        `INSERT INTO payment (id, booking_id, provider, external_id, external_payment_id, amount, currency, status, refunded_amount, hold_until, paid_at, refund_notice_sealed)
         VALUES ($1, $1, 'stripe', 'cs_' || $1, 'pi_' || $1, 5000, 'EUR', $2::payment_status, $3, now(), now() - interval '10 days', $4)`,
        [id, refunded === 0 ? "paid" : refunded < 5000 ? "partially_refunded" : "refunded", refunded, noticed ? "sealed" : null],
      );
    }

    await runMigrations(pool);
    await runMigrations(pool);

    const told = await pool.query(`SELECT id, refund_told_amount AS told, expected_amount, reviewed_at FROM payment ORDER BY id`);
    expect(Object.fromEntries(told.rows.map((r) => [r.id, r.told]))).toEqual({
      old_cancel: 2500,
      old_none: 0,
      old_decline: 5000,
      recent: null,
      noticed: null,
      on: null,
    });
    expect(told.rows.every((r) => r.expected_amount === null && r.reviewed_at === null)).toBe(true);
  });
});
