import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from "@/db/migrate";

/**
 * NFR-013 for the platform API (ADR-0023, Stage 5): a database written by MeetPad 0.30 (migrations
 * up to 0040) upgrades without a manual step. Every organization becomes `active`, with no plan and
 * no limits, so a server keeps doing exactly what it did; no other table changes.
 */

const RELEASE_0_30_LAST_MIGRATION = "0040_organization_settings";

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
const dbName = `upgrade_platform_${Date.now().toString(36)}`;
let pool: Pool | undefined;
const folders: string[] = [];

afterAll(async () => {
  await pool?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.end();
  for (const f of folders) rmSync(f, { recursive: true, force: true });
});

async function rowCounts(db: Pool): Promise<Record<string, number>> {
  const { rows } = await db.query<{ name: string }>(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`,
  );
  const counts: Record<string, number> = {};
  for (const { name } of rows) counts[name] = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${name}"`)).rows[0].n;
  return counts;
}

describe("upgrade from 0.30 to the platform API (NFR-013)", () => {
  it("makes every organization active with no limits, with no manual step", async () => {
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(inject("databaseUrl"));
    url.pathname = `/${dbName}`;
    pool = new Pool({ connectionString: url.toString(), max: 2 });

    const previous = migrationsUpTo(RELEASE_0_30_LAST_MIGRATION);
    folders.push(previous);
    await runMigrations(pool, previous);

    // As 0.30 wrote them: the default organization with its people and settings, and a second one.
    await pool.query(`
      INSERT INTO organization (id, name, slug) VALUES ('acme', 'Acme', 'acme');
      INSERT INTO organization_domain (host, organization_id, is_primary) VALUES ('acme.meet.test', 'acme', true);
      INSERT INTO "user" (id, name, email, email_verified, username, role) VALUES ('u1', 'Ada', 'ada@example.com', true, 'ada', 'admin');
      INSERT INTO "user" (id, name, email, email_verified, username, role, disabled_at) VALUES ('u2', 'Bo', 'bo@example.com', true, 'bo', 'user', now());
      INSERT INTO "user" (id, organization_id, name, email, email_verified, username, role) VALUES ('u3', 'acme', 'Cy', 'cy@example.com', true, 'cy', 'admin');
      INSERT INTO organization_settings (organization_id, app_name, signup_mode) VALUES ('default', 'Soluma Meet', 'invite_only');
    `);
    const before = await rowCounts(pool);

    await runMigrations(pool);
    await runMigrations(pool);

    // Every table 0.30 had keeps its rows (later releases may add tables, which start empty).
    const after = await rowCounts(pool);
    expect(Object.fromEntries(Object.keys(before).map((name) => [name, after[name]]))).toEqual(before);
    expect(Object.entries(after).filter(([name, n]) => !(name in before) && n > 0)).toEqual([]);
    const { rows } = await pool.query(
      `SELECT id, name, slug, status, plan, seat_limit, sms_daily_limit, custom_domains, reported_seats, status_changed_at
         FROM organization ORDER BY id`,
    );
    const untouched = { status: "active", plan: null, seat_limit: null, sms_daily_limit: null, custom_domains: null, reported_seats: null, status_changed_at: null };
    expect(rows).toEqual([
      { id: "acme", name: "Acme", slug: "acme", ...untouched },
      { id: "default", name: "Default", slug: "default", ...untouched },
    ]);
    const settings = await pool.query(`SELECT app_name, signup_mode FROM organization_settings WHERE organization_id = 'default'`);
    expect(settings.rows).toEqual([{ app_name: "Soluma Meet", signup_mode: "invite_only" }]);

    // The new checks hold.
    await expect(pool.query(`UPDATE organization SET status = 'paused' WHERE id = 'acme'`)).rejects.toThrow(/organization_status/);
    await expect(pool.query(`UPDATE organization SET seat_limit = -1 WHERE id = 'acme'`)).rejects.toThrow(/organization_limits/);
  });
});
