import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from "@/db/migrate";
import { createCipher } from "@/lib/crypto/encryption";

/**
 * NFR-013 for 0.30 (ADR-0023, Stage 3): a database written by MeetPad 0.29 (migrations up to 0039)
 * upgrades without a manual step. The settings row becomes the `default` organization's
 * `organization_settings` row with every value kept, the payment account keeps its sealed keys
 * (which still open, now through the organization's cipher), and nothing else changes.
 */

const RELEASE_0_29_LAST_MIGRATION = "0039_tenant_requests";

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
const dbName = `upgrade_settings_${Date.now().toString(36)}`;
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
  for (const { name } of rows) counts[name === "instance_settings" ? "organization_settings" : name] = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${name}"`)).rows[0].n;
  return counts;
}

const KEY = Buffer.alloc(32, 4).toString("base64");

describe("upgrade from 0.29 to settings per organization (NFR-013)", () => {
  it("keeps the settings, the payment account and its sealed keys, with no manual step", async () => {
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(inject("databaseUrl"));
    url.pathname = `/${dbName}`;
    pool = new Pool({ connectionString: url.toString(), max: 2 });

    const previous = migrationsUpTo(RELEASE_0_29_LAST_MIGRATION);
    folders.push(previous);
    await runMigrations(pool, previous);

    // As 0.29 wrote them: the settings singleton, the payment keys sealed without the organization.
    const legacy = createCipher({ current: KEY });
    await pool.query(`
      INSERT INTO "user" (id, name, email, email_verified, username, role) VALUES ('u1', 'Ada', 'ada@example.com', true, 'ada', 'admin');
      INSERT INTO instance_settings (id, app_name, signup_mode, landing_headline, require_two_factor, theme, updated_by)
        VALUES (1, 'Acme Meetings', 'invite_only', 'Book us', true, '{"neutral":"zinc"}', 'u1');
      INSERT INTO instance_asset (kind, bytes, mime_type, sha256, size_bytes) VALUES ('logo', '\\x00', 'image/png', 'h1', 1);
      INSERT INTO rate_limit (id, key, count, last_request) VALUES ('r1', 'pub:book:203.0.113.1', 2, 1);
    `);
    await pool.query(`INSERT INTO payment_settings (id, secret_key_sealed, webhook_secret_sealed, updated_by) VALUES (1, $1, $2, 'u1')`, [
      legacy.encrypt("sk_test_acme", "payment_settings:secret_key"),
      legacy.encrypt("whsec_acme", "payment_settings:webhook_secret"),
    ]);
    const before = await rowCounts(pool);

    await runMigrations(pool);
    await runMigrations(pool);

    const after = await rowCounts(pool);
    expect(after).toEqual({ ...before, ip_rate_limit: 0, oidc_provider: 0, smtp_override: 0, hosted_account: 0, funnel_event: 0, signup: 0 });
    expect((await pool.query(`SELECT to_regclass('instance_settings') AS t`)).rows[0].t).toBeNull();
    expect(
      (await pool.query(`SELECT organization_id, app_name, signup_mode, landing_headline, require_two_factor, theme, updated_by, captcha, embed_allowed_origins, oidc_only FROM organization_settings`)).rows,
    ).toEqual([
      {
        organization_id: "default",
        app_name: "Acme Meetings",
        signup_mode: "invite_only",
        landing_headline: "Book us",
        require_two_factor: true,
        theme: { neutral: "zinc" },
        updated_by: "u1",
        // The new settings start unset: the environment variables decide, as before.
        captcha: null,
        embed_allowed_origins: null,
        oidc_only: null,
      },
    ]);

    // The keys sealed by 0.29 open through the organization's cipher.
    const [row] = (await pool.query(`SELECT organization_id, secret_key_sealed, webhook_secret_sealed FROM payment_settings`)).rows;
    expect(row.organization_id).toBe("default");
    const cipher = createCipher({ current: KEY }).forOrganization("default");
    expect(cipher.decrypt(row.secret_key_sealed, "payment_settings:secret_key")).toBe("sk_test_acme");
    expect(cipher.decrypt(row.webhook_secret_sealed, "payment_settings:webhook_secret")).toBe("whsec_acme");

    // One row per organization: a second for `default` is refused, another organization's accepted.
    const refusal = async (text: string) => pool!.query(text).then(() => "accepted", (err: { code?: string }) => err.code);
    expect(await refusal(`INSERT INTO organization_settings (organization_id) VALUES ('default')`)).toBe("23505");
    expect(await refusal(`INSERT INTO payment_settings (organization_id) VALUES ('default')`)).toBe("23505");
    await pool.query(`INSERT INTO organization (id, name, slug) VALUES ('acme', 'Acme', 'acme')`);
    expect(await refusal(`INSERT INTO organization_settings (organization_id, app_name) VALUES ('acme', 'Acme')`)).toBe("accepted");
    expect(await refusal(`INSERT INTO payment_settings (organization_id) VALUES ('acme')`)).toBe("accepted");
    // Deleting the admin who saved the settings clears only the reference.
    await pool.query(`DELETE FROM "user" WHERE id = 'u1'`);
    expect((await pool.query(`SELECT organization_id, updated_by FROM organization_settings WHERE organization_id = 'default'`)).rows).toEqual([
      { organization_id: "default", updated_by: null },
    ]);
  });
});
