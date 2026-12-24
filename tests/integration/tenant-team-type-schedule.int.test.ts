import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { eventType, organization, schedule, team, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { eventTypeToForm } from "@/features/event-types/form-input";
import { eventTypeFormSchema } from "@/features/event-types/schemas";
import { listTeamScheduleHours } from "@/features/schedules/server/team-schedules";
import { getTeamEventType, updateTeamEventType } from "@/features/teams/server/event-types";
import { resetDatabase, testDatabase } from "./helpers";
import { code } from "./team-fixtures";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * A team event type's schedule between two organizations in one database (ADR-0023), on the app role under
 * row-level security: B's administrator, who may give B's team type any of B's team schedules, can't give it
 * A's, with its id known; A's own administrator can.
 *
 * The last case is one only row-level security refuses: an administrator may run every team, so nothing in the
 * code tells B's administrator from A's once they name A's team, type and schedule by their ids. On a connection
 * that bypasses it (the owner's), that case fails.
 */
const A = "org-a";
const B = "org-b";

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };
let db: Database;

vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));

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
    await owner.db.insert(user).values({ id: `${org}_admin`, organizationId: org, name: "Maya", email: "maya@example.com", username: "maya", emailVerified: true, role: "admin" });
    await owner.db.insert(team).values({ id: `${org}_team`, organizationId: org, name: "Sales", slug: "sales" });
    await owner.db.insert(schedule).values({ id: `${org}_hours`, organizationId: org, teamId: `${org}_team`, name: "Support hours", timeZone: "UTC", isDefault: false });
    await owner.db.insert(eventType).values({ id: `${org}_et`, organizationId: org, ownerUserId: `${org}_admin`, teamId: `${org}_team`, schedulingType: "round_robin", title: "Intro", slug: "intro", durationMinutes: 30 });
  }
});

/** `org`'s administrator gives `org`'s team type the schedule `scheduleId`. */
const give = (org: string, scheduleId: string) =>
  runAsTenant(org, async () => {
    const actor = { id: `${org}_admin`, role: "admin" as const };
    const current = await getTeamEventType(db, actor, `${org}_team`, `${org}_et`);
    return code(updateTeamEventType(db, actor, `${org}_team`, `${org}_et`, eventTypeFormSchema.parse({ ...eventTypeToForm(current), scheduleId })));
  });

describe("another organization's team schedule", () => {
  it("can't be given to B's team type by B's administrator; A's own administrator gives it to A's", async () => {
    expect(await give(B, `${A}_hours`)).toBe("NOT_TEAM_SCHEDULE");
    expect(await give(B, `${B}_hours`)).toBe("OK");
    expect(await give(A, `${A}_hours`)).toBe("OK");
    const stored = async (id: string) => (await owner.db.select({ scheduleId: eventType.scheduleId }).from(eventType).where(eq(eventType.id, id)))[0];
    expect(await stored(`${B}_et`)).toEqual({ scheduleId: `${B}_hours` });
    expect(await stored(`${A}_et`)).toEqual({ scheduleId: `${A}_hours` });
  });
});

describe("A's team, type and schedule named by B's administrator", () => {
  it("are not found: B's administrator neither lists A's team schedules nor gives A's type one, and nothing of A's changes", async () => {
    const actor = { id: `${B}_admin`, role: "admin" as const };
    const asB = <T>(fn: () => Promise<T>) => runAsTenant(B, fn);
    expect(await asB(() => code(listTeamScheduleHours(db, actor, `${A}_team`)))).toBe("NOT_FOUND");
    expect(await asB(() => code(getTeamEventType(db, actor, `${A}_team`, `${A}_et`)))).toBe("NOT_FOUND");
    const form = eventTypeFormSchema.parse({ ...eventTypeToForm(await runAsTenant(A, () => getTeamEventType(db, { id: `${A}_admin`, role: "admin" }, `${A}_team`, `${A}_et`))), title: "Taken", scheduleId: `${A}_hours` });
    expect(await asB(() => code(updateTeamEventType(db, actor, `${A}_team`, `${A}_et`, form)))).toBe("NOT_FOUND");
    const [row] = await owner.db.select({ title: eventType.title, scheduleId: eventType.scheduleId }).from(eventType).where(eq(eventType.id, `${A}_et`));
    expect(row).toEqual({ title: "Intro", scheduleId: null });
    // A's own administrator sees them.
    expect((await runAsTenant(A, () => listTeamScheduleHours(db, { id: `${A}_admin`, role: "admin" }, `${A}_team`))).map((s) => s.id)).toEqual([`${A}_hours`]);
  });
});
