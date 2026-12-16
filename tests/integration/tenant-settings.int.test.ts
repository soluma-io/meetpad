import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { auditEvent, organization, organizationDomain, organizationSettings, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import {
  getAsset,
  getInstanceSettings,
  invalidateInstanceSettings,
  organizationEnv,
  putAsset,
  resetInstanceSettingsCache,
  updateInstanceSettings,
} from "@/features/instance/server/service";
import { resetOidcProviderCache, saveOidcProvider } from "@/features/sso/server/oidc-provider";
import { clearAuditLog, resetDatabase, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * Settings per organization (ADR-0023, Stage 3). Each organization reads and writes its own row of
 * `organization_settings` and its own branding images, and the settings that used to be only
 * environment variables (sign-up mode, captcha, OIDC-only, the embed allow-list) are its own
 * choice, with the variable as the default for an organization that has not chosen. The app
 * connection is the app role under row-level security, as on a server with MULTI_TENANT=true.
 */

const A = "org_a";
const B = "org_b";

const OIDC = { issuer: "https://id.example.com", clientId: "meetpad", clientSecret: "s3cret", name: "Example ID", scopes: ["openid", "email", "profile"], caldavUrl: null };

// The server's environment: what an organization that has not chosen gets.
const env = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
}));
vi.mock("@/lib/env", () => ({ getEnv: () => env.current }));
const holder = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => holder.db }));

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const admin = (org: string) => `${org}_admin`;
const inA = <T,>(fn: () => T | PromiseLike<T>) => runAsTenant(A, fn);
const inB = <T,>(fn: () => T | PromiseLike<T>) => runAsTenant(B, fn);

beforeAll(async () => {
  owner = testDatabase();
  await createAppRole(owner.db);
  app = createTenantDatabase(appRoleUrl(owner.url), 2);
  holder.db = app.db;
  vi.stubEnv("DATABASE_URL", appRoleUrl(owner.url));
});

afterAll(async () => {
  vi.unstubAllEnvs();
  const embed = (globalThis as { __meetpadEmbedOrigins?: { pool: { end: () => Promise<void> } } }).__meetpadEmbedOrigins;
  await embed?.pool.end();
  const domains = (globalThis as { __meetpadDomains?: { pool: { end: () => Promise<void> } } }).__meetpadDomains;
  await domains?.pool.end();
  await resetDatabase(owner.db);
  await clearAuditLog(owner.db);
  await removeOtherOrganizations(owner.db);
  await app.close();
  await owner.close();
});

beforeEach(async () => {
  resetOidcProviderCache();
  env.current = {
    APP_URL: "http://localhost:3000",
    AUTH_SECRET: "test-secret-test-secret-test-secret-00",
    ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    TRUSTED_PROXIES: ["127.0.0.1/32"],
    oauth: { google: null, microsoft: null, zoom: null },
    SIGNUP_MODE: "invite_only",
    CAPTCHA: "altcha",
    OIDC_ONLY: false,
    oidc: OIDC,
    EMBED_ALLOWED_ORIGINS: ["https://server.example"],
  };
  vi.stubEnv("EMBED_ALLOWED_ORIGINS", "https://server.example");
  await resetDatabase(owner.db);
  await clearAuditLog(owner.db);
  await removeOtherOrganizations(owner.db);
  for (const org of [A, B]) {
    await owner.db.insert(organization).values({ id: org, name: org.toUpperCase(), slug: org });
    await owner.db.insert(user).values({ id: admin(org), organizationId: org, name: "Ada", email: "ada@example.com", role: "admin", emailVerified: true });
  }
  await owner.db.insert(organizationDomain).values([
    { host: "a.meet.test", organizationId: A, isPrimary: true },
    { host: "b.meet.test", organizationId: B, isPrimary: true },
  ]);
  resetInstanceSettingsCache();
});

describe("settings per organization", () => {
  it("saves in A and leaves B unchanged", async () => {
    await inA(() => updateInstanceSettings(app.db, { appName: "Acme Meetings", requireTwoFactor: true }, admin(A)));
    expect(await inA(() => getInstanceSettings(app.db))).toMatchObject({ appName: "Acme Meetings", requireTwoFactor: true });
    expect(await inB(() => getInstanceSettings(app.db))).toMatchObject({ appName: "MeetPad", requireTwoFactor: false });
    await inB(() => updateInstanceSettings(app.db, { appName: "Beta Bookings" }, admin(B)));
    expect((await inA(() => getInstanceSettings(app.db))).appName).toBe("Acme Meetings");
    expect((await inB(() => getInstanceSettings(app.db))).appName).toBe("Beta Bookings");
    const rows = await owner.db.select({ org: organizationSettings.organizationId, appName: organizationSettings.appName }).from(organizationSettings).orderBy(organizationSettings.organizationId);
    expect(rows).toEqual([
      { org: A, appName: "Acme Meetings" },
      { org: B, appName: "Beta Bookings" },
    ]);
  });

  it("records each organization's change in its own audit log, with the new settings' keys", async () => {
    await inA(() => updateInstanceSettings(app.db, { captcha: "off", oidcOnly: true, embedAllowedOrigins: "https://a.example" }, admin(A), { section: "access" }));
    const events = await owner.db.select({ org: auditEvent.organizationId, data: auditEvent.data }).from(auditEvent);
    expect(events).toEqual([{ org: A, data: { section: "access", keys: ["captcha", "embedAllowedOrigins", "oidcOnly"] } }]);
  });

  it("keeps each organization's branding images apart, also through the branding route", async () => {
    const sha = await inA(() => putAsset(app.db, "logo", PNG, "image/png"));
    expect((await inA(() => getAsset(app.db, "logo")))?.sha256).toBe(sha);
    expect(await inB(() => getAsset(app.db, "logo"))).toBeNull();
    expect((await inA(() => getInstanceSettings(app.db))).assets.logo?.sha256).toBe(sha);
    expect((await inB(() => getInstanceSettings(app.db))).assets).toEqual({});

    const { GET } = await import("@/app/api/branding/[kind]/route");
    const get = () => GET(new Request("http://localhost:3000/api/branding/logo"), { params: Promise.resolve({ kind: "logo" }) });
    const onA = await inA(get);
    expect(onA.status).toBe(200);
    expect(new Uint8Array(await onA.arrayBuffer())).toEqual(PNG);
    expect((await inB(get)).status).toBe(404);
  });
});

describe("settings that were environment variables", () => {
  it("gives an organization without a choice the server's values", async () => {
    const effective = await inA(() => organizationEnv(app.db, env.current));
    expect(effective).toMatchObject({ SIGNUP_MODE: "invite_only", CAPTCHA: "altcha", OIDC_ONLY: false, EMBED_ALLOWED_ORIGINS: ["https://server.example"] });
  });

  it("lets an organization's choice win, for that organization only", async () => {
    await inA(() =>
      updateInstanceSettings(app.db, { signupMode: "open", captcha: "off", oidcOnly: true, embedAllowedOrigins: "https://a.example https://*.a.example" }, admin(A)),
    );
    await inB(() => updateInstanceSettings(app.db, { signupMode: "disabled" }, admin(B)));
    expect(await inA(() => organizationEnv(app.db, env.current))).toMatchObject({
      SIGNUP_MODE: "open",
      CAPTCHA: "off",
      OIDC_ONLY: true,
      EMBED_ALLOWED_ORIGINS: ["https://a.example", "https://*.a.example"],
    });
    expect(await inB(() => organizationEnv(app.db, env.current))).toMatchObject({
      SIGNUP_MODE: "disabled",
      CAPTCHA: "altcha",
      OIDC_ONLY: false,
      EMBED_ALLOWED_ORIGINS: ["https://server.example"],
    });
  });

  it("lets an organization turn OIDC-only off when the server has it on, and never on without the server's provider", async () => {
    env.current = { ...env.current, OIDC_ONLY: true };
    await inB(() => updateInstanceSettings(app.db, { oidcOnly: false }, admin(B)));
    expect((await inA(() => organizationEnv(app.db, env.current))).OIDC_ONLY).toBe(true);
    expect((await inB(() => organizationEnv(app.db, env.current))).OIDC_ONLY).toBe(false);
    // The provider was removed from the server later: nobody could sign in, so the choice lapses.
    await inA(() => updateInstanceSettings(app.db, { oidcOnly: true }, admin(A)));
    env.current = { ...env.current, OIDC_ONLY: false, oidc: null };
    resetOidcProviderCache();
    expect((await inA(() => organizationEnv(app.db, env.current))).OIDC_ONLY).toBe(false);
  });

  it("answers the captcha challenge only where the organization has the check on", async () => {
    await inB(() => updateInstanceSettings(app.db, { captcha: "off" }, admin(B)));
    const { GET } = await import("@/app/api/public/captcha/route");
    const challenge = () => GET(new Request("http://localhost:3000/api/public/captcha", { headers: { "x-forwarded-for": "203.0.113.9" } }));
    expect((await inA(challenge)).status).toBe(200);
    expect((await inB(challenge)).status).toBe(404);
  });

  it("decides sign-ups by the organization's mode", async () => {
    const { effectiveSignupMode } = await import("@/features/auth/server/queries");
    await inA(() => updateInstanceSettings(app.db, { signupMode: "open" }, admin(A)));
    expect(await inA(() => effectiveSignupMode(app.db, env.current as never))).toBe("open");
    expect(await inB(() => effectiveSignupMode(app.db, env.current as never))).toBe("invite_only");
  });

  it("hides the other sign-in buttons only in the organization that signs in through the provider only", async () => {
    const { visibleSocialProviders } = await import("@/features/auth/server/queries");
    env.current = { ...env.current, oauth: { google: { clientId: "g", clientSecret: "g" }, microsoft: null, zoom: null } };
    await inA(() => updateInstanceSettings(app.db, { oidcOnly: true }, admin(A)));
    // The caller passes the server's environment; the organization's choice still applies.
    expect(await inA(() => visibleSocialProviders(app.db, env.current as never))).toEqual([]);
    expect(await inB(() => visibleSocialProviders(app.db, env.current as never))).toEqual(["google"]);
  });
});

describe("the embed allow-list for the proxy", () => {
  it("reads each organization's list as the app role, and the server's for one without", async () => {
    const { embedAllowedOrigins } = await import("@/lib/tenant/embed-origins");
    await inA(() => updateInstanceSettings(app.db, { embedAllowedOrigins: "https://a.example" }, admin(A)));
    await inB(() => updateInstanceSettings(app.db, { appName: "Beta" }, admin(B)));
    expect(await embedAllowedOrigins(A)).toBe("https://a.example");
    expect(await embedAllowedOrigins(B)).toBe("https://server.example");
    expect(await embedAllowedOrigins("default")).toBe("https://server.example");
  });

  it("forgets an organization's cached list when that organization saves, and only its own", async () => {
    const { embedAllowedOrigins } = await import("@/lib/tenant/embed-origins");
    await inA(() => updateInstanceSettings(app.db, { embedAllowedOrigins: "https://a.example" }, admin(A)));
    await inB(() => updateInstanceSettings(app.db, { embedAllowedOrigins: "https://b.example" }, admin(B)));
    expect(await embedAllowedOrigins(A)).toBe("https://a.example");
    expect(await embedAllowedOrigins(B)).toBe("https://b.example");
    // B's row changes behind the cache (another replica saved it): this process keeps its copy.
    await owner.db.update(organizationSettings).set({ embedAllowedOrigins: "https://b2.example" }).where(eq(organizationSettings.organizationId, B));
    await inA(() => updateInstanceSettings(app.db, { embedAllowedOrigins: "none" }, admin(A)));
    expect(await embedAllowedOrigins(A)).toBe("none");
    expect(await embedAllowedOrigins(B)).toBe("https://b.example");
  });
});

describe("cache invalidation per organization", () => {
  it("clears only the saving organization's cached settings", async () => {
    await inA(() => updateInstanceSettings(app.db, { appName: "Acme" }, admin(A)));
    await inB(() => updateInstanceSettings(app.db, { appName: "Beta" }, admin(B)));
    expect((await inA(() => getInstanceSettings(app.db))).appName).toBe("Acme");
    expect((await inB(() => getInstanceSettings(app.db))).appName).toBe("Beta");
    // B's row changes behind the cache; then A saves.
    await owner.db.update(organizationSettings).set({ appName: "Beta 2" }).where(eq(organizationSettings.organizationId, B));
    await inA(() => updateInstanceSettings(app.db, { appName: "Acme 2" }, admin(A)));
    expect((await inA(() => getInstanceSettings(app.db))).appName).toBe("Acme 2");
    // B's cached entry is still there.
    expect((await inB(() => getInstanceSettings(app.db))).appName).toBe("Beta");
    await inB(() => invalidateInstanceSettings());
    expect((await inB(() => getInstanceSettings(app.db))).appName).toBe("Beta 2");
  });
});

describe("the sign-in instance per organization", () => {
  const previous = process.env.MULTI_TENANT;
  beforeEach(() => {
    process.env.MULTI_TENANT = "true";
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.MULTI_TENANT;
    else process.env.MULTI_TENANT = previous;
  });

  it("builds a new instance for an organization when its OIDC-only choice changes", async () => {
    const { getAuth } = await import("@/lib/auth/server");
    const autoSignIn = async (org: string) => (await runAsTenant(org, () => getAuth())).options.emailVerification?.autoSignInAfterVerification;
    const firstB = await inB(() => getAuth());
    expect(await autoSignIn(A)).toBe(true);
    await inA(() => updateInstanceSettings(app.db, { oidcOnly: true }, admin(A)));
    // The server's OIDC_* provider is `default`'s, not A's (Stage 4): A has none to sign in through yet.
    expect(await autoSignIn(A)).toBe(true);
    await inA(() => saveOidcProvider(app.db, env.current as never, A, { issuer: OIDC.issuer, clientId: OIDC.clientId, clientSecret: OIDC.clientSecret }));
    resetOidcProviderCache();
    expect(await autoSignIn(A)).toBe(false);
    expect(await inB(() => getAuth())).toBe(firstB);
  });
});
