import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/db/client";

/**
 * A row of each organization in every tenant table the catalog lists, so a test about "every table"
 * covers one nobody remembered. The rows have the right columns, not the right meaning: they point
 * at no parents.
 */

/** Values a table's check constraints need, where the generic value fails them (`n`: row 0 or 1). */
const later = "2030-01-07T11:00:00Z";
const OVERRIDES: Record<string, Record<string, (n: number) => unknown>> = {
  attribute: { slug: (n) => `region_${n}` },
  booking: { end_at: () => later },
  booking_host: { blocked_end: () => later },
  member_attribute: { value: () => "north" },
  out_of_office: { end_at: () => later },
  schedule: { user_id: () => randomUUID() },
  schedule_rule: { end_time: () => "17:00" },
  workflow: { event_type_id: () => randomUUID(), address: () => "ops@example.com" },
};

export type ColumnInfo = {
  table: string;
  name: string;
  type: string;
  category: string;
  notnull: boolean;
  hasdefault: boolean;
  generated: boolean;
  labels: string[] | null;
};

/** Every tenant table (it has the isolation policy) with its columns. */
export async function tenantTables(db: Database): Promise<Map<string, ColumnInfo[]>> {
  const tables = new Map<string, ColumnInfo[]>();
  const { rows } = await db.execute<ColumnInfo>(sql`
    SELECT c.relname AS table, a.attname AS name,
           CASE WHEN t.typtype = 'e' THEN t.typname ELSE format_type(a.atttypid, NULL) END AS type,
           t.typcategory AS category, a.attnotnull AS notnull, a.atthasdef AS hasdefault,
           (a.attgenerated <> '' OR a.attidentity <> '') AS generated,
           (SELECT array_agg(e.enumlabel::text ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = t.oid) AS labels
    FROM pg_class c
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    JOIN pg_type t ON t.oid = a.atttypid
    WHERE ns.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation')
    ORDER BY c.relname, a.attnum`);
  for (const row of rows) tables.set(row.table, [...(tables.get(row.table) ?? []), row]);
  return tables;
}

/** A value for `column` in row `n` (0 or 1) of a test, as text PostgreSQL casts to the column type. */
function valueFor(column: ColumnInfo, n: number): unknown {
  const override = OVERRIDES[column.table]?.[column.name];
  if (override) return override(n);
  if (column.labels) return column.labels[n % column.labels.length];
  if (column.category === "A") return "{}";
  switch (column.type) {
    case "text":
    case "character varying":
      return `${column.name}-${randomUUID()}`;
    case "smallint":
    case "integer":
    case "bigint":
    case "numeric":
    case "real":
    case "double precision":
      return n + 1;
    case "boolean":
      return false;
    case "timestamp with time zone":
    case "timestamp without time zone":
      return "2030-01-07T10:00:00Z";
    case "date":
      return "2030-01-07";
    case "time without time zone":
      return "09:00";
    case "jsonb":
    case "json":
      return "{}";
    case "uuid":
      return randomUUID();
    case "inet":
      return "192.0.2.1";
    case "bytea":
      return "\\x00";
    default:
      throw new Error(`${column.table}.${column.name}: no test value for type ${column.type}; add one to OVERRIDES`);
  }
}

/** An INSERT of a row with every required column filled; `organization` null leaves the column default. */
export function insertRow(tables: Map<string, ColumnInfo[]>, table: string, n: number, organization: string | null): { text: string; values: unknown[] } {
  const cols = tables
    .get(table)!
    .filter((c) => c.name !== "organization_id" && !c.generated && ((c.notnull && !c.hasdefault) || OVERRIDES[table]?.[c.name] !== undefined));
  const names = cols.map((c) => `"${c.name}"`);
  const values = cols.map((c) => valueFor(c, n));
  const casts = cols.map((c, i) => `$${i + 1}::${c.labels ? `"${c.type}"` : c.type}`);
  if (organization !== null) {
    names.push(`"organization_id"`);
    values.push(organization);
    casts.push(`$${values.length}`);
  }
  if (names.length === 0) return { text: `INSERT INTO "${table}" DEFAULT VALUES`, values };
  return { text: `INSERT INTO "${table}" (${names.join(", ")}) VALUES (${casts.join(", ")})`, values };
}

export async function countByOrganization(pool: Pool, table: string): Promise<Record<string, number>> {
  const { rows } = await pool.query<{ org: string; n: number }>(
    `SELECT organization_id AS org, count(*)::int AS n FROM "${table}" GROUP BY 1 ORDER BY 1`,
  );
  return Object.fromEntries(rows.map((r) => [r.org, r.n]));
}

/** Fills every tenant table with one row per organization, as the owner, with foreign keys and triggers off. */
export async function seedEveryTenantTable(pool: Pool, tables: Map<string, ColumnInfo[]>, organizations: string[]): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Foreign keys and triggers off: each table is filled on its own, with no parents.
    await client.query("SET LOCAL session_replication_role = replica");
    for (const table of tables.keys()) {
      for (const [n, org] of organizations.entries()) {
        const insert = insertRow(tables, table, n, org);
        await client.query(insert.text, insert.values).catch((err: Error) => {
          throw new Error(`seeding ${table} for ${org}: ${err.message} (${insert.text})`);
        });
      }
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
