import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from "@/db/migrate";

/**
 * NFR-013 for custom domains (ADR-0023, Stage 7): a database written by MeetPad 0.32 (migrations up
 * to 0042) upgrades without a manual step. Existing hosts keep serving as they did: the new columns
 * are empty, and no other table changes.
 */

const RELEASE_0_32_LAST_MIGRATION = "0042_organization_platform";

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
const dbName = `upgrade_domains_${Date.now().toString(36)}`;
let pool: Pool | undefined;
const folders: string[] = [];

afterAll(async () => {
  await pool?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.end();
  for (const f of folders) rmSync(f, { recursive: true, force: true });
});

describe("upgrade from 0.32 to custom domains (NFR-013)", () => {
  it("keeps every host serving as before, with no manual step", async () => {
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(inject("databaseUrl"));
    url.pathname = `/${dbName}`;
    pool = new Pool({ connectionString: url.toString(), max: 2 });

    const previous = migrationsUpTo(RELEASE_0_32_LAST_MIGRATION);
    folders.push(previous);
    await runMigrations(pool, previous);

    // As 0.32 wrote them: a subdomain, and a custom domain the CLI added and an operator verified.
    await pool.query(`
      INSERT INTO organization (id, name, slug, custom_domains) VALUES ('acme', 'Acme', 'acme', true);
      INSERT INTO organization_domain (host, organization_id, is_primary) VALUES ('acme.meet.test', 'acme', true);
      INSERT INTO organization_domain (host, organization_id, kind, verified_at) VALUES ('book.acme.example', 'acme', 'custom', now());
      INSERT INTO organization_domain (host, organization_id, kind) VALUES ('pending.acme.example', 'acme', 'custom');
    `);
    const before = (await pool.query(`SELECT host, organization_id, kind, is_primary, verified_at FROM organization_domain ORDER BY host`)).rows;

    await runMigrations(pool);
    await runMigrations(pool);

    const after = await pool.query(`SELECT host, organization_id, kind, is_primary, verified_at, verification_token, checked_at, check_result, failing_since, pending_since FROM organization_domain ORDER BY host`);
    expect(after.rows.map(({ verification_token, checked_at, check_result, failing_since, pending_since, ...rest }) => rest)).toEqual(before);
    for (const row of after.rows) expect([row.verification_token, row.checked_at, row.check_result, row.failing_since, row.pending_since]).toEqual([null, null, null, null, null]);
    // A check result outside the four is refused.
    await expect(pool.query(`UPDATE organization_domain SET check_result = 'maybe' WHERE host = 'acme.meet.test'`)).rejects.toMatchObject({ code: "23514" });
  });
});
