import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database, DbOrTx } from "@/db/client";
import { allQueries } from "@/db/all-queries";
import { instanceAsset, organizationSettings } from "@/db/schema";
import { recordAudit } from "@/features/audit/server/record";
import { type AuditSource, sourceFields } from "@/features/audit/server/source";
import type { SignupMode } from "@/lib/auth/policy";
import { matchLocale } from "@/lib/i18n/resolve";
import { currentOrganization, organizationCacheKey } from "@/db/tenant";
import { forgetEmbedAllowedOrigins } from "@/lib/tenant/embed-origins";
import { TtlCache } from "@/lib/ttl-cache";
import type { Env } from "@/lib/env";
import { organizationOidcProvider } from "@/features/sso/server/oidc-provider";
import type { ImageMime } from "../assets";
import { changedSettingKeys } from "../changes";
import {
  type AssetKind,
  type CaptchaMode,
  DEFAULT_SETTINGS,
  type OrganizationEnvDefaults,
  type Radius,
  type ResolvedSettings,
  type ThemeChoice,
  withOrganizationChoices,
} from "../defaults";
import type { AccessInput, BrandingInput, EmailInput, PlatformInput, SecurityInput, ThemeInput } from "../schemas";

export type SettingsPatch = Partial<BrandingInput & ThemeInput & EmailInput & PlatformInput & AccessInput & SecurityInput>;

/**
 * Reads the current organization's settings row and asset hashes and applies the defaults.
 * Row-level security shows the connection only its organization's row (ADR-0023). Uncached; see
 * getInstanceSettings.
 * The owner, which row-level security does not limit (`cli`), passes the organization.
 */
export async function loadInstanceSettings(db: DbOrTx, organizationId?: string): Promise<ResolvedSettings> {
  const [[row], assets] = await allQueries(db, [
    () => db.select().from(organizationSettings).where(organizationId === undefined ? undefined : eq(organizationSettings.organizationId, organizationId)),
    () =>
      db
        .select({ kind: instanceAsset.kind, sha256: instanceAsset.sha256, mimeType: instanceAsset.mimeType })
        .from(instanceAsset)
        .where(organizationId === undefined ? undefined : eq(instanceAsset.organizationId, organizationId)),
  ]);
  const d = DEFAULT_SETTINGS;
  return {
    appName: row?.appName ?? d.appName,
    description: row?.description ?? d.description,
    hidePoweredBy: row?.hidePoweredBy ?? d.hidePoweredBy,
    hideSourceLink: row?.hideSourceLink ?? d.hideSourceLink,
    theme: row?.theme ?? d.theme,
    radius: (row?.radius as Radius | null) ?? d.radius,
    defaultTheme: (row?.defaultTheme as ThemeChoice | null) ?? d.defaultTheme,
    emailFooterText: row?.emailFooterText ?? d.emailFooterText,
    emailButtonColor: row?.emailButtonColor ?? d.emailButtonColor,
    signupMode: (row?.signupMode as SignupMode | null) ?? d.signupMode,
    captcha: (row?.captcha as CaptchaMode | null) ?? d.captcha,
    embedAllowedOrigins: row?.embedAllowedOrigins ?? d.embedAllowedOrigins,
    oidcOnly: row?.oidcOnly ?? d.oidcOnly,
    landingHeadline: row?.landingHeadline ?? d.landingHeadline,
    landingBody: row?.landingBody ?? d.landingBody,
    loginMessage: row?.loginMessage ?? d.loginMessage,
    oauthGoogleHidden: row?.oauthGoogleHidden ?? d.oauthGoogleHidden,
    oauthMicrosoftHidden: row?.oauthMicrosoftHidden ?? d.oauthMicrosoftHidden,
    defaultTimeZone: row?.defaultTimeZone ?? d.defaultTimeZone,
    defaultWeekStart: row?.defaultWeekStart ?? d.defaultWeekStart,
    defaultTimeFormat: row?.defaultTimeFormat ?? d.defaultTimeFormat,
    defaultLocale: matchLocale(row?.defaultLocale) ?? d.defaultLocale,
    requireTwoFactor: row?.requireTwoFactor ?? d.requireTwoFactor,
    assets: Object.fromEntries(assets.map((a) => [a.kind, { sha256: a.sha256, mimeType: a.mimeType }])),
  };
}

/**
 * Settings are read on every page render, so each process caches them briefly (the same pattern
 * as the public booking context). Saves clear this process's cache at once; other replicas
 * catch up within the TTL.
 */
export const INSTANCE_SETTINGS_TTL_MS = 15_000;

const globalCaches = globalThis as typeof globalThis & { __meetpadInstanceSettingsCache?: TtlCache<ResolvedSettings> };
const cache = (globalCaches.__meetpadInstanceSettingsCache ??= new TtlCache<ResolvedSettings>(INSTANCE_SETTINGS_TTL_MS, 1000));

/** The current organization's settings (ADR-0023: one cache entry per organization). */
export async function getInstanceSettings(db: Database): Promise<ResolvedSettings> {
  return cache.get(await organizationCacheKey("settings"), () => loadInstanceSettings(db));
}

/**
 * `env` with the current organization's sign-up mode, captcha, embed allow-list, OIDC-only and
 * identity provider in place of the variables, which stay the default for an organization that has
 * not chosen (the provider: for `default` only).
 */
export async function organizationEnv<E extends OrganizationEnvDefaults & Partial<Pick<Env, "oidc" | "ENCRYPTION_KEY" | "ENCRYPTION_KEY_PREVIOUS">>>(db: Database, env: E) {
  // The organization's own identity provider (a row, or OIDC_* for `default`) replaces `oidc`.
  const [settings, oidc] = await Promise.all([getInstanceSettings(db), organizationOidcProvider(db, env)]);
  return withOrganizationChoices({ ...env, oidc }, settings);
}

/**
 * Drops the current organization's cached settings (and the proxy's copy of its embed
 * allow-list) in this process; other organizations' entries stay.
 */
export async function invalidateInstanceSettings(): Promise<void> {
  const organizationId = await currentOrganization();
  cache.forget(await organizationCacheKey(""));
  if (organizationId) forgetEmbedAllowedOrigins(organizationId);
}

/** Drops every organization's cached settings in this process (tests). */
export function resetInstanceSettingsCache(): void {
  cache.clear();
  forgetEmbedAllowedOrigins();
}

/** Who changed the settings and from where, and which part of Administration they saved (ADM-010). */
export type SettingsAudit = { section: string; source?: AuditSource };

const settingsSource = (actorId: string | null, audit?: SettingsAudit): AuditSource => audit?.source ?? { actor: actorId ? { id: actorId } : null };

/**
 * Upserts the current organization's settings row; only the given fields change. The audit log
 * records which keys changed (never their values), in the same transaction; a save that changed
 * nothing records nothing.
 */
export async function updateInstanceSettings(db: Database, patch: SettingsPatch, actorId: string, audit?: SettingsAudit): Promise<void> {
  const values = { ...patch, updatedAt: new Date(), updatedBy: actorId };
  await db.transaction(async (tx) => {
    const [stored] = await tx.select().from(organizationSettings).for("update");
    await tx.insert(organizationSettings).values(values).onConflictDoUpdate({ target: organizationSettings.organizationId, set: values });
    const keys = changedSettingKeys(stored, patch);
    if (keys.length) {
      await recordAudit(tx, {
        action: "instance.settings_changed",
        ...sourceFields(settingsSource(actorId, audit)),
        target: { type: "instance", id: "settings" },
        data: { section: audit?.section ?? "settings", keys },
      });
    }
  });
  await invalidateInstanceSettings();
}

const recordAssetChange = (db: DbOrTx, kind: AssetKind, source?: AuditSource) =>
  recordAudit(db, {
    action: "instance.settings_changed",
    ...sourceFields(source),
    target: { type: "instance", id: "settings" },
    data: { section: "assets", keys: [kind] },
  });

export async function putAsset(db: Database, kind: AssetKind, bytes: Uint8Array, mimeType: ImageMime, source?: AuditSource): Promise<string> {
  const buffer = Buffer.from(bytes);
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const values = { bytes: buffer, mimeType, sha256, sizeBytes: buffer.byteLength, updatedAt: new Date() };
  await db.transaction(async (tx) => {
    await tx.insert(instanceAsset).values({ kind, ...values }).onConflictDoUpdate({ target: [instanceAsset.organizationId, instanceAsset.kind], set: values });
    await recordAssetChange(tx, kind, source);
  });
  await invalidateInstanceSettings();
  return sha256;
}

export async function deleteAsset(db: Database, kind: AssetKind, source?: AuditSource): Promise<void> {
  await db.transaction(async (tx) => {
    const deleted = await tx.delete(instanceAsset).where(eq(instanceAsset.kind, kind)).returning({ kind: instanceAsset.kind });
    if (deleted.length) await recordAssetChange(tx, kind, source);
  });
  await invalidateInstanceSettings();
}

export async function getAsset(db: Database, kind: AssetKind): Promise<{ bytes: Buffer; mimeType: string; sha256: string } | null> {
  const [row] = await db
    .select({ bytes: instanceAsset.bytes, mimeType: instanceAsset.mimeType, sha256: instanceAsset.sha256 })
    .from(instanceAsset)
    .where(eq(instanceAsset.kind, kind));
  return row ?? null;
}
