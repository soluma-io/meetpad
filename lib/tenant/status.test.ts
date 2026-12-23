import { eq } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DbOrTx } from "@/db/client";
import { organization } from "@/db/schema";

const tenant = vi.hoisted(() => ({ current: "default" as string | undefined }));
vi.mock("@/db/tenant", () => ({ currentOrganization: async () => tenant.current }));

const { hostedOrganizationName } = await import("./status");

/**
 * A database that answers one organization row, and records each query's filter (undefined for none). Awaiting
 * `from()` itself runs the query too, so a query without `.where()` still answers and shows as unfiltered.
 */
function fakeDb(name: string) {
  const asked: (SQL | undefined)[] = [];
  const answer = (filter: SQL | undefined) => (asked.push(filter), Promise.resolve([{ name }]));
  const query = {
    where: (filter: SQL) => answer(filter),
    then: (resolve: (rows: { name: string }[]) => unknown, reject: (e: unknown) => unknown) => answer(undefined).then(resolve, reject),
  };
  const db = { select: () => ({ from: () => query }) };
  return { db: db as unknown as DbOrTx, asked };
}

const dialect = new PgDialect();
const sqlOf = (filter: SQL | undefined) => (filter ? dialect.sqlToQuery(filter) : undefined);

describe("hostedOrganizationName", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("names a hosted organization, one of the server's several", async () => {
    vi.stubEnv("MULTI_TENANT", "true");
    tenant.current = "org_robin";
    const { db, asked } = fakeDb("Robin Studio");
    expect(await hostedOrganizationName(db)).toBe("Robin Studio");
    // It reads the current organization's row, not whichever row comes first.
    expect(asked.map(sqlOf)).toEqual([sqlOf(eq(organization.id, "org_robin"))]);
  });

  it("is null where the organization is the server: a server with one, or a server's own", async () => {
    vi.stubEnv("MULTI_TENANT", "false");
    tenant.current = "default";
    const one = fakeDb("Default");
    expect(await hostedOrganizationName(one.db)).toBeNull();
    vi.stubEnv("MULTI_TENANT", "true");
    expect(await hostedOrganizationName(one.db)).toBeNull();
    expect(one.asked).toEqual([]);
  });
});
