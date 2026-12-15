import { type FileHandle, open, unlink } from "node:fs/promises";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { app, organization } from "@/db/schema";
import { runAsTenant } from "@/db/tenant";
import { CLI_AUDIT_SOURCE } from "@/features/audit/server/source";
import { organizationIdFor } from "@/features/platform/server/organizations";
import { API_SCOPES, type ApiScope, isApiScope, normalizeScopes } from "@/lib/api/keys";
import { installAppSchema } from "../schemas";
import { type InstalledApp, installApp } from "./service";

/**
 * `cli create-app`: an organization's app, installed as Administration > Integrations > Apps
 * installs it (installApp), by a server operator. The CLI connects as the owner, which row-level
 * security does not limit, so every read here names the organization itself.
 */

/** `--scopes`: scope names separated by commas or spaces; an unknown one is refused, never dropped. */
export function parseScopeList(text: string): ApiScope[] {
  const names = text.split(/[\s,]+/).filter(Boolean);
  if (!names.length) throw new Error(`Give at least one scope: ${API_SCOPES.join(", ")}.`);
  const unknown = names.filter((name) => !isApiScope(name));
  if (unknown.length) throw new Error(`Unknown scope ${unknown.join(", ")}. Known scopes: ${API_SCOPES.join(", ")}.`);
  return normalizeScopes(names);
}

/** The working app of this name in the organization (any case), newest first, or undefined. */
async function workingAppNamed(db: Database, organizationId: string, name: string) {
  const [row] = await db
    .select({ id: app.id, name: app.name, scopes: app.scopes })
    .from(app)
    .where(and(eq(app.organizationId, organizationId), isNull(app.revokedAt), eq(sql`lower(${app.name})`, name.trim().toLowerCase())))
    .orderBy(desc(app.createdAt))
    .limit(1);
  return row;
}

/** `--like <organization>/<app name>`: the scopes of that organization's working app of that name. */
export async function scopesOfApp(db: Database, ref: string): Promise<ApiScope[]> {
  const slash = ref.indexOf("/");
  if (slash < 1 || slash === ref.length - 1) throw new Error(`Give --like as <organization>/<app name>, e.g. default/Soluma Mail (got "${ref}").`);
  const orgRef = ref.slice(0, slash);
  const name = ref.slice(slash + 1);
  const organizationId = await organizationIdFor(db, orgRef);
  if (!organizationId) throw new Error(`No organization ${orgRef}.`);
  const found = await workingAppNamed(db, organizationId, name);
  if (!found) throw new Error(`No app "${name}" in ${orgRef} (revoked apps don't count).`);
  return normalizeScopes(found.scopes);
}

/** The secret's file: new (an existing file is refused, never overwritten), readable by its owner only. */
async function newSecretFile(file: string): Promise<FileHandle> {
  try {
    const handle = await open(file, "wx", 0o600);
    await handle.chmod(0o600); // whatever the umask
    return handle;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`${file} exists. Give a new file, so no secret is overwritten.`);
    throw error;
  }
}

/**
 * Installs the app in the organization and writes its secret to `secretFile` (made here, 0600)
 * before the install commits. Refused, with no app and no file, for an unknown organization, a
 * name or scope the admin page would refuse, a working app of the same name there, or an existing
 * file. A failed install removes the file. The answer never holds the secret.
 */
export async function createAppWithSecretFile(
  db: Database,
  input: { organizationId: string; name: string; scopes: readonly string[]; secretFile: string; now: number },
): Promise<InstalledApp> {
  const parsed = installAppSchema.safeParse({ name: input.name, scopes: input.scopes });
  if (!parsed.success) throw new Error(parsed.error.issues.map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`).join("\n"));
  const { name, scopes } = parsed.data;
  const [found] = await db.select({ id: organization.id }).from(organization).where(eq(organization.id, input.organizationId));
  if (!found) throw new Error(`No organization ${input.organizationId}.`);
  const taken = await workingAppNamed(db, input.organizationId, name);
  if (taken) {
    throw new Error(
      `${input.organizationId} already has a working app named "${taken.name}" (${taken.id}). Its secret can't be shown again: rotate or revoke it in Administration > Integrations > Apps, or pick another name.`,
    );
  }
  const file = await newSecretFile(input.secretFile);
  let made;
  try {
    made = await runAsTenant(input.organizationId, () =>
      installApp(db, {
        name,
        scopes,
        createdBy: null,
        now: input.now,
        source: CLI_AUDIT_SOURCE,
        keep: async (secret) => {
          await file.writeFile(`${secret}\n`);
          await file.sync();
        },
      }),
    );
  } catch (error) {
    await file.close().catch(() => {});
    await unlink(input.secretFile).catch(() => {});
    throw error;
  }
  // Committed: the secret is written and synced, so the file stays whatever closing it does.
  await file.close().catch(() => {});
  return made.app;
}
