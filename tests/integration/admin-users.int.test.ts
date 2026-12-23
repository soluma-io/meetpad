import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { session, user } from "@/db/schema";
import { countWithoutTwoFactor, getAdminUser, listUsers, prepareUserDeletion, setUserDisabled, setUserRole, signupsSince, userCounts } from "@/features/admin-users/server/service";
import { AccountDeletionStopped, deleteAccount, isOnlyActiveAdmin } from "@/features/account/server/service";
import { createBooking } from "@/features/bookings/server/service";
import { DEFAULT_EVENT_TYPE, eventTypeFormSchema } from "@/features/event-types/schemas";
import { createEventType, findPublicEventType, findPublicHost } from "@/features/event-types/server/service";
import { ensureDefaultSchedule } from "@/features/schedules/server/service";
import { createCipher } from "@/lib/crypto/encryption";
import { resetDatabase, testDatabase } from "./helpers";

const { db, close } = testDatabase();
afterAll(close);

const day = (n: number) => new Date(Date.UTC(2030, 0, n));

beforeEach(async () => {
  await resetDatabase(db);
  await db.insert(user).values([
    { id: "a1", name: "Ada Admin", email: "ada@example.com", role: "admin", createdAt: day(1) },
    { id: "a2", name: "Alan Admin", email: "alan@example.com", role: "admin", createdAt: day(2) },
    { id: "u1", name: "Grace", email: "grace@example.com", username: "grace", createdAt: day(3) },
    { id: "u2", name: "Linus", email: "linus_t@example.com", createdAt: day(4), disabledAt: day(5) },
  ]);
  await db.insert(session).values([
    { id: "s1", userId: "u1", token: "t1", expiresAt: day(30), updatedAt: day(6) },
    { id: "s2", userId: "u1", token: "t2", expiresAt: day(30), updatedAt: day(8) },
    { id: "s3", userId: "a2", token: "t3", expiresAt: day(30) },
  ]);
});

const roleOf = async (id: string) => (await db.select({ role: user.role }).from(user).where(eq(user.id, id)))[0]?.role;
const sessionsOf = async (id: string) => (await db.select().from(session).where(eq(session.userId, id))).length;

describe("listUsers (ADM-009)", () => {
  it("lists newest first with the latest session activity", async () => {
    const { rows, total } = await listUsers(db, {});
    expect(total).toBe(4);
    expect(rows.map((r) => r.id)).toEqual(["u2", "u1", "a2", "a1"]);
    expect(rows.find((r) => r.id === "u1")?.lastSeenAt).toEqual(day(8));
    expect(rows.find((r) => r.id === "a1")?.lastSeenAt).toBeNull();
  });

  it("searches name, email and username case-insensitively, treating wildcards literally", async () => {
    expect((await listUsers(db, { query: "GRACE" })).rows.map((r) => r.id)).toEqual(["u1"]);
    expect((await listUsers(db, { query: "admin" })).total).toBe(2);
    expect((await listUsers(db, { query: "s_t" })).rows.map((r) => r.id)).toEqual(["u2"]);
    expect((await listUsers(db, { query: "%" })).total).toBe(0);
  });

  it("filters by role and status", async () => {
    expect((await listUsers(db, { role: "admin" })).total).toBe(2);
    expect((await listUsers(db, { status: "disabled" })).rows.map((r) => r.id)).toEqual(["u2"]);
    expect((await listUsers(db, { status: "active", role: "user" })).rows.map((r) => r.id)).toEqual(["u1"]);
  });

  it("counts the active accounts without two-factor, for the Security tab", async () => {
    expect(await countWithoutTwoFactor(db)).toBe(3); // u2 is disabled
    await db.update(user).set({ twoFactorEnabled: true }).where(eq(user.id, "u1"));
    expect(await countWithoutTwoFactor(db)).toBe(2);
  });

  it("counts accounts, active admins and disabled accounts", async () => {
    expect(await userCounts(db)).toEqual({ total: 4, admins: 2, disabled: 1 });
  });
});

describe("getAdminUser and signupsSince (ADM-009)", () => {
  it("reads one account for its page, with its last activity and two-factor state", async () => {
    expect(await getAdminUser(db, "u1")).toMatchObject({
      id: "u1", name: "Grace", email: "grace@example.com", username: "grace", role: "user", lastSeenAt: day(8), twoFactorEnabled: false, image: null,
    });
    expect((await getAdminUser(db, "a1"))?.lastSeenAt).toBeNull();
    expect(await getAdminUser(db, "nobody")).toBeNull();
  });

  it("counts the accounts made since a time", async () => {
    expect(await signupsSince(db, day(3))).toBe(2);
    expect(await signupsSince(db, day(10))).toBe(0);
  });
});

describe("admin account actions (ADM-009)", () => {
  it("promotes and demotes, signing the account out", async () => {
    expect(await setUserRole(db, "a1", "u1", "admin")).toEqual({ allowed: true });
    expect(await roleOf("u1")).toBe("admin");
    expect(await sessionsOf("u1")).toBe(0);
    expect(await setUserRole(db, "a1", "u1", "user")).toEqual({ allowed: true });
    expect(await roleOf("u1")).toBe("user");
  });

  it("disables (ending sessions) and re-enables accounts", async () => {
    expect(await setUserDisabled(db, "a1", "u1", true, day(9))).toEqual({ allowed: true });
    expect((await db.select().from(user).where(eq(user.id, "u1")))[0].disabledAt).toEqual(day(9));
    expect(await sessionsOf("u1")).toBe(0);
    await setUserDisabled(db, "a1", "u1", false);
    expect((await db.select().from(user).where(eq(user.id, "u1")))[0].disabledAt).toBeNull();
  });

  it("refuses self-demotion and removing the last active admin", async () => {
    expect(await setUserRole(db, "a1", "a1", "user")).toEqual({ allowed: false, reason: "SELF" });
    expect(await setUserRole(db, "a1", "a2", "user")).toEqual({ allowed: true });
    expect(await setUserDisabled(db, "u1", "a1", true)).toEqual({ allowed: false, reason: "LAST_ADMIN" });
    expect(await roleOf("a1")).toBe("admin");
  });

  it("lets only one of two admins demoting each other at once succeed", async () => {
    const results = await Promise.all([setUserRole(db, "a1", "a2", "user"), setUserRole(db, "a2", "a1", "user")]);
    expect(results.filter((r) => r.allowed)).toHaveLength(1);
    expect(await userCounts(db)).toMatchObject({ admins: 1 });
  });

  it("prepares a deletion by removing admin rights and access first", async () => {
    expect(await prepareUserDeletion(db, "a1", "a2", day(9))).toEqual({ allowed: true });
    const [row] = await db.select().from(user).where(eq(user.id, "a2"));
    expect(row).toMatchObject({ role: "user", disabledAt: day(9) });
    expect(await sessionsOf("a2")).toBe(0);
  });

  it("reports unknown accounts", async () => {
    expect(await setUserDisabled(db, "a1", "nobody", true)).toEqual({ allowed: false, reason: "NOT_FOUND" });
  });
});

describe("an administrator deleting their own account (ADM-006, ADM-009)", () => {
  const options = {
    payments: { enqueue: async () => {}, closeCheckout: null },
    emails: { appUrl: "https://meet.example", cipher: createCipher({ current: Buffer.alloc(32, 3).toString("base64") }), enqueue: async () => {} },
  };
  const NOW = day(9).getTime();
  const remove = (id: string) => deleteAccount(db, id, NOW, options);
  const rowOf = async (id: string) => (await db.select({ role: user.role, disabledAt: user.disabledAt }).from(user).where(eq(user.id, id)))[0];

  it("refuses the only active administrator and leaves the account as it was", async () => {
    await setUserRole(db, "a1", "a2", "user");
    const refused = await remove("a1").catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(AccountDeletionStopped);
    expect((refused as AccountDeletionStopped).reason).toBe("last_admin");
    expect(await rowOf("a1")).toEqual({ role: "admin", disabledAt: null });
  });

  it("does not count a disabled administrator as someone who stays", async () => {
    await setUserDisabled(db, "a1", "a2", true, day(8));
    await expect(remove("a1")).rejects.toMatchObject({ reason: "last_admin" });
    expect(await rowOf("a1")).toEqual({ role: "admin", disabledAt: null });
  });

  it("lets an administrator go while another active one stays", async () => {
    await remove("a2");
    expect(await rowOf("a2")).toBeUndefined();
    expect(await userCounts(db)).toMatchObject({ admins: 1 });
  });

  it("lets only one of two administrators deleting themselves at once succeed", async () => {
    const results = await Promise.allSettled([remove("a1"), remove("a2")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { reason: "last_admin" } });
    expect(await userCounts(db)).toMatchObject({ admins: 1 });
  });

  it("checks again at the last step: re-enabled mid-deletion while the other administrator leaves, the account stays", async () => {
    // Ada has an upcoming booking, so her deletion stops at it long enough for the rest to happen.
    await db.update(user).set({ username: "ada", emailVerified: true }).where(eq(user.id, "a1"));
    await ensureDefaultSchedule(db, "a1", "UTC");
    await createEventType(db, "a1", eventTypeFormSchema.parse({ ...DEFAULT_EVENT_TYPE, title: "Intro", slug: "intro", minNoticeMinutes: 0 }));
    const host = (await findPublicHost(db, "ada"))!;
    const now = Date.parse("2030-01-09T00:00:00Z");
    await createBooking(db, {
      host,
      eventType: (await findPublicEventType(db, host.id, "intro"))!,
      start: Date.parse("2030-01-14T10:00:00Z"),
      durationMin: 30,
      booker: { name: "Grace", email: "booker@example.com", timeZone: "UTC", locale: "en" },
      guests: [],
      now,
    });
    const meanwhile = async () => {
      // Alan switches Ada back on in Users, then deletes his own account: Ada counts as active, so he may go.
      expect(await setUserDisabled(db, "a2", "a1", false)).toEqual({ allowed: true });
      await deleteAccount(db, "a2", now, options);
    };
    await expect(deleteAccount(db, "a1", now, { ...options, cleanupExternal: meanwhile })).rejects.toMatchObject({ reason: "last_admin" });
    expect(await rowOf("a2")).toBeUndefined();
    expect(await rowOf("a1")).toEqual({ role: "admin", disabledAt: null });
    expect(await userCounts(db)).toMatchObject({ admins: 1 });
  });

  it("tells Profile whether its viewer is the only active administrator", async () => {
    expect(await isOnlyActiveAdmin(db, "a1")).toBe(false);
    expect(await isOnlyActiveAdmin(db, "u1")).toBe(false);
    await setUserDisabled(db, "a1", "a2", true, day(8));
    expect(await isOnlyActiveAdmin(db, "a1")).toBe(true);
    expect(await isOnlyActiveAdmin(db, "u1")).toBe(false);
  });

  it("still deletes a member, and an administrator another one prepared for deletion", async () => {
    await remove("u1");
    await setUserRole(db, "a1", "a2", "user");
    await setUserRole(db, "a1", "a2", "admin");
    expect(await prepareUserDeletion(db, "a2", "a1", day(9))).toEqual({ allowed: true });
    await remove("a1");
    expect(await rowOf("u1")).toBeUndefined();
    expect(await rowOf("a1")).toBeUndefined();
    expect(await roleOf("a2")).toBe("admin");
  });
});
