import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from "@/db/migrate";

/**
 * NFR-013 for 0.31 (ADR-0023, Stage 4): a database written by MeetPad 0.30 (migrations up to 0040)
 * upgrades without a manual step. Nothing moves: the server's identity provider stays in OIDC_*
 * (the `default` organization's, with no row), and the SAML providers keep every value except the
 * plugin's organization column, which MeetPad never used and now keeps empty.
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
const dbName = `upgrade_sso_${Date.now().toString(36)}`;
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

describe("upgrade from 0.30 to identity providers per organization (NFR-013)", () => {
  it("keeps the SAML providers and their sign-ins, with no manual step", async () => {
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(inject("databaseUrl"));
    url.pathname = `/${dbName}`;
    pool = new Pool({ connectionString: url.toString(), max: 2 });

    const previous = migrationsUpTo(RELEASE_0_30_LAST_MIGRATION);
    folders.push(previous);
    await runMigrations(pool, previous);

    // As 0.30 wrote them: a SAML provider and an account linked to it; one row as an older
    // plugin version could have left it, with its organization column set.
    await pool.query(`
      INSERT INTO "user" (id, name, email, email_verified, role) VALUES ('u1', 'Ada', 'ada@example.com', true, 'admin');
      INSERT INTO sso_provider (id, issuer, saml_config, user_id, provider_id, domain, name)
        VALUES ('p1', 'https://meet.example/sp', '{"entryPoint":"https://idp.example/sso"}', 'u1', 'saml-aaaaaaaaaaaa', 'example.com', 'Example IdP');
      INSERT INTO sso_provider (id, issuer, saml_config, user_id, provider_id, sso_organization_id, domain, name)
        VALUES ('p2', 'https://meet.example/sp2', '{"entryPoint":"https://idp2.example/sso"}', 'u1', 'saml-bbbbbbbbbbbb', 'plugin-org', 'example.org', 'Other IdP');
      INSERT INTO account (id, account_id, provider_id, user_id, created_at, updated_at) VALUES ('a1', 'ada-name-id', 'saml-aaaaaaaaaaaa', 'u1', now(), now());
    `);
    const before = await rowCounts(pool);
    const providers = `SELECT organization_id, id, issuer, saml_config, user_id, provider_id, domain, name FROM sso_provider ORDER BY id`;
    const providersBefore = (await pool.query(providers)).rows;

    await runMigrations(pool);
    await runMigrations(pool);

    expect(await rowCounts(pool)).toEqual({ ...before, oidc_provider: 0, smtp_override: 0, hosted_account: 0, funnel_event: 0, signup: 0 });
    expect((await pool.query(providers)).rows).toEqual(providersBefore);
    expect((await pool.query(`SELECT count(*)::int AS n FROM sso_provider WHERE sso_organization_id IS NOT NULL`)).rows[0].n).toBe(0);
    // The new tables are the organization's, under row-level security like every tenant table.
    const rls = await pool.query<{ relname: string; relrowsecurity: boolean }>(
      `SELECT relname, relrowsecurity FROM pg_class WHERE relname IN ('oidc_provider', 'smtp_override') ORDER BY relname`,
    );
    expect(rls.rows).toEqual([
      { relname: "oidc_provider", relrowsecurity: true },
      { relname: "smtp_override", relrowsecurity: true },
    ]);
  });
});
