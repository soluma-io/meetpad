import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabase } from "./helpers";

/**
 * Many organizations in one database (ADR-0023): every table in `public` is either on the short
 * server-wide list below or a full tenant table. A new table, or a new reference between tables,
 * that skips isolation fails here, read from the live catalog rather than from the Drizzle schema.
 */

/** Tables shared by every organization, with the reason. Stale entries fail too. */
const SERVER_WIDE: Record<string, string> = {
  organization: "the organizations themselves (own policy: a role sees only its organization's row)",
  worker_heartbeat: "liveness of the server's worker processes",
  captcha_solution: "spent proof-of-work solutions, keyed by their signature",
  sms_opt_out: "a STOP to the server's sender number covers every message sent from that number",
  organization_domain: "which host serves which organization, read before an organization is known",
  signup: "someone signing an organization up before there is one (no policy: only the owner reads it)",
  ip_rate_limit: "one client address's hits on public endpoints across every organization (hashed address)",
};

const CURRENT = "current_setting('app.organization_id'::text, true)";
const COLUMN_DEFAULT = `COALESCE(NULLIF(${CURRENT}, ''::text), 'default'::text)`;
const TENANT_CHECK = `(organization_id = ${CURRENT})`;

type TableRow = { name: string; rls: boolean };
type ColumnRow = { table: string; type: string; notnull: boolean; default: string | null };
type PolicyRow = { table: string; name: string; permissive: string; roles: string[]; cmd: string; qual: string | null; check: string | null };
type KeyRow = {
  table: string;
  name: string;
  parent: string;
  columns: string[];
  parent_columns: string[];
  on_delete: string;
  set_null_columns: string[] | null;
};

let owner: ReturnType<typeof testDatabase>;
let tables: TableRow[];
let tenant: string[];
const columns = new Map<string, ColumnRow>();
let policies: PolicyRow[];
let keys: KeyRow[];

beforeAll(async () => {
  owner = testDatabase();
  tables = (
    await owner.db.execute<TableRow>(sql`
      SELECT c.relname AS name, c.relrowsecurity AS rls
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY 1`)
  ).rows;
  tenant = tables.map((t) => t.name).filter((name) => !(name in SERVER_WIDE));
  for (const row of (
    await owner.db.execute<ColumnRow>(sql`
      SELECT c.relname AS table, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull,
             pg_get_expr(d.adbin, d.adrelid) AS default
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE n.nspname = 'public' AND a.attname = 'organization_id' AND NOT a.attisdropped`)
  ).rows) {
    columns.set(row.table, row);
  }
  policies = (
    await owner.db.execute<PolicyRow>(sql`
      SELECT tablename AS table, policyname AS name, permissive, roles::text[] AS roles, cmd, qual, with_check AS check
      FROM pg_policies WHERE schemaname = 'public'`)
  ).rows;
  keys = (
    await owner.db.execute<KeyRow>(sql`
      SELECT con.conrelid::regclass::text AS table, con.conname AS name, con.confrelid::regclass::text AS parent,
             (SELECT array_agg(a.attname::text ORDER BY k.i) FROM unnest(con.conkey) WITH ORDINALITY k(n, i)
                JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n) AS columns,
             (SELECT array_agg(a.attname::text ORDER BY k.i) FROM unnest(con.confkey) WITH ORDINALITY k(n, i)
                JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.n) AS parent_columns,
             con.confdeltype AS on_delete,
             (SELECT array_agg(a.attname::text) FROM unnest(con.confdelsetcols) k(n)
                JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n) AS set_null_columns
      FROM pg_constraint con JOIN pg_namespace n ON n.oid = con.connamespace
      WHERE n.nspname = 'public' AND con.contype = 'f'`)
  ).rows.map((k) => ({ ...k, table: unquote(k.table), parent: unquote(k.parent) }));
});

afterAll(async () => {
  await owner.close();
});

function unquote(name: string): string {
  return name.replace(/^"(.*)"$/, "$1");
}

/** Lists what is wrong, so one failure names every table at once. */
function problems(check: (table: string) => string | null): string[] {
  return tenant.map((t) => check(t)).filter((p): p is string => p !== null);
}

describe("tenant catalog (ADR-0023)", () => {
  it("has no stale server-wide entry, and the tenant tables are the rest", () => {
    const names = new Set(tables.map((t) => t.name));
    expect(Object.keys(SERVER_WIDE).filter((name) => !names.has(name))).toEqual([]);
    expect(tenant.length).toBeGreaterThan(50);
  });

  it("gives every tenant table organization_id, not null, defaulting to the current organization", () => {
    expect(
      problems((t) => {
        const col = columns.get(t);
        if (!col) return `${t}: no organization_id`;
        if (col.type !== "text" || !col.notnull || col.default !== COLUMN_DEFAULT) {
          return `${t}: organization_id is ${col.type}${col.notnull ? " not null" : ""} default ${col.default}`;
        }
        return null;
      }),
    ).toEqual([]);
  });

  it("references the organization from every tenant table, cascading", () => {
    expect(
      problems((t) =>
        keys.some(
          (k) =>
            k.table === t &&
            k.parent === "organization" &&
            k.columns.join() === "organization_id" &&
            k.parent_columns.join() === "id" &&
            k.on_delete === "c",
        )
          ? null
          : `${t}: no organization_id -> organization(id) ON DELETE CASCADE`,
      ),
    ).toEqual([]);
  });

  it("turns on row-level security with exactly the tenant_isolation policy on every tenant table", () => {
    const rls = new Map(tables.map((t) => [t.name, t.rls]));
    expect(
      problems((t) => {
        if (!rls.get(t)) return `${t}: row-level security is off`;
        const own = policies.filter((p) => p.table === t);
        if (own.length !== 1) return `${t}: ${own.length} policies (${own.map((p) => p.name).join(", ")})`;
        const [p] = own;
        const ok =
          p.name === "tenant_isolation" &&
          p.permissive === "PERMISSIVE" &&
          p.roles.join() === "public" &&
          p.cmd === "ALL" &&
          p.qual === TENANT_CHECK &&
          p.check === TENANT_CHECK;
        return ok ? null : `${t}: policy ${JSON.stringify(p)}`;
      }),
    ).toEqual([]);
  });

  it("keeps every reference between tenant tables inside one organization (composite keys)", () => {
    const isTenant = new Set(tenant);
    const between = keys.filter((k) => isTenant.has(k.table) && isTenant.has(k.parent));
    expect(between.length).toBeGreaterThan(80);
    const wrong = between
      .map((k) => {
        const at = k.columns.indexOf("organization_id");
        if (at < 0 || k.parent_columns[at] !== "organization_id") return `${k.table}.${k.name}: not on organization_id`;
        // SET NULL must clear only the referencing column, never the organization.
        if (k.on_delete === "n" && (!k.set_null_columns || k.set_null_columns.includes("organization_id"))) {
          return `${k.table}.${k.name}: ON DELETE SET NULL would clear organization_id`;
        }
        if (k.on_delete === "d") return `${k.table}.${k.name}: ON DELETE SET DEFAULT`;
        return null;
      })
      .filter((p) => p !== null);
    expect(wrong).toEqual([]);
  });

  it("lets no server-wide table point at a tenant table", () => {
    const isTenant = new Set(tenant);
    expect(keys.filter((k) => k.table in SERVER_WIDE && isTenant.has(k.parent)).map((k) => k.name)).toEqual([]);
  });

  it("shows a role under row-level security only its own organization row", () => {
    const own = policies.filter((p) => p.table === "organization");
    expect(own).toEqual([
      {
        table: "organization",
        name: "organization_isolation",
        permissive: "PERMISSIVE",
        roles: ["public"],
        cmd: "ALL",
        qual: `(id = ${CURRENT})`,
        check: `(id = ${CURRENT})`,
      },
    ]);
    expect(tables.find((t) => t.name === "organization")?.rls).toBe(true);
  });

  it("puts every existing row of a single-organization server in the default organization", async () => {
    const { rows } = await owner.db.execute<{ id: string; slug: string }>(
      sql`SELECT id, slug FROM "organization" WHERE id = 'default'`,
    );
    expect(rows).toEqual([{ id: "default", slug: "default" }]);
  });
});
