import { and, desc, eq, isNull, lt, max } from "drizzle-orm";
import type { Database } from "@/db/client";
import { app, appRequest, appUsage, user } from "@/db/schema";
import { recordAudit } from "@/features/audit/server/record";
import { type AuditSource, sourceFields } from "@/features/audit/server/source";
import type { ActionState } from "@/lib/actions";
import { type ApiScope, generateAppSecret, normalizeScopes } from "@/lib/api/keys";
import { newId } from "@/lib/ids";

/**
 * Apps an admin installs (Administration > Integrations > Apps). An app acts for any active
 * account through the API with its scopes, never with admin rights. Its secret is shown once, at
 * install and at each rotation; only its hash is stored. Every write it makes is logged.
 */

export { APP_NAME_MAX } from "../schemas";
/** How many of an app's latest writes its page lists. */
export const APP_REQUESTS_SHOWN = 100;
/** Logged writes are kept this long; the maintenance job prunes older ones. */
export const APP_REQUEST_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

/** What the install and rotate actions answer: the secret, once, on success. */
export type AppActionState = ActionState & { appId?: string; secret?: string };

export type InstalledApp = {
  id: string;
  name: string;
  scopes: ApiScope[];
  createdAt: Date;
  rotatedAt: Date | null;
  revokedAt: Date | null;
  /** The latest time it acted for anyone. */
  lastUsedAt: Date | null;
};

/** The audit source of an app change: the action's own, else the bare admin id (or the system). */
const appSource = (createdBy: string | null, source?: AuditSource): AuditSource => source ?? { actor: createdBy ? { id: createdBy } : null };

/**
 * Installs an app. `keep`, when given, receives the secret inside the install's transaction, after
 * the app's row is written and before it commits: `cli create-app` writes it to its file there, so
 * a failed write leaves no app whose secret nobody has.
 */
export async function installApp(
  db: Database,
  input: { name: string; scopes: readonly string[]; createdBy: string | null; now: number; source?: AuditSource; keep?: (secret: string) => Promise<void> },
): Promise<{ app: InstalledApp; secret: string }> {
  const id = newId();
  const made = generateAppSecret(id);
  const scopes = normalizeScopes(input.scopes);
  const createdAt = new Date(input.now);
  await db.transaction(async (tx) => {
    await tx.insert(app).values({ id, name: input.name, secretHash: made.hash, scopes, createdBy: input.createdBy, createdAt });
    // ADM-010: the scopes, never the secret.
    await recordAudit(tx, { action: "app.created", ...sourceFields(appSource(input.createdBy, input.source)), target: { type: "app", id, label: input.name }, data: { scopes } });
    await input.keep?.(made.token);
  });
  return { app: { id, name: input.name, scopes, createdAt, rotatedAt: null, revokedAt: null, lastUsedAt: null }, secret: made.token };
}

/** A new secret for an installed app; the old one stops at once. Null when the app is unknown or revoked. */
export async function rotateAppSecret(db: Database, appId: string, now: number, source?: AuditSource): Promise<string | null> {
  const made = generateAppSecret(appId);
  const rotated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(app)
      .set({ secretHash: made.hash, rotatedAt: new Date(now) })
      .where(and(eq(app.id, appId), isNull(app.revokedAt)))
      .returning({ id: app.id, name: app.name });
    if (row) await recordAudit(tx, { action: "app.rotated", ...sourceFields(appSource(null, source)), target: { type: "app", id: row.id, label: row.name } });
    return Boolean(row);
  });
  return rotated ? made.token : null;
}

export type AppChange = "name" | "scopes";

/**
 * Renames an app or changes its scopes; the secret stays. The API reads the scopes on each
 * request, so a change applies from the app's next one. Records `app.updated` with what each
 * changed field was and is (never the secret), in the same transaction. Answers the fields that
 * changed (none: nothing is written or recorded), or null when the app is unknown or revoked, or
 * when no known scope would be left.
 */
export async function updateApp(
  db: Database,
  appId: string,
  patch: { name?: string; scopes?: readonly string[] },
  source?: AuditSource,
): Promise<AppChange[] | null> {
  const scopes = patch.scopes === undefined ? undefined : normalizeScopes(patch.scopes);
  if (scopes?.length === 0) return null;
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select({ name: app.name, scopes: app.scopes })
      .from(app)
      .where(and(eq(app.id, appId), isNull(app.revokedAt)))
      .for("update");
    if (!before) return null;
    const nameChanged = patch.name !== undefined && patch.name !== before.name;
    const scopesChanged = scopes !== undefined && scopes.join(" ") !== before.scopes.join(" ");
    const keys: AppChange[] = [...(nameChanged ? ["name" as const] : []), ...(scopesChanged ? ["scopes" as const] : [])];
    if (!keys.length) return keys;
    const name = nameChanged ? patch.name! : before.name;
    await tx
      .update(app)
      .set({ ...(nameChanged && { name }), ...(scopesChanged && { scopes }) })
      .where(eq(app.id, appId));
    // ADM-010: what each changed field was and is; never the secret.
    await recordAudit(tx, {
      action: "app.updated",
      ...sourceFields(appSource(null, source)),
      target: { type: "app", id: appId, label: name },
      data: {
        keys,
        ...(scopesChanged && { scopes: { from: before.scopes, to: scopes } }),
        ...(nameChanged && { name: { from: before.name, to: name } }),
      },
    });
    return keys;
  });
}

/** Stops the app for good. False when it is unknown or was revoked already. */
export async function revokeApp(db: Database, appId: string, now: number, source?: AuditSource): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(app)
      .set({ revokedAt: new Date(now) })
      .where(and(eq(app.id, appId), isNull(app.revokedAt)))
      .returning({ id: app.id, name: app.name });
    if (row) await recordAudit(tx, { action: "app.revoked", ...sourceFields(appSource(null, source)), target: { type: "app", id: row.id, label: row.name } });
    return Boolean(row);
  });
}

const lastUsed = max(appUsage.lastUsedAt);

function installedApp(row: typeof app.$inferSelect, lastUsedAt: Date | null): InstalledApp {
  return {
    id: row.id,
    name: row.name,
    scopes: row.scopes as ApiScope[],
    createdAt: row.createdAt,
    rotatedAt: row.rotatedAt,
    revokedAt: row.revokedAt,
    lastUsedAt,
  };
}

/** The apps that work (not revoked), newest first, each with its latest use. */
export async function listApps(db: Database): Promise<InstalledApp[]> {
  const rows = await db
    .select({ app, lastUsedAt: lastUsed })
    .from(app)
    .leftJoin(appUsage, eq(appUsage.appId, app.id))
    .where(isNull(app.revokedAt))
    .groupBy(app.id)
    .orderBy(desc(app.createdAt), app.id);
  return rows.map((r) => installedApp(r.app, r.lastUsedAt));
}

/** One app, revoked or not, or null. */
export async function getApp(db: Database, appId: string): Promise<InstalledApp | null> {
  const [row] = await db
    .select({ app, lastUsedAt: lastUsed })
    .from(app)
    .leftJoin(appUsage, eq(appUsage.appId, app.id))
    .where(eq(app.id, appId))
    .groupBy(app.id);
  return row ? installedApp(row.app, row.lastUsedAt) : null;
}

export type AppUsage = { userId: string; name: string; email: string; lastUsedAt: Date };

/** Whom the app acted for, each with the last time, latest first. */
export async function listAppUsage(db: Database, appId: string): Promise<AppUsage[]> {
  return db
    .select({ userId: appUsage.userId, name: user.name, email: user.email, lastUsedAt: appUsage.lastUsedAt })
    .from(appUsage)
    .innerJoin(user, eq(user.id, appUsage.userId))
    .where(eq(appUsage.appId, appId))
    .orderBy(desc(appUsage.lastUsedAt), user.name);
}

export type AppRequestRow = { id: string; userId: string; name: string; method: string; path: string; status: number; at: Date };

/** The app's latest writes (at most 100), newest first. */
export async function listAppRequests(db: Database, appId: string, limit = APP_REQUESTS_SHOWN): Promise<AppRequestRow[]> {
  return db
    .select({ id: appRequest.id, userId: appRequest.userId, name: user.name, method: appRequest.method, path: appRequest.path, status: appRequest.status, at: appRequest.at })
    .from(appRequest)
    .innerJoin(user, eq(user.id, appRequest.userId))
    .where(eq(appRequest.appId, appId))
    .orderBy(desc(appRequest.at), desc(appRequest.id))
    .limit(Math.min(limit, APP_REQUESTS_SHOWN));
}

export type AppForPerson = { id: string; name: string; scopes: ApiScope[]; lastUsedAt: Date | null };

/**
 * The apps that may act for a person (every app that works: its audience is every active
 * account), with when each last did, for that person's Settings > Apps.
 */
export async function listAppsForPerson(db: Database, userId: string): Promise<AppForPerson[]> {
  const rows = await db
    .select({ id: app.id, name: app.name, scopes: app.scopes, lastUsedAt: appUsage.lastUsedAt })
    .from(app)
    .leftJoin(appUsage, and(eq(appUsage.appId, app.id), eq(appUsage.userId, userId)))
    .where(isNull(app.revokedAt))
    .orderBy(app.name, app.id);
  return rows.map((r) => ({ ...r, scopes: r.scopes as ApiScope[] }));
}

/** Logs one write an app made for a person. */
export async function recordAppRequest(
  db: Database,
  input: { appId: string; userId: string; method: string; path: string; status: number; now: number },
): Promise<void> {
  await db.insert(appRequest).values({
    id: newId(),
    appId: input.appId,
    userId: input.userId,
    method: input.method.slice(0, 16),
    path: input.path.slice(0, 2048),
    status: input.status,
    at: new Date(input.now),
  });
}

/** Maintenance: logged writes older than 90 days. */
export async function pruneAppRequests(db: Database, now: number): Promise<number> {
  const rows = await db
    .delete(appRequest)
    .where(lt(appRequest.at, new Date(now - APP_REQUEST_RETENTION_MS)))
    .returning({ id: appRequest.id });
  return rows.length;
}
