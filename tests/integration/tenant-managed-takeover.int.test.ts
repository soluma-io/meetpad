import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { eventType, membership, organization, team, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { setManaged } from "@/features/teams/server/event-types";
import { resetDatabase, testDatabase } from "./helpers";
import { code, NOW } from "./team-fixtures";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * Taking a member's address over for a managed event type (TEAM-008) between two organizations in one database
 * (ADR-0023), on the app role under row-level security: B's administrator, who may run every team of B, can
 * neither save A's template nor assign A's member to B's template, with every id known, and A's member keeps
 * their event type at its address.
 */
const A = "org-a";
const B = "org-b";

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };
let db: Database;

vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
/** The take-over mail, queued in the save's transaction: who it goes to. */
const mailed = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/env", async (orig) => ({ ...(await orig<typeof import("@/lib/env")>()), getEnv: () => ({ APP_URL: "https://cal.test", meetingServer: null }) }));
vi.mock("@/lib/crypto/encryption", async (orig) => ({ ...(await orig<typeof import("@/lib/crypto/encryption")>()), cipherFromEnv: () => ({ encrypt: (s: string) => s, decrypt: (s: string) => s }) }));
vi.mock("@/lib/jobs/enqueue", () => ({ enqueue: async (_key: string, payload: { to: string }) => void mailed.push(payload.to) }));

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
    await owner.db.insert(user).values({ id: `${org}_cy`, organizationId: org, name: "Cy", email: "cy@example.com", username: "cy", emailVerified: true });
    await owner.db.insert(team).values({ id: `${org}_team`, organizationId: org, name: "Sales", slug: "sales" });
    await owner.db.insert(membership).values({ organizationId: org, teamId: `${org}_team`, userId: `${org}_cy` });
    await owner.db.insert(eventType).values({ id: `${org}_tpl`, organizationId: org, ownerUserId: `${org}_admin`, teamId: `${org}_team`, schedulingType: "managed", title: "Intro", slug: "intro", durationMinutes: 30 });
    await owner.db.insert(eventType).values({ id: `${org}_mine`, organizationId: org, ownerUserId: `${org}_cy`, title: "Mine", slug: "intro", durationMinutes: 30 });
  }
});

const asB = <T>(fn: () => Promise<T>) => runAsTenant(B, fn);
const bAdmin = { id: `${B}_admin`, role: "admin" as const };
const mine = async (org: string) => (await owner.db.select({ slug: eventType.slug, hidden: eventType.hidden }).from(eventType).where(eq(eventType.id, `${org}_mine`)))[0];
const copies = (templateId: string) => owner.db.select({ id: eventType.id }).from(eventType).where(eq(eventType.parentId, templateId));

describe("another organization's member's address", () => {
  it("is not taken over through A's template: B's administrator doesn't find it", async () => {
    const input = { lockedFields: [], assignees: [`${A}_cy`], takeOverFor: [`${A}_cy`], now: NOW };
    expect(await asB(() => code(setManaged(db, bAdmin, `${A}_team`, `${A}_tpl`, input)))).toBe("NOT_FOUND");
    expect(await mine(A)).toEqual({ slug: "intro", hidden: false });
    expect(await copies(`${A}_tpl`)).toEqual([]);
  });

  it("is not taken over through B's own template: A's member is not one of B's team", async () => {
    const input = { lockedFields: [], assignees: [`${A}_cy`], takeOverFor: [`${A}_cy`], now: NOW };
    expect(await asB(() => code(setManaged(db, bAdmin, `${B}_team`, `${B}_tpl`, input)))).toBe("NOT_A_HOST");
    expect(await mine(A)).toEqual({ slug: "intro", hidden: false });
    // B's own member, with B's own administrator: taken over as agreed.
    const own = { lockedFields: [], assignees: [`${B}_cy`], takeOverFor: [`${B}_cy`], now: NOW };
    const result = await asB(() => setManaged(db, bAdmin, `${B}_team`, `${B}_tpl`, own));
    expect(result.takenOver.map((t) => t.userId)).toEqual([`${B}_cy`]);
    expect(mailed).toEqual(["cy@example.com"]);
    expect(await mine(B)).toEqual({ slug: "intro-personal", hidden: true });
    expect(await mine(A)).toEqual({ slug: "intro", hidden: false });
  });
});
