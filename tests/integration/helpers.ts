import { sql } from "drizzle-orm";
import { inject } from "vitest";
import { createDatabase, type Database } from "@/db/client";
import { createTenantDatabase } from "@/db/tenant";
import { appRoleUrl, createAppRole } from "./tenant-helpers";
import { type AuthOidcProvider, createAuth } from "@/lib/auth/auth";
import type { EmailRequest } from "@/lib/jobs/queues";
import type { SignupMode } from "@/lib/auth/policy";
import type { OidcSignIn } from "@/lib/auth/oidc-tokens";

/**
 * TEST_DB_ROLE=app (CI reruns the auth tests this way): `db` connects as the app role under
 * row-level security, as a server with several organizations does, inside the organization
 * `tenant_b` rather than `default`. Each checkout is stamped with it, like a request on its host.
 * Truncates and trigger switches go through the owner, kept beside each app database here.
 */
export const APP_ROLE_MODE = process.env.TEST_DB_ROLE === "app";
export const TEST_ORGANIZATION = APP_ROLE_MODE ? "tenant_b" : "default";
const ownerOf = new WeakMap<Database, Database>();
/** The app role and the organization, made once per test file before anything else runs. */
let appRoleReady: Promise<void> | undefined;

export function testDatabase(): { db: Database; close: () => Promise<void>; url: string } {
  const url = inject("databaseUrl");
  const owner = createDatabase(url, 5);
  if (!APP_ROLE_MODE) return { db: owner.db, url, close: () => owner.pool.end() };
  // The role and the organization exist before the first checkout (the pool awaits this).
  const ready = (appRoleReady ??= (async () => {
    await createAppRole(owner.db);
    await owner.db.execute(sql`INSERT INTO "organization" ("id", "name", "slug") VALUES (${TEST_ORGANIZATION}, 'Tenant B', ${TEST_ORGANIZATION}) ON CONFLICT DO NOTHING`);
  })());
  const app = createTenantDatabase(appRoleUrl(url), 5, { resolveOrganization: () => ready.then(() => TEST_ORGANIZATION) });
  ownerOf.set(app.db, owner.db);
  return {
    db: app.db,
    url,
    close: async () => {
      await app.close();
      await owner.pool.end();
    },
  };
}

/** The owner's connection behind `db` (itself, unless TEST_DB_ROLE=app). */
export function ownerDb(db: Database): Database {
  return ownerOf.get(db) ?? db;
}

/** Waits for the app role's setup (TEST_DB_ROLE=app), so owner work never races its GRANTs. */
async function settled(): Promise<void> {
  await appRoleReady;
}

/** Removes all application rows between tests (pg-boss schema is left alone). */
export async function resetDatabase(db: Database): Promise<void> {
  await settled();
  await ownerDb(db).execute(
    sql`TRUNCATE "user", "session", "account", "verification", "rate_limit", "profile_settings", "login_attempt", "team", "organization_settings", "instance_asset", "payment_settings", "ip_rate_limit", "oidc_provider", "smtp_override", "signup" CASCADE`,
  );
}

/**
 * Empties the audit log, which the database keeps append-only: the test role owns the table, so it
 * may switch the guard off for the truncate. Production code never does this.
 */
export async function clearAuditLog(db: Database): Promise<void> {
  await settled();
  await ownerDb(db).transaction(async (tx) => {
    await tx.execute(sql`ALTER TABLE "audit_event" DISABLE TRIGGER USER`);
    await tx.execute(sql`TRUNCATE "audit_event"`);
    await tx.execute(sql`ALTER TABLE "audit_event" ENABLE TRIGGER USER`);
  });
}

export function testAuth(
  db: Database,
  overrides: {
    signupMode?: SignupMode;
    oidc?: AuthOidcProvider | null;
    oidcOnly?: boolean;
    onOidcSignIn?: (signIn: OidcSignIn) => void;
    onUserChanged?: (userId: string) => void;
    /** Replaces the recording fake, e.g. with one that fails. */
    sendEmail?: (payload: EmailRequest) => Promise<void>;
  } = {},
) {
  const sent: EmailRequest[] = [];
  const auth = createAuth({
    db,
    env: {
      APP_URL: "http://localhost:3000",
      AUTH_SECRET: "test-secret-test-secret-test-secret-00",
      SIGNUP_MODE: overrides.signupMode ?? "open",
      TRUSTED_PROXIES: ["127.0.0.1/32", "10.0.0.0/8"],
      oauth: { google: null, microsoft: null, zoom: null },
      oidc: overrides.oidc ?? null,
      OIDC_ONLY: overrides.oidcOnly ?? false,
    },
    sendEmail:
      overrides.sendEmail ??
      (async (payload) => {
        sent.push(payload);
      }),
    onOidcSignIn: overrides.onOidcSignIn,
    onUserChanged: overrides.onUserChanged,
  });
  return { auth, sent };
}

/** Builds a Request against the auth handler, like a browser would send it. */
// Requests look like they came through our proxy at 10.0.0.2, which appended the client IP.
export function authRequest(path: string, body: unknown, ip = "203.0.113.10"): Request {
  return new Request(`http://localhost:3000/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000", "x-forwarded-for": `${ip}, 10.0.0.2` },
    body: JSON.stringify(body),
  });
}

export function tokenFromUrl(url: string): string {
  const token = new URL(url).searchParams.get("token");
  if (!token) throw new Error(`No token in ${url}`);
  return token;
}
