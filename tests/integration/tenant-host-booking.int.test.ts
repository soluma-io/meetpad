import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { eventType, eventTypeHost, membership, organization, team, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { bookableEventTypes } from "@/features/bookings/server/bookable";
import { hostCreateBooking, hostSlots } from "@/features/bookings/server/host-booking";
import { ensureDefaultSchedule } from "@/features/schedules/server/service";
import { resetDatabase, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * Bookings' "+ Booking" between two organizations in one database (ADR-0023), on the app role under row-level
 * security: B's administrator, who may book any team's type of B, gets none of A's in the list, no times and
 * no booking for the id of A's team type. A's own administrator gets all three.
 */
const A = "org-a";
const B = "org-b";
const NOW = Date.parse("2026-10-01T08:00:00Z");
const MON = Date.parse("2026-10-05T10:00:00Z");
const deps = { cipher: { encrypt: (s: string) => s, decrypt: (s: string) => s } as never, enqueue: (async () => "job") as never, now: NOW };

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };
let db: Database;

vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ APP_URL: "https://cal.test", JITSI_BASE_URL: "https://meet.jit.si", meetingServer: null }) }));
vi.mock("@/lib/crypto/encryption", async (orig) => ({ ...(await orig<typeof import("@/lib/crypto/encryption")>()), cipherFromEnv: () => ({ encrypt: (s: string) => s, decrypt: (s: string) => s }) }));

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
    await owner.db.insert(user).values({ id: `${org}_host`, organizationId: org, name: "Sam", email: "sam@example.com", username: "sam", emailVerified: true, timeZone: "UTC" });
    await runAsTenant(org, () => ensureDefaultSchedule(db, `${org}_host`, "UTC"));
    await owner.db.insert(team).values({ id: `${org}_team`, organizationId: org, name: "Sales", slug: "sales" });
    await owner.db.insert(membership).values({ organizationId: org, teamId: `${org}_team`, userId: `${org}_host` });
    await owner.db.insert(eventType).values({ id: `${org}_et`, organizationId: org, ownerUserId: `${org}_admin`, teamId: `${org}_team`, schedulingType: "round_robin", title: "Intro", slug: "intro", durationMinutes: 30, minNoticeMinutes: 0 });
    await owner.db.insert(eventTypeHost).values({ organizationId: org, eventTypeId: `${org}_et`, userId: `${org}_host` });
  }
});

/** What `org`'s administrator gets for A's team type. */
async function answers(org: string) {
  const actor = { id: `${org}_admin`, role: "admin" as const };
  const id = `${A}_et`;
  return runAsTenant(org, async () => {
    const listed = (await bookableEventTypes(db, actor)).map((t) => t.id);
    const slots = await hostSlots(db, actor, { eventTypeId: id, durationMin: 30, start: MON - 3_600_000, end: MON + 3_600_000 }, NOW);
    const made = await hostCreateBooking(db, actor, { eventTypeId: id, start: MON, durationMin: 30, attendee: { name: "Lee", email: "lee@example.com", timeZone: "UTC", locale: "en" }, guests: [], responses: {}, anyTime: false }, deps);
    return { listed: listed.includes(id), slots: slots.ok ? slots.slots.length > 0 : slots.message, booked: made.ok || made.message };
  });
}

describe("another organization's event type", () => {
  it("is not listed, has no times and can't be booked by B's administrator; A's own may", async () => {
    const none = "No such event type of yours.";
    expect(await answers(B)).toEqual({ listed: false, slots: none, booked: none });
    expect(await answers(A)).toEqual({ listed: true, slots: true, booked: true });
  });
});
