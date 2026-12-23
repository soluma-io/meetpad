import { createHash } from "node:crypto";
import { and, eq, isNotNull, isNull, lte, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { credential, delegationCredential } from "@/db/schema";
import type { Cipher } from "@/lib/crypto/encryption";
import type { Env } from "@/lib/env";
import { DelegatedTokenCache, delegatedCredential, type DelegationKey, delegationKeySchema } from "@/lib/integrations/delegation";
import { DelegationAuthError, IntegrationError, integrationFailure } from "@/lib/integrations/errors";
import { needsRefresh, refreshAccessToken } from "@/lib/integrations/oauth";
import { getProvider, resolveTokenEndpoint } from "@/lib/integrations/registry";
import { createProviderFetch, createSafeFetch } from "@/lib/integrations/safe-fetch";
import type { FetchLike, OAuthCredential, ProviderContext, ProviderDefinition } from "@/lib/integrations/types";
import { errorSummary, logger } from "@/lib/logger";

type CredentialInfo = { userId: string; credentialId: string; provider: ProviderDefinition<unknown>; label: string };

/** Everything the integration layer needs; injectable so tests can fake HTTP. */
export type IntegrationDeps = {
  db: Database;
  cipher: Cipher;
  env: Env;
  /** Provider APIs get a plain timeout fetch; user-supplied URLs (CalDAV, ICS) the SSRF-safe one. */
  fetchFor(provider: ProviderDefinition<unknown>): FetchLike;
  /** Fetch for the own meeting server (INT-016); a plain timeout fetch when unset. */
  meetingServerFetch?: FetchLike;
  /** Called once when a credential turns invalid (INT-012), e.g. to email the owner. */
  onCredentialInvalid(info: CredentialInfo): Promise<void>;
  /** Called once per run of failed reads, when it has lasted UNREADABLE_AFTER_MS, e.g. to email the owner. */
  onCredentialUnreadable?(info: CredentialInfo): Promise<void>;
  now(): number;
  /** Access tokens of delegated connections (INT-020); a process-wide cache when unset. */
  delegatedTokens?: DelegatedTokenCache;
};

const processTokens = new DelegatedTokenCache();

export function defaultFetchFor(env: Env) {
  const safe = createSafeFetch({ allowPrivate: env.ALLOW_PRIVATE_NETWORK_INTEGRATIONS, timeoutMs: 10_000 });
  const api = createProviderFetch(10_000);
  return (provider: ProviderDefinition<unknown>): FetchLike => (provider.auth === "oauth2" ? api : safe);
}

export type CredentialRow = typeof credential.$inferSelect;
export type DelegationRow = typeof delegationCredential.$inferSelect;

/** The sealed payload of a credential reached through a delegation (INT-020): it holds no tokens. */
export const DELEGATED_PAYLOAD = { delegated: true } as const;

/** Why a delegated connection is not used while its delegation is turned off. */
export const DELEGATION_TURNED_OFF = "Your organization turned this calendar connection off.";

export function decryptCredential(cipher: Cipher, row: CredentialRow): unknown {
  if (row.delegationCredentialId) return DELEGATED_PAYLOAD;
  return getProvider(row.provider).credentialSchema.parse(JSON.parse(cipher.decrypt(row.encryptedPayload, row.id)));
}

/** A delegation's key, unsealed (row id as associated data). Server only; never sent to a client. */
export function openDelegationKey(cipher: Cipher, row: DelegationRow): DelegationKey {
  return delegationKeySchema(row.provider).parse(JSON.parse(cipher.decrypt(row.encryptedPayload, row.id)));
}

/** Changes whenever the key is replaced, so cached tokens of an old key are never used. */
export const delegationVersion = (row: Pick<DelegationRow, "encryptedPayload">) => createHash("sha256").update(row.encryptedPayload).digest("hex").slice(0, 16);

/**
 * The token source of a delegated connection: the delegation's key mints a token for the person
 * (the credential's label is their address). A delegation that is off or gone is an `auth` error.
 */
async function delegatedPayload(deps: IntegrationDeps, row: CredentialRow, provider: ProviderDefinition<unknown>): Promise<unknown> {
  const [delegation] = await deps.db.select().from(delegationCredential).where(eq(delegationCredential.id, row.delegationCredentialId ?? ""));
  if (!delegation?.enabled) throw new IntegrationError("auth", DELEGATION_TURNED_OFF);
  return delegatedCredential(
    { fetch: deps.fetchFor(provider), cache: deps.delegatedTokens ?? processTokens, now: deps.now() },
    { id: delegation.id, provider: delegation.provider, version: delegationVersion(delegation) },
    openDelegationKey(deps.cipher, delegation),
    row.label,
  );
}

/**
 * A rejected delegated connection stops being used, but its person is not emailed: they cannot
 * reconnect it. A failure of the delegation itself is also kept on the delegation for the admin.
 */
async function noteDelegatedFailure(deps: IntegrationDeps, row: CredentialRow, error: IntegrationError): Promise<void> {
  const target = error instanceof DelegationAuthError ? error.target : "person";
  await markCredentialInvalid(deps.db, row.id, error.message, deps.now());
  if (target === "delegation" && row.delegationCredentialId) {
    await deps.db.update(delegationCredential).set({ lastError: error.message.slice(0, 500) }).where(eq(delegationCredential.id, row.delegationCredentialId));
  }
  logger.warn("integration.delegated_credential_invalid", { credentialId: row.id, delegationId: row.delegationCredentialId, target });
}

async function writePayload(deps: Pick<IntegrationDeps, "db" | "cipher">, id: string, payload: unknown) {
  await deps.db.update(credential).set({ encryptedPayload: deps.cipher.encrypt(JSON.stringify(payload), id) }).where(eq(credential.id, id));
}

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Per-credential advisory lock for the current transaction: one token refresh or replacement at a time. */
export async function credentialLock(tx: Tx, credentialId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`credential:${credentialId}`}))`);
}

/** Marks a credential invalid; returns true only for the first transition (to notify once). */
export async function markCredentialInvalid(db: Database, id: string, reason: string, now: number): Promise<boolean> {
  const updated = await db
    .update(credential)
    .set({ invalidAt: new Date(now), lastError: reason.slice(0, 500) })
    .where(and(eq(credential.id, id), isNull(credential.invalidAt)))
    .returning({ id: credential.id });
  return updated.length > 0;
}

/**
 * How long every read of a calendar may fail before its owner is told (INT-012). A short outage
 * (a provider's hiccup, a restart) raises nothing; the times still count as busy meanwhile (fail
 * closed, AVL-006), and a team's Availability tab says why at once.
 */
export const UNREADABLE_AFTER_MS = 30 * 60_000;

/** What a credential that works again (reconnected, re-provisioned) is set to: no error, no run of failed reads. */
export const CREDENTIAL_WORKS = { invalidAt: null, lastError: null, unreadableSince: null, unreadableToldAt: null } as const;

/** A read of the credential's calendars worked: a run of failed reads, if any, ends. */
export async function noteReadable(db: Database, id: string): Promise<void> {
  await db.update(credential).set({ unreadableSince: null, unreadableToldAt: null }).where(and(eq(credential.id, id), isNotNull(credential.unreadableSince)));
}

/**
 * A read failed for another reason than a lost sign-in: starts a run of failed reads (or keeps
 * its start), and once it has lasted UNREADABLE_AFTER_MS tells the owner, once per run. Each
 * step is one conditional UPDATE, so reads failing at the same time tell them once: the second
 * claim finds `unreadable_told_at` set. A crash between the claim and the email loses the email,
 * not the state the owner sees in the app; an email that could not be queued is tried again.
 */
export async function noteUnreadable(deps: IntegrationDeps, id: string, now: number): Promise<void> {
  await deps.db.update(credential).set({ unreadableSince: new Date(now) }).where(and(eq(credential.id, id), isNull(credential.unreadableSince)));
  const [claimed] = await deps.db
    .update(credential)
    .set({ unreadableToldAt: new Date(now) })
    .where(
      and(
        eq(credential.id, id),
        isNull(credential.invalidAt),
        // A delegated connection's person cannot fix it (INT-020): they see it, but get no email.
        isNull(credential.delegationCredentialId),
        isNull(credential.unreadableToldAt),
        lte(credential.unreadableSince, new Date(now - UNREADABLE_AFTER_MS)),
      ),
    )
    .returning({ userId: credential.userId, provider: credential.provider, label: credential.label });
  if (!claimed || !deps.onCredentialUnreadable) return;
  logger.warn("integration.credential_unreadable", { credentialId: id, provider: claimed.provider });
  try {
    await deps.onCredentialUnreadable({ userId: claimed.userId, credentialId: id, provider: getProvider(claimed.provider), label: claimed.label });
  } catch (e) {
    logger.error("integration.notify_failed", errorSummary(e));
    // Not sent: the next failed read tries again.
    await deps.db.update(credential).set({ unreadableToldAt: null }).where(and(eq(credential.id, id), eq(credential.unreadableToldAt, new Date(now))));
  }
}

/**
 * Refreshes an OAuth token under a per-credential advisory lock, so concurrent workers never
 * invalidate each other's rotating refresh tokens. Writers that replace a payload from outside
 * (a sign-in, INT-017) take the same lock (`credentialLock`).
 */
async function refreshIfNeeded(deps: IntegrationDeps, row: CredentialRow, provider: ProviderDefinition<unknown>): Promise<unknown> {
  const current = decryptCredential(deps.cipher, row) as OAuthCredential;
  if (provider.auth !== "oauth2" || !needsRefresh(current, deps.now())) return current;
  const client = provider.client?.(deps.env);
  // Resolved before taking the lock: it may need the network (OIDC discovery, INT-017).
  const tokenEndpoint = client ? await resolveTokenEndpoint(provider, deps.env, deps.fetchFor(provider)) : undefined;
  if (!client || !tokenEndpoint) throw new IntegrationError("auth", `${provider.name} is no longer configured on this instance`);
  return deps.db.transaction(async (tx) => {
    await credentialLock(tx, row.id);
    const [fresh] = await tx.select().from(credential).where(eq(credential.id, row.id));
    const latest = decryptCredential(deps.cipher, fresh) as OAuthCredential;
    if (!needsRefresh(latest, deps.now())) return latest; // another worker refreshed meanwhile
    const next = await refreshAccessToken(deps.fetchFor(provider), tokenEndpoint, client, latest, deps.now());
    await tx.update(credential).set({ encryptedPayload: deps.cipher.encrypt(JSON.stringify(next), row.id) }).where(eq(credential.id, row.id));
    return next;
  });
}

/**
 * Runs `fn` with a ready provider context. Auth failures mark the credential invalid and notify
 * the owner once (INT-012); every error is re-thrown as an IntegrationError.
 */
export async function withCredential<T>(
  deps: IntegrationDeps,
  credentialId: string,
  fn: (ctx: ProviderContext<unknown>, provider: ProviderDefinition<unknown>, row: CredentialRow) => Promise<T>,
): Promise<T> {
  const [row] = await deps.db.select().from(credential).where(eq(credential.id, credentialId));
  if (!row) throw new IntegrationError("not_found", "Credential not found");
  const provider = getProvider(row.provider);
  try {
    // Two token sources, one adapter: the person's own OAuth tokens (refreshed), or a delegation's.
    const delegated = row.delegationCredentialId !== null;
    const payload = delegated ? await delegatedPayload(deps, row, provider) : await refreshIfNeeded(deps, row, provider);
    const ctx: ProviderContext<unknown> = {
      credential: payload,
      fetch: deps.fetchFor(provider),
      saveCredential: delegated ? async () => undefined : (next) => writePayload(deps, row.id, next),
      env: deps.env,
    };
    return await fn(ctx, provider, row);
  } catch (error) {
    const normalized = error instanceof IntegrationError ? error : new IntegrationError("transient", `${provider.name} request failed`);
    if (normalized.kind === "auth" && row.delegationCredentialId) await noteDelegatedFailure(deps, row, normalized);
    else if (normalized.kind === "auth" && (await markCredentialInvalid(deps.db, row.id, normalized.message, deps.now()))) {
      logger.warn("integration.credential_invalid", { credentialId: row.id, provider: row.provider, ...integrationFailure(normalized) });
      await deps.onCredentialInvalid({ userId: row.userId, credentialId: row.id, provider, label: row.label }).catch((e) =>
        logger.error("integration.notify_failed", errorSummary(e)),
      );
    }
    throw normalized;
  }
}
