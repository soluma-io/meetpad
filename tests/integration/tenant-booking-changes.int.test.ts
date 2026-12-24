import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "@/db/client";
import { booking, bookingHost, eventType, membership, organization, team, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import type { BookingActionJobs } from "@/features/api/server/booking-actions";
import { bulkCancel } from "@/features/bookings/server/bulk";
import { addGuests, changeLocation } from "@/features/bookings/server/edit";
import { resetDatabase, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";
import { code } from "./team-fixtures";

/**
 * Changing a booking between two organizations in one database (ADR-0023), on the app role under row-level
 * security: B's administrator who knows the id of A's team booking gets what a booking that doesn't exist gets,
 * for a new location, more guests and cancelling it from the list's selection. A's own administrator may.
 */
const A = "org-a";
const B = "org-b";
const START = new Date("2026-10-05T10:00:00Z");
const NOW = Date.parse("2026-10-01T08:00:00Z");
const jobs: BookingActionJobs = { bookingProcess: async () => {}, emailSend: async () => {}, noShowChanged: async () => {} };
const hook = async () => {};

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };
let db: Database;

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
    await owner.db.insert(user).values({ id: `${org}_host`, organizationId: org, name: "Sam", email: "sam@example.com", username: "sam", emailVerified: true });
    await owner.db.insert(team).values({ id: `${org}_team`, organizationId: org, name: "Sales", slug: "sales" });
    await owner.db.insert(membership).values({ organizationId: org, teamId: `${org}_team`, userId: `${org}_host` });
    await owner.db.insert(eventType).values({ id: `${org}_et`, organizationId: org, ownerUserId: `${org}_admin`, teamId: `${org}_team`, schedulingType: "round_robin", title: "Intro", slug: "intro", durationMinutes: 30 });
    await owner.db.insert(booking).values({
      id: `${org}_bk`,
      organizationId: org,
      uid: `${org}_uid`,
      manageTokenHash: "x",
      icalUid: `${org}@test`,
      eventTypeId: `${org}_et`,
      organizerId: `${org}_host`,
      status: "accepted",
      title: "Intro",
      startAt: START,
      endAt: new Date(START.getTime() + 30 * 60_000),
      timeZone: "UTC",
    });
    await owner.db.insert(bookingHost).values({ organizationId: org, bookingId: `${org}_bk`, userId: `${org}_host`, blockedStart: START, blockedEnd: new Date(START.getTime() + 30 * 60_000) });
  }
});

/** What `org`'s administrator gets for each change to A's booking. */
async function answers(org: string) {
  const actor = { id: `${org}_admin`, role: "admin" as const };
  const bookingId = `${A}_bk`;
  return runAsTenant(org, async () => ({
    location: await code(changeLocation(db, { actorId: actor, bookingId, location: { kind: "in_person", value: "2 Side St" }, now: NOW, jitsiBaseUrl: "https://meet.jit.si", onCommit: hook })),
    guests: await code(addGuests(db, { actorId: actor, bookingId, emails: ["g@example.com"], now: NOW, onCommit: hook })),
    cancel: await bulkCancel(db, jobs, { actorId: actor, bookingIds: [bookingId], now: NOW }).then(([r]) => (r.ok ? "OK" : r.code)),
  }));
}

describe("another organization's booking", () => {
  it("is no booking to B's administrator, and A's own may change it", async () => {
    expect(await answers(B)).toEqual({ location: "NOT_FOUND", guests: "NOT_FOUND", cancel: "NOT_FOUND" });
    expect(await answers(A)).toEqual({ location: "OK", guests: "OK", cancel: "OK" });
  });
});
