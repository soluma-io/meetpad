import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from "@/db/migrate";

/**
 * NFR-013 for many organizations in one server (ADR-0023): a database written by MeetPad 0.27
 * (migrations up to 0037) upgrades without a manual step. Every row lands in the `default`
 * organization, nothing is lost, and the composite keys keep today's delete behaviour. Runs in its
 * own database.
 */

const RELEASE_0_27_LAST_MIGRATION = "0037_event_type_editor_settings";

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
const dbName = `upgrade_org_${Date.now().toString(36)}`;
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
  for (const { name } of rows) {
    counts[name === "instance_settings" ? "organization_settings" : name] = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${name}"`)).rows[0].n;
  }
  return counts;
}

describe("upgrade from 0.27 to many organizations (NFR-013)", () => {
  it("puts every row in the default organization and keeps delete behaviour", async () => {
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(inject("databaseUrl"));
    url.pathname = `/${dbName}`;
    pool = new Pool({ connectionString: url.toString(), max: 2 });

    const previous = migrationsUpTo(RELEASE_0_27_LAST_MIGRATION);
    folders.push(previous);
    await runMigrations(pool, previous);

    // Data as 0.27 wrote it: a host on a team, a schedule, a paid booking, an SSO provider, an audit row.
    await pool.query(`
      INSERT INTO "user" (id, name, email, email_verified, username, role) VALUES ('u1', 'Ada', 'ada@example.com', true, 'ada', 'admin');
      INSERT INTO team (id, name, slug) VALUES ('t1', 'Sales', 'sales');
      INSERT INTO membership (team_id, user_id, is_manager) VALUES ('t1', 'u1', true);
      INSERT INTO schedule (id, user_id, name, time_zone, is_default) VALUES ('s1', 'u1', 'Work', 'UTC', true);
      INSERT INTO event_type (id, owner_user_id, title, slug, duration_minutes, schedule_id, price_amount, price_currency)
        VALUES ('et1', 'u1', 'Intro', 'intro', 30, 's1', 5000, 'EUR');
      INSERT INTO booking (id, uid, manage_token_hash, ical_uid, event_type_id, organizer_id, status, title, start_at, end_at, time_zone)
        VALUES ('b1', 'b1', 'hash', 'b1', 'et1', 'u1', 'accepted', 'Intro', '2030-01-07T10:00:00Z', '2030-01-07T10:30:00Z', 'UTC');
      INSERT INTO payment (id, booking_id, provider, external_id, external_payment_id, amount, currency, status, hold_until, paid_at)
        VALUES ('p1', 'b1', 'stripe', 'cs_1', 'pi_1', 5000, 'EUR', 'paid', now(), now());
      INSERT INTO sso_provider (id, issuer, provider_id, domain, organization_id) VALUES ('sp1', 'https://idp.example.com', 'saml-1', 'example.com', 'plugin-org');
      INSERT INTO audit_event (id, action, actor_id) VALUES ('ae1', 'auth.sign_in', 'u1');
    `);
    const before = await rowCounts(pool);

    // Upgrade with no manual step, twice (the second run must be a no-op).
    await runMigrations(pool);
    await runMigrations(pool);

    expect(await rowCounts(pool)).toEqual({ ...before });
    expect((await pool.query(`SELECT id, name, slug FROM organization`)).rows).toEqual([
      { id: "default", name: "Default", slug: "default" },
    ]);
    // Every row of every tenant table is in `default`.
    const { rows: tenantTables } = await pool.query<{ name: string }>(
      `SELECT DISTINCT c.relname AS name FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attname = 'organization_id' AND NOT a.attisdropped`,
    );
    expect(tenantTables.length).toBeGreaterThan(50);
    for (const { name } of tenantTables) {
      const { rows } = await pool.query(`SELECT count(*)::int AS n FROM "${name}" WHERE organization_id <> 'default'`);
      expect({ name, n: rows[0].n }).toEqual({ name, n: 0 });
    }
    // The SSO plugin's own field moved beside the tenant column; 0.31 empties it, as MeetPad never
    // used it (ADR-0023, Stage 4). The provider's organization is its row's.
    expect((await pool.query(`SELECT organization_id, sso_organization_id FROM sso_provider`)).rows).toEqual([
      { organization_id: "default", sso_organization_id: null },
    ]);

    // A row written after the upgrade, as the single-organization server writes it, is in `default` too.
    await pool.query(`INSERT INTO team (id, name, slug) VALUES ('t2', 'Support', 'support')`);
    expect((await pool.query(`SELECT organization_id FROM team WHERE id = 't2'`)).rows).toEqual([{ organization_id: "default" }]);

    // SET NULL clears the reference only: the event type keeps its organization.
    await pool.query(`DELETE FROM schedule WHERE id = 's1'`);
    expect((await pool.query(`SELECT schedule_id, organization_id FROM event_type WHERE id = 'et1'`)).rows).toEqual([
      { schedule_id: null, organization_id: "default" },
    ]);
    // CASCADE still cascades: the host goes with their bookings; the payment stays, unlinked.
    await pool.query(`DELETE FROM "user" WHERE id = 'u1'`);
    expect((await pool.query(`SELECT count(*)::int AS n FROM booking`)).rows[0].n).toBe(0);
    expect((await pool.query(`SELECT count(*)::int AS n FROM membership`)).rows[0].n).toBe(0);
    expect((await pool.query(`SELECT booking_id, organization_id FROM payment`)).rows).toEqual([
      { booking_id: null, organization_id: "default" },
    ]);
  });
});
