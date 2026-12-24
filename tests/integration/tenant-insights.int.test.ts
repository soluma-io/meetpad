import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { membership, organization, team, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { resetDatabase, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * Reports between two organizations in one database (ADR-0023), through the download the report sheet uses,
 * on the app role under row-level security: B's administrator who knows A's team id gets what a team that
 * doesn't exist gets, never A's figures.
 */
let db: Database;
const session = vi.hoisted(() => ({ userId: "", role: "user" }));
vi.mock("@/lib/auth/session", () => ({ requireUser: async () => ({ id: session.userId, role: session.role }) }));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));

const A = "org-a";
const B = "org-b";

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };

beforeAll(async () => {
  owner = testDatabase();
  await createAppRole(owner.db);
  app = createTenantDatabase(appRoleUrl(owner.url), 2);
  db = app.db;
});
afterAll(async () => {
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  await app.close();
  await owner.close();
});
beforeEach(async () => {
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  for (const org of [A, B]) {
    await owner.db.insert(organization).values({ id: org, name: org.toUpperCase(), slug: org });
    await owner.db.insert(user).values({ id: `${org}_maya`, organizationId: org, name: "Maya", email: "maya@example.com", username: "maya", emailVerified: true, role: "admin" });
    await owner.db.insert(team).values({ id: `${org}_team`, organizationId: org, name: "Sales", slug: "sales" });
    await owner.db.insert(membership).values({ organizationId: org, teamId: `${org}_team`, userId: `${org}_maya`, isManager: true });
  }
});

async function download(org: string, qs: Record<string, string>) {
  session.userId = `${org}_maya`;
  session.role = "admin";
  const { GET } = await import("@/app/api/insights/[kind]/route");
  const url = `http://localhost/api/insights/members?${new URLSearchParams({ from: "2026-10-05", to: "2026-10-11", ...qs })}`;
  return runAsTenant(org, () => GET(new Request(url), { params: Promise.resolve({ kind: "members" }) } as never));
}

describe("a report of another organization's team", () => {
  it("answers B's administrator as for a team that does not exist, and A's own as before", async () => {
    expect((await download(B, { teamId: `${A}_team` })).status).toBe(404);
    expect((await download(B, { teamId: `${A}_team`, memberId: `${A}_maya` })).status).toBe(404);
    expect((await download(B, { teamId: "no-such-team" })).status).toBe(404);
    const own = await download(A, { teamId: `${A}_team` });
    expect(own.status).toBe(200);
    expect((await own.text()).split("\r\n")[1]).toBe(`${A}_maya,Maya,0,,0,0`);
  });
});
