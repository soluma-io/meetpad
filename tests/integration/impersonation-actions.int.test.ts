import { eq, isNotNull } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { auditEvent, outOfOffice, session, user } from "@/db/schema";
import { setUserDisabled, setUserRole } from "@/features/admin-users/server/service";
import { authRequest, clearAuditLog, resetDatabase, testAuth, testDatabase } from "./helpers";

/**
 * ADM-016 behind the session helpers (lib/auth/session.ts), with the real Better Auth instance: a
 * Server Action is a POST with `next-action`; viewing only refuses changes, changes allowed are
 * recorded, account security is refused either way, and an impersonated session is never an admin.
 */
const { db, close } = testDatabase();
afterAll(close);
const { auth } = testAuth(db);

const request = vi.hoisted(() => ({ headers: new Headers() }));
class Redirect extends Error {
  constructor(readonly href: string) {
    super(`redirect ${href}`);
  }
}
vi.mock("server-only", () => ({}));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("@/lib/auth/server", () => ({ getAuth: () => auth }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ APP_URL: "http://localhost:3000", OIDC_ONLY: false }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/headers", () => ({
  headers: async () => request.headers,
  cookies: async () => ({ toString: () => request.headers.get("cookie") ?? "", set: () => {}, delete: () => {} }),
}));
vi.mock("next/navigation", () => ({
  redirect: (href: string) => {
    throw new Redirect(href);
  },
}));

const { saveLimitsAction, saveSettingsAction } = await import("@/features/settings/server/actions");
const { getUserLimits } = await import("@/features/settings/server/service");
const { createOooAction } = await import("@/features/out-of-office/server/actions");
const { saveHolidaysAction } = await import("@/features/out-of-office/server/holiday-actions");
const { getHolidaySetting } = await import("@/features/out-of-office/server/holidays");
const { deleteAccountAction } = await import("@/features/account/server/actions");
const { saveImpersonationConsentAction } = await import("@/features/impersonation/server/actions");
const { requireAdminAction, requireUser, impersonationRefusal, getSession } = await import("@/lib/auth/session");

const PASSWORD = "correct horse battery";
const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .filter((c) => !c.endsWith("="))
    .join("; ");

async function person(email: string, role: "user" | "admin", consent: "none" | "read" | "write" = "none") {
  await auth.handler(authRequest("/sign-up/email", { email, password: PASSWORD, name: email.split("@")[0] }));
  await db.update(user).set({ emailVerified: true, role, impersonationConsent: consent }).where(eq(user.email, email));
  const res = await auth.handler(authRequest("/sign-in/email", { email, password: PASSWORD }));
  const [row] = await db.select().from(user).where(eq(user.email, email));
  return { id: row.id, cookie: cookieOf(res) };
}

async function impersonating(consent: "read" | "write", write: boolean) {
  const admin = await person("ada@example.com", "admin");
  const member = await person("mo@example.com", "user", consent);
  const req = authRequest("/impersonation/start", { userId: member.id, write, reason: "Support ticket 42" });
  req.headers.set("cookie", admin.cookie);
  const res = await auth.handler(req);
  expect(res.status).toBe(200);
  return { admin, member, cookie: cookieOf(res) };
}

/** The request as Next.js hands it to a Server Action posted from `path`. */
function asServerAction(cookie: string, path = "/settings?tab=profile") {
  request.headers = new Headers({ cookie, "next-action": "7f00aa", "x-meetpad-path": path, "user-agent": "vitest" });
}
/** A form posted before JavaScript loaded: Next.js runs the action from the form body, no `next-action`. */
function asFormPost(cookie: string, path = "/settings?tab=profile") {
  request.headers = new Headers({ cookie, "content-type": "multipart/form-data; boundary=----meetpad", "x-meetpad-method": "POST", "x-meetpad-path": path });
}
/** An action's redirect target, rendered by Next.js with a GET that keeps the action's content type. */
function asActionRedirect(cookie: string, path = "/home") {
  request.headers = new Headers({ cookie, "content-type": "multipart/form-data; boundary=----meetpad", "x-meetpad-method": "GET", "x-meetpad-path": path });
}
function asPage(cookie: string) {
  request.headers = new Headers({ cookie, "x-meetpad-path": "/settings" });
}

const nameOf = async (id: string) => (await db.select({ name: user.name }).from(user).where(eq(user.id, id)))[0]?.name;
const events = (action: string) => db.select().from(auditEvent).where(eq(auditEvent.action, action));

beforeEach(async () => {
  await resetDatabase(db);
  await clearAuditLog(db);
  request.headers = new Headers();
});

describe("Server Actions while an admin views as a member (ADM-016)", () => {
  it("viewing only: pages render, a change is refused back to its page and nothing is saved", async () => {
    const { member, cookie } = await impersonating("read", false);
    asPage(cookie);
    expect((await requireUser()).id).toBe(member.id);
    asServerAction(cookie);
    await expect(saveSettingsAction({ name: "Changed" })).rejects.toMatchObject({ href: "/settings?tab=profile&impersonation=read-only" });
    expect(await nameOf(member.id)).toBe("mo");
    // A read still works.
    expect((await requireUser({ access: "read" })).id).toBe(member.id);
  });

  it("holds for the public holidays, the limits and the days away: refused while viewing only and signed out, saved by the member", async () => {
    const { member, cookie } = await impersonating("read", false);
    const fields = (values: Record<string, string>) => {
      const data = new FormData();
      for (const [key, value] of Object.entries(values)) data.set(key, value);
      return data;
    };
    const monthAhead = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    const writes = [
      { path: "/availability/time-off", save: () => saveHolidaysAction({ status: "idle" }, fields({ countryCode: "DE" })) },
      { path: "/availability/limits", save: () => saveLimitsAction({ bookingLimits: { day: 3 }, durationLimits: {} }) },
      // Days away start today or later: a month from now, whenever the suite runs.
      { path: "/availability/time-off", save: () => createOooAction({ status: "idle" }, fields({ startDate: monthAhead, endDate: monthAhead })) },
    ];
    const stored = async () => ({
      holidays: (await getHolidaySetting(db, member.id)).countryCode,
      limits: (await getUserLimits(db, member.id)).bookingLimits,
      away: (await db.select().from(outOfOffice)).length,
    });
    for (const { path, save } of writes) {
      asServerAction(cookie, path);
      await expect(save(), path).rejects.toMatchObject({ href: `${path}?impersonation=read-only` });
      asServerAction("", path);
      await expect(save(), path).rejects.toMatchObject({ href: "/login" });
    }
    expect(await stored()).toEqual({ holidays: null, limits: {}, away: 0 });
    for (const { path, save } of writes) {
      asServerAction(member.cookie, path);
      expect(await save(), path).toMatchObject({ status: "success" });
    }
    expect(await stored()).toEqual({ holidays: "DE", limits: { day: 3 }, away: 1 });
  });

  it("changes allowed: the change goes through and is recorded with the admin behind it", async () => {
    const { admin, member, cookie } = await impersonating("write", true);
    asServerAction(cookie);
    expect(await saveSettingsAction({ name: "Changed" })).toMatchObject({ status: "success" });
    expect(await nameOf(member.id)).toBe("Changed");
    const [write] = await events("impersonation.write");
    expect(write).toMatchObject({ actorId: member.id, impersonatorId: admin.id, targetId: member.id, data: { action: "7f00aa", path: "/settings?tab=profile" } });
    expect(JSON.stringify(write.data)).not.toContain("Changed");
  });

  it("account security is refused even with changes allowed: deleting the account, the consent", async () => {
    const { member, cookie } = await impersonating("write", true);
    asServerAction(cookie);
    const confirm = new FormData();
    confirm.set("confirm", "mo@example.com");
    await expect(deleteAccountAction({ status: "idle" }, confirm)).rejects.toMatchObject({ href: "/settings?tab=profile&impersonation=account" });
    await expect(saveImpersonationConsentAction("write")).rejects.toMatchObject({ href: "/settings?tab=profile&impersonation=account" });
    expect(await nameOf(member.id)).toBe("mo");
    expect((await db.select().from(user).where(eq(user.id, member.id)))[0].impersonationConsent).toBe("write");
  });

  it("a form posted without JavaScript is judged like any Server Action", async () => {
    const { member, cookie } = await impersonating("read", false);
    asFormPost(cookie);
    await expect(saveSettingsAction({ name: "Changed" })).rejects.toMatchObject({ href: "/settings?tab=profile&impersonation=read-only" });
    const confirm = new FormData();
    confirm.set("confirm", "mo@example.com");
    await expect(deleteAccountAction({ status: "idle" }, confirm)).rejects.toMatchObject({ href: "/settings?tab=profile&impersonation=account" });
    await expect(saveImpersonationConsentAction("write")).rejects.toMatchObject({ href: "/settings?tab=profile&impersonation=account" });
    expect(await nameOf(member.id)).toBe("mo");
    expect((await db.select().from(user).where(eq(user.id, member.id)))[0].impersonationConsent).toBe("read");
    // The page an action redirects to renders: it is not the action.
    asActionRedirect(cookie);
    expect((await requireUser()).id).toBe(member.id);
  });

  it("an impersonated session is never an admin, and calendar connections follow the mode", async () => {
    const { cookie } = await impersonating("read", false);
    asServerAction(cookie);
    expect(await requireAdminAction()).toBeNull();
    const current = await getSession();
    if (!current) throw new Error("no session");
    expect(await impersonationRefusal(current, "/api/integrations/connect")).toBe("read_only");
  });

  it("ends at once when the admin behind it is demoted or disabled", async () => {
    const { admin, cookie } = await impersonating("write", true);
    const other = await person("root@example.com", "admin");
    expect(await setUserRole(db, other.id, admin.id, "user")).toMatchObject({ allowed: true });
    asPage(cookie);
    expect(await getSession()).toBeNull();
    expect(await db.select().from(session).where(isNotNull(session.impersonatedBy))).toHaveLength(0);

    await db.update(user).set({ role: "admin" }).where(eq(user.id, admin.id));
    const again = await auth.handler(authRequest("/sign-in/email", { email: "ada@example.com", password: PASSWORD }));
    const start = authRequest("/impersonation/start", { userId: (await db.select().from(user).where(eq(user.email, "mo@example.com")))[0].id, write: false, reason: "Again" });
    start.headers.set("cookie", cookieOf(again));
    expect((await auth.handler(start)).status).toBe(200);
    expect(await setUserDisabled(db, other.id, admin.id, true)).toMatchObject({ allowed: true });
    expect(await db.select().from(session).where(isNotNull(session.impersonatedBy))).toHaveLength(0);
  });

  it("the session counts as ended once the member is disabled or withdraws consent elsewhere", async () => {
    const { member, cookie } = await impersonating("read", false);
    await db.update(user).set({ impersonationConsent: "none" }).where(eq(user.id, member.id));
    asPage(cookie);
    expect(await getSession()).toBeNull();
    expect(await db.select().from(session).where(isNotNull(session.impersonatedBy))).toHaveLength(0);
    const stopped = await events("impersonation.stopped");
    expect(stopped).toHaveLength(1);
    expect(stopped[0].data).toMatchObject({ reason: "ended" });
  });
});

describe("the member's own consent", () => {
  it("saves it for the signed-in member and audits the change; lowering ends running sessions", async () => {
    const { member, cookie } = await impersonating("write", true);
    const own = await auth.handler(authRequest("/sign-in/email", { email: "mo@example.com", password: PASSWORD }));
    asServerAction(cookieOf(own));
    expect(await saveImpersonationConsentAction("bogus")).toMatchObject({ status: "error" });
    expect(await saveImpersonationConsentAction("none")).toMatchObject({ status: "success" });
    expect((await db.select().from(user).where(eq(user.id, member.id)))[0].impersonationConsent).toBe("none");
    expect(await events("impersonation.consent_changed")).toHaveLength(1);
    asPage(cookie);
    expect(await getSession()).toBeNull();
  });
});
