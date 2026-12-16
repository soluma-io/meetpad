import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from "@/db/migrate";

/**
 * LibreCal 0.11 saved the app name with the Identity tab even when it was the default, so an
 * upgraded instance would keep calling itself LibreCal. The upgrade to MeetPad clears the old
 * defaults (null means "the built-in default") and keeps every name an admin chose.
 */

const LIBRECAL_LAST_MIGRATION = "0029_organization_drop";
const OLD_LANDING_BODY =
  "LibreCal is open-source scheduling with everything Cal.com does for scheduling, with no team or paid restrictions. Share a link, let people book time with you, and keep your data on your own server.";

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
const pools: Pool[] = [];
const databases: string[] = [];
const folders: string[] = [];

afterAll(async () => {
  await Promise.all(pools.map((p) => p.end()));
  for (const name of databases) await admin.query(`DROP DATABASE IF EXISTS ${name}`);
  await admin.end();
  for (const f of folders) rmSync(f, { recursive: true, force: true });
});

/** A new database migrated up to `tag`. */
async function databaseAt(tag: string): Promise<Pool> {
  const name = `rename_${Date.now().toString(36)}_${databases.length}`;
  await admin.query(`CREATE DATABASE ${name}`);
  databases.push(name);
  const url = new URL(inject("databaseUrl"));
  url.pathname = `/${name}`;
  const pool = new Pool({ connectionString: url.toString(), max: 2 });
  pools.push(pool);
  const previous = migrationsUpTo(tag);
  folders.push(previous);
  await runMigrations(pool, previous);
  return pool;
}

/** A database at LibreCal 0.11's last migration holding `settings`, then upgraded to now. */
async function upgradeWith(settings: { appName: string | null; landingBody: string | null }) {
  const pool = await databaseAt(LIBRECAL_LAST_MIGRATION);
  await pool.query(`INSERT INTO instance_settings (id, app_name, landing_body) VALUES (1, $1, $2)`, [settings.appName, settings.landingBody]);
  await runMigrations(pool);
  await runMigrations(pool);
  const { rows } = await pool.query(`SELECT app_name, landing_body FROM organization_settings`);
  return rows[0] as { app_name: string | null; landing_body: string | null };
}

describe("upgrade from LibreCal 0.11 to MeetPad", () => {
  it("lets an instance that kept LibreCal's defaults follow MeetPad's", async () => {
    expect(await upgradeWith({ appName: "LibreCal", landingBody: OLD_LANDING_BODY })).toEqual({ app_name: null, landing_body: null });
  });

  it("keeps a name and landing text an admin chose", async () => {
    expect(await upgradeWith({ appName: "Acme Meet", landingBody: "Book a call with Acme." })).toEqual({ app_name: "Acme Meet", landing_body: "Book a call with Acme." });
  });
});

/** The defaults 0.12 to 0.36 spelled "Meetpad"; 0.37 spells the product MeetPad. */
const SPELLING_LAST_MIGRATION = "0044_organization_offer";
const MEETPAD_LANDING_BODY =
  "Meetpad is open-source scheduling with everything Cal.com does for scheduling, with no team or paid restrictions. Share a link, let people book time with you, and keep your data on your own server.";

describe("upgrade from 0.36 to the MeetPad spelling", () => {
  it("lets organizations that stored the old defaults follow MeetPad's, and keeps every name an admin chose", async () => {
    const pool = await databaseAt(SPELLING_LAST_MIGRATION);
    await pool.query(`INSERT INTO organization (id, name, slug) VALUES ('acme', 'Acme', 'acme'), ('beta', 'Beta', 'beta'), ('gamma', 'Gamma', 'gamma')`);
    await pool.query(
      `INSERT INTO organization_settings (organization_id, app_name, landing_body) VALUES ('acme', 'Meetpad', $1), ('beta', 'Acme Meet', 'Book a call with Acme.'), ('gamma', 'MEETPAD', $2)
       ON CONFLICT (organization_id) DO UPDATE SET app_name = EXCLUDED.app_name, landing_body = EXCLUDED.landing_body`,
      [MEETPAD_LANDING_BODY, `${MEETPAD_LANDING_BODY} And more.`],
    );
    await runMigrations(pool);
    await runMigrations(pool);
    const { rows } = await pool.query(`SELECT organization_id, app_name, landing_body FROM organization_settings WHERE organization_id <> 'default' ORDER BY organization_id`);
    expect(rows).toEqual([
      { organization_id: "acme", app_name: null, landing_body: null },
      { organization_id: "beta", app_name: "Acme Meet", landing_body: "Book a call with Acme." },
      { organization_id: "gamma", app_name: "MEETPAD", landing_body: `${MEETPAD_LANDING_BODY} And more.` },
    ]);
  });
});
