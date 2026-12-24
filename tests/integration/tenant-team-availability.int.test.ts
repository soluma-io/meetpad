import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "@/db/client";
import { membership, organization, outOfOffice, team, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import type { TeamActor } from "@/features/teams/server/access";
import { teamAvailability } from "@/features/teams/server/availability";
import { resetDatabase, testDatabase } from "./helpers";
import { code } from "./team-fixtures";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * A team's availability grid between two organizations in one database (ADR-0023), on the app role under
 * row-level security: B's administrator or a manager of B's team who knows A's team id gets what a team
 * that does not exist gets, never A's people or their time off.
 */
let db: Database;

const A = "org-a";
const B = "org-b";
const MONDAY = { start: Date.parse("2026-10-05T00:00:00Z"), end: Date.parse("2026-10-06T00:00:00Z") };
/** In each organization: "ada" its administrator (in no team), "bob" the team's manager, "cy" a member. */
const who = (org: string, id: "ada" | "bob" | "cy"): TeamActor => ({ id: `${org}_${id}`, role: id === "ada" ? "admin" : "user" });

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
    for (const [id, name] of [["ada", "Ada"], ["bob", "Bob"], ["cy", "Cy"]] as const) {
      await owner.db
        .insert(user)
        .values({ id: `${org}_${id}`, organizationId: org, name, email: `${id}@example.com`, username: id, emailVerified: true, timeZone: "UTC", role: id === "ada" ? "admin" : "user" });
    }
    await owner.db.insert(team).values({ id: `${org}_team`, organizationId: org, name: "Sales", slug: "sales" });
    await owner.db.insert(membership).values([
      { organizationId: org, teamId: `${org}_team`, userId: `${org}_bob`, isManager: true },
      { organizationId: org, teamId: `${org}_team`, userId: `${org}_cy`, isManager: false },
    ]);
  }
  // A's member is away on Monday.
  await owner.db.insert(outOfOffice).values({ id: "a-away", organizationId: A, userId: `${A}_cy`, startAt: new Date(MONDAY.start), endAt: new Date(MONDAY.end), reason: "sick", notes: "Private" });
});

describe("a team's availability in another organization", () => {
  it("answers B's administrator and B's manager as for a team that does not exist, and A's own as before", async () => {
    expect(await runAsTenant(B, () => code(teamAvailability(db, who(B, "ada"), `${A}_team`, MONDAY)))).toBe("NOT_FOUND");
    expect(await runAsTenant(B, () => code(teamAvailability(db, who(B, "bob"), `${A}_team`, MONDAY)))).toBe("NOT_FOUND");
    expect(await runAsTenant(B, () => code(teamAvailability(db, who(B, "ada"), "no-such-team", MONDAY)))).toBe("NOT_FOUND");
    // B's own team opens for B, and A's entry is in nobody's row there.
    const theirs = await runAsTenant(B, () => teamAvailability(db, who(B, "ada"), `${B}_team`, MONDAY));
    expect(theirs.map((m) => [m.userId, m.timeOff])).toEqual(expect.arrayContaining([[`${B}_cy`, []], [`${B}_bob`, []]]));
    // A's administrator and manager see A's member away, with nothing about why.
    for (const viewer of [who(A, "ada"), who(A, "bob")]) {
      const ours = await runAsTenant(A, () => teamAvailability(db, viewer, `${A}_team`, MONDAY));
      const cy = ours.find((m) => m.userId === `${A}_cy`)!;
      expect(cy.timeOff).toEqual([MONDAY]);
      expect(JSON.stringify(cy)).not.toMatch(/sick|Private/);
    }
    // A's plain member may not open it.
    expect(await runAsTenant(A, () => code(teamAvailability(db, who(A, "cy"), `${A}_team`, MONDAY)))).toBe("FORBIDDEN");
  });
});
