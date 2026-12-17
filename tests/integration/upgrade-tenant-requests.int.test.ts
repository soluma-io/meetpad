import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from "@/db/migrate";

/**
 * NFR-013 for 0.29 (ADR-0023, Stage 2): a database written by MeetPad 0.28 (migrations up to 0038)
 * upgrades without a manual step. Nothing is lost, keys that became per organization still refuse
 * duplicates inside one, and the singletons keep their row. Runs in its own database.
 */

const RELEASE_0_28_LAST_MIGRATION = "0038_organizations";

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
const dbName = `upgrade_req_${Date.now().toString(36)}`;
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
     WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname NOT IN ('organization', 'organization_domain', 'ip_rate_limit', 'oidc_provider', 'smtp_override', 'hosted_account', 'funnel_event', 'signup') ORDER BY 1`,
  );
  // Tables later releases add or rename (0.30: ip_rate_limit; instance_settings -> organization_settings; 0.31: oidc_provider, smtp_override; self-serve: hosted_account, funnel_event, signup).
  const counts: Record<string, number> = {};
  for (const { name } of rows) counts[name === "instance_settings" ? "organization_settings" : name] = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${name}"`)).rows[0].n;
  return counts;
}

const refusal = async (db: Pool, text: string) => {
  try {
    await db.query(text);
  } catch (err) {
    return (err as { code?: string }).code;
  }
  return "accepted";
};

describe("upgrade from 0.28 to organizations on their own hosts (NFR-013)", () => {
  it("keeps every row and every uniqueness inside the one organization", async () => {
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(inject("databaseUrl"));
    url.pathname = `/${dbName}`;
    pool = new Pool({ connectionString: url.toString(), max: 2 });

    const previous = migrationsUpTo(RELEASE_0_28_LAST_MIGRATION);
    folders.push(previous);
    await runMigrations(pool, previous);

    // Data as 0.28 wrote it, in every table whose keys change.
    await pool.query(`
      INSERT INTO "user" (id, name, email, email_verified, username, role) VALUES ('u1', 'Ada', 'Ada@example.com', true, 'ada', 'admin');
      INSERT INTO team (id, name, slug) VALUES ('t1', 'Sales', 'sales');
      INSERT INTO rate_limit (id, key, count, last_request) VALUES ('r1', 'sign-in:ada@example.com', 2, 1);
      INSERT INTO instance_settings (id, app_name) VALUES (1, 'Acme Meetings');
      INSERT INTO payment_settings (id) VALUES (1);
      INSERT INTO instance_asset (kind, bytes, mime_type, sha256, size_bytes) VALUES ('logo', '\\x00', 'image/png', 'h1', 1);
      INSERT INTO instance_invitation (id, email, role, invited_by, created_at, expires_at) VALUES ('i1', 'bo@example.com', 'user', 'u1', now(), now() + interval '1 day');
      INSERT INTO blocklist_entry (id, kind, value) VALUES ('bl1', 'email', 'spam@example.com');
      INSERT INTO sso_provider (id, issuer, provider_id, domain) VALUES ('sp1', 'https://idp.example.com', 'saml-1', 'example.com');
    `);
    const before = await rowCounts(pool);

    await runMigrations(pool);
    await runMigrations(pool);

    expect(await rowCounts(pool)).toEqual(before);
    expect((await pool.query(`SELECT count(*)::int AS n FROM organization_domain`)).rows[0].n).toBe(0);
    // Since 0.30 (migration 0040) the settings row is keyed by its organization alone.
    expect((await pool.query(`SELECT organization_id, app_name FROM organization_settings`)).rows).toEqual([{ organization_id: "default", app_name: "Acme Meetings" }]);

    // Inside the one organization, duplicates are refused as before (case-insensitively for email).
    const UNIQUE = "23505";
    expect(await refusal(pool, `INSERT INTO "user" (id, name, email, email_verified) VALUES ('u2', 'A', 'ada@EXAMPLE.com', true)`)).toBe(UNIQUE);
    expect(await refusal(pool, `INSERT INTO "user" (id, name, email, email_verified, username) VALUES ('u3', 'A', 'x@example.com', true, 'ADA')`)).toBe(UNIQUE);
    expect(await refusal(pool, `INSERT INTO team (id, name, slug) VALUES ('t2', 'S', 'sales')`)).toBe(UNIQUE);
    expect(await refusal(pool, `INSERT INTO rate_limit (id, key, count, last_request) VALUES ('r2', 'sign-in:ada@example.com', 1, 1)`)).toBe(UNIQUE);
    expect(await refusal(pool, `INSERT INTO organization_settings (app_name) VALUES ('x')`)).toBe(UNIQUE);
    expect(await refusal(pool, `INSERT INTO instance_asset (kind, bytes, mime_type, sha256, size_bytes) VALUES ('logo', '\\x00', 'image/png', 'h2', 1)`)).toBe(UNIQUE);
    expect(await refusal(pool, `INSERT INTO sso_provider (id, issuer, provider_id, domain) VALUES ('sp2', 'https://idp2.example.com', 'saml-1', 'b.com')`)).toBe(UNIQUE);

    // A second organization may reuse them.
    await pool.query(`INSERT INTO organization (id, name, slug) VALUES ('acme', 'Acme', 'acme')`);
    expect(
      await refusal(pool, `INSERT INTO "user" (id, organization_id, name, email, email_verified, username) VALUES ('u4', 'acme', 'Ada', 'ada@example.com', true, 'ada')`),
    ).toBe("accepted");
    expect(await refusal(pool, `INSERT INTO organization_settings (organization_id) VALUES ('acme')`)).toBe("accepted");
  });
});
