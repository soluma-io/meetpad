import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from "@/db/migrate";

/**
 * NFR-013 for offers (0.34): a database written by MeetPad 0.33 (migrations up to 0043) upgrades
 * without a manual step. Existing organizations have no offer (the server's default) and keep
 * every host they have.
 */

const RELEASE_0_33_LAST_MIGRATION = "0043_custom_domains";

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
const dbName = `upgrade_offer_${Date.now().toString(36)}`;
let pool: Pool | undefined;
const folders: string[] = [];

afterAll(async () => {
  await pool?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.end();
  for (const f of folders) rmSync(f, { recursive: true, force: true });
});

describe("upgrade from 0.33 to offers (NFR-013)", () => {
  it("leaves every organization on the default offer with its hosts, with no manual step", async () => {
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(inject("databaseUrl"));
    url.pathname = `/${dbName}`;
    pool = new Pool({ connectionString: url.toString(), max: 2 });

    const previous = migrationsUpTo(RELEASE_0_33_LAST_MIGRATION);
    folders.push(previous);
    await runMigrations(pool, previous);

    // As 0.33 wrote them: an organization on the server's apex and its subdomain, and one made by --host.
    await pool.query(`
      INSERT INTO organization (id, name, slug, plan) VALUES ('acme', 'Acme', 'acme', 'pro'), ('hosted-test', 'Hosted Test', 'hosted-test', null);
      INSERT INTO organization_domain (host, organization_id, is_primary) VALUES ('meet.test', 'acme', true), ('acme.meet.test', 'acme', false);
      INSERT INTO organization_domain (host, organization_id, is_primary) VALUES ('hosted-test.meetpad.test', 'hosted-test', true);
    `);
    const hosts = `SELECT host, organization_id, kind, is_primary FROM organization_domain ORDER BY host`;
    const before = (await pool.query(hosts)).rows;

    await runMigrations(pool);
    await runMigrations(pool);

    expect((await pool.query(hosts)).rows).toEqual(before);
    expect((await pool.query(`SELECT id, plan, offer FROM organization ORDER BY id`)).rows).toEqual([
      { id: "acme", plan: "pro", offer: null },
      { id: "default", plan: null, offer: null },
      { id: "hosted-test", plan: null, offer: null },
    ]);
    await pool.query(`UPDATE organization SET offer = 'hosted' WHERE id = 'hosted-test'`);
    // An offer is a name, not a domain or anything else.
    await expect(pool.query(`UPDATE organization SET offer = 'Meetpad.app' WHERE id = 'acme'`)).rejects.toMatchObject({ code: "23514" });
  });
});
