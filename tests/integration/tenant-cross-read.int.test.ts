import { sql } from "drizzle-orm";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { resetDatabase, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, pgError, removeOtherOrganizations, RLS_REFUSED } from "./tenant-helpers";
import { type ColumnInfo, countByOrganization, insertRow, seedEveryTenantTable, tenantTables } from "./tenant-seed";

/**
 * Many organizations in one database (ADR-0023), checked for every tenant table the catalog lists,
 * so a table nobody remembered is covered too. Each table gets a row of organization A and one of
 * organization B, written by the owner with foreign keys and triggers off (only the isolation is
 * under test here, not the data's shape). Then, as a role under row-level security, organization A
 * must not read, change, delete or create B's rows, and B must see its own (the control).
 */

const ORG_A = "xr_org_a";
const ORG_B = "xr_org_b";

/**
 * Every UPDATE or DELETE is refused by a statement trigger (ADR-0017), whatever the organization and
 * even when row-level security hides every row: for these tables only reading and creating test
 * the isolation.
 */
const APPEND_ONLY = new Set(["audit_event"]);
const TRIGGER_REFUSED = "P0001";

let owner: ReturnType<typeof testDatabase>;
/** The owner's own connections, for plain SQL (row-level security does not apply to it). */
let ownerPool: Pool;
let app: ReturnType<typeof createTenantDatabase>;
let tables: Map<string, ColumnInfo[]>;

beforeAll(async () => {
  owner = testDatabase();
  ownerPool = new Pool({ connectionString: owner.url, max: 2 });
  await createAppRole(owner.db);
  app = createTenantDatabase(appRoleUrl(owner.url), 2);

  tables = await tenantTables(owner.db);

  // Rows left by other files (payment_settings, organization_settings) would clash with B's row.
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  await owner.db.execute(sql`INSERT INTO "organization" (id, name, slug) VALUES (${ORG_A}, 'A', ${ORG_A}), (${ORG_B}, 'B', ${ORG_B})`);
  await seedEveryTenantTable(ownerPool, tables, [ORG_A, ORG_B]);
});

afterAll(async () => {
  await removeOtherOrganizations(owner.db);
  await app.close();
  await ownerPool.end();
  await owner.close();
});

describe("every tenant table, generated from the catalog (ADR-0023)", () => {
  it("finds the tenant tables", () => {
    expect(tables.size).toBeGreaterThan(50);
  });

  it("shows each organization only its own rows", async () => {
    const leaks: string[] = [];
    for (const table of tables.keys()) {
      const a = await runAsTenant(ORG_A, () => countByOrganization(app.pool, table));
      const b = await runAsTenant(ORG_B, () => countByOrganization(app.pool, table));
      const none = await countByOrganization(app.pool, table);
      const expectA = { [ORG_A]: 1 };
      if (JSON.stringify(a) !== JSON.stringify(expectA)) leaks.push(`${table}: A sees ${JSON.stringify(a)}`);
      if (JSON.stringify(b) !== JSON.stringify({ [ORG_B]: 1 })) leaks.push(`${table}: B sees ${JSON.stringify(b)}`);
      if (JSON.stringify(none) !== "{}") leaks.push(`${table}: no organization sees ${JSON.stringify(none)}`);
    }
    expect(leaks).toEqual([]);
  });

  it("lets no organization change or delete another's rows", async () => {
    const wrong: string[] = [];
    for (const table of tables.keys()) {
      const touch = async (statement: string, as = ORG_A, other = ORG_B) => {
        try {
          const result = await runAsTenant(as, () => app.pool.query(statement, [other]));
          return { rows: result.rowCount ?? 0, code: undefined as string | undefined };
        } catch (err) {
          return { rows: 0, code: (err as { code?: string }).code };
        }
      };
      const update = await touch(`UPDATE "${table}" SET organization_id = organization_id WHERE organization_id = $1`);
      const remove = await touch(`DELETE FROM "${table}" WHERE organization_id = $1`);
      const expected = APPEND_ONLY.has(table) ? { rows: 0, code: TRIGGER_REFUSED } : { rows: 0, code: undefined };
      if (JSON.stringify(update) !== JSON.stringify(expected)) wrong.push(`${table}: update ${JSON.stringify(update)}`);
      if (JSON.stringify(remove) !== JSON.stringify(expected)) wrong.push(`${table}: delete ${JSON.stringify(remove)}`);
      // Nor move its own row into the other organization.
      const move = await touch(`UPDATE "${table}" SET organization_id = $1`);
      const refused = APPEND_ONLY.has(table) ? TRIGGER_REFUSED : RLS_REFUSED;
      if (move.code !== refused) wrong.push(`${table}: move ${JSON.stringify(move)}`);
    }
    expect(wrong).toEqual([]);
    // The owner still finds every row of B where it was.
    for (const table of tables.keys()) {
      expect({ table, counts: await countByOrganization(ownerPool, table) }).toMatchObject({
        table,
        counts: { [ORG_B]: 1 },
      });
    }
  });

  it("refuses a row written into another organization, or with no organization set", async () => {
    const wrong: string[] = [];
    for (const table of tables.keys()) {
      const intoB = insertRow(tables, table, 1, ORG_B);
      const asA = await pgError(runAsTenant(ORG_A, () => app.pool.query(intoB.text, intoB.values))).catch(() => ({ code: "accepted" }));
      if (asA.code !== RLS_REFUSED) wrong.push(`${table}: A writing for B gave ${asA.code}`);
      // The column default falls back to `default` for the owner; a role under row-level security gets no row.
      const unset = insertRow(tables, table, 0, null);
      const asNobody = await pgError(app.pool.query(unset.text, unset.values)).catch(() => ({ code: "accepted" }));
      if (asNobody.code !== RLS_REFUSED) wrong.push(`${table}: writing with no organization gave ${asNobody.code}`);
    }
    expect(wrong).toEqual([]);
  });
});
