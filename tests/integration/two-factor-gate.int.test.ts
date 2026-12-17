import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { twoFactor, user } from "@/db/schema";
import { resetDatabase, testDatabase } from "./helpers";

/**
 * The parts of two-factor that sit behind the session: the administrator's reset action (who may
 * use it) and the calendar connect routes (the requirement holds them back like every page).
 */
const { db, close } = testDatabase();
afterAll(close);

type Who = { id: string; role: string; twoFactorEnabled?: boolean };
const state = vi.hoisted(() => ({ admin: null as Who | null, session: null as { user: Who } | null, pending: false }));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ APP_URL: "https://cal.test", OIDC_ONLY: false, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") }) }));
vi.mock("@/features/audit/server/request", () => ({ requestAuditSource: async (u: { id: string }) => ({ actor: { id: u.id } }) }));
vi.mock("@/lib/auth/session", () => ({
  requireAdminAction: async () => state.admin,
  requireSignedIn: async () => state.session?.user,
  getSession: async () => state.session,
  twoFactorSetupPending: async () => state.pending,
  impersonationRefusal: async () => null,
}));

const { resetTwoFactorAction } = await import("@/features/account/server/two-factor-actions");
const { GET: connect } = await import("@/app/api/integrations/[provider]/connect/route");
const { GET: callback } = await import("@/app/api/integrations/[provider]/callback/route");

async function member(id: string, email: string, twoFactorEnabled = true) {
  await db.insert(user).values({ id, email, name: email, emailVerified: true, twoFactorEnabled });
  if (twoFactorEnabled) await db.insert(twoFactor).values({ id: `tf-${id}`, userId: id, secret: "s", backupCodes: "c" });
}

const form = (userId: string) => {
  const data = new FormData();
  data.set("userId", userId);
  return data;
};

beforeEach(async () => {
  await resetDatabase(db);
  state.admin = null;
  state.session = null;
  state.pending = false;
});

describe("the administrator's two-factor reset", () => {
  it("refuses anyone who is not an administrator", async () => {
    await member("m1", "mo@example.com");
    const result = await resetTwoFactorAction({ status: "idle" }, form("m1"));
    expect(result).toMatchObject({ status: "error", message: "Only instance administrators can reset two-factor sign-in." });
    expect((await db.select().from(user).where(eq(user.id, "m1")))[0].twoFactorEnabled).toBe(true);
  });

  it("refuses the administrator's own account", async () => {
    await member("a1", "ada@example.com");
    state.admin = { id: "a1", role: "admin" };
    const result = await resetTwoFactorAction({ status: "idle" }, form("a1"));
    expect(result).toMatchObject({ status: "error", message: "Turn your own two-factor off in Settings, Security." });
    expect((await db.select().from(user).where(eq(user.id, "a1")))[0].twoFactorEnabled).toBe(true);
  });

  it("resets another member's two-factor", async () => {
    await member("a1", "ada@example.com");
    await member("m1", "mo@example.com");
    state.admin = { id: "a1", role: "admin" };
    expect(await resetTwoFactorAction({ status: "idle" }, form("m1"))).toMatchObject({ status: "success" });
    expect((await db.select().from(user).where(eq(user.id, "m1")))[0].twoFactorEnabled).toBe(false);
    expect(await db.select().from(twoFactor).where(eq(twoFactor.userId, "m1"))).toHaveLength(0);
  });
});

describe("calendar connections while the requirement holds a member back", () => {
  const params = { params: Promise.resolve({ provider: "google" }) };

  it("sends the connect route to two-factor setup", async () => {
    state.session = { user: { id: "m1", role: "user", twoFactorEnabled: false } };
    state.pending = true;
    const res = await connect(new Request("https://cal.test/api/integrations/google/connect"), params as never);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://cal.test/two-factor/setup");
  });

  it("sends the provider's callback to two-factor setup without connecting anything", async () => {
    state.session = { user: { id: "m1", role: "user", twoFactorEnabled: false } };
    state.pending = true;
    const res = await callback(new Request("https://cal.test/api/integrations/google/callback?code=c&state=s"), params as never);
    expect(res.headers.get("location")).toBe("https://cal.test/two-factor/setup");
  });
});
