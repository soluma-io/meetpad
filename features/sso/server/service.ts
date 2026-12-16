import { randomBytes } from "node:crypto";
import type { SAMLConfig } from "@better-auth/sso";
import { asc, count, eq, isNotNull, ne, sql } from "drizzle-orm";
import type { Database, Tx } from "@/db/client";
import { account, ssoProvider } from "@/db/schema";
import { actorLabel, type AuditActor, recordAudit } from "@/features/audit/server/record";
import { allowsIdpInitiated, domainsOverlap, serviceProviderValues } from "@/lib/auth/saml";
import { newId } from "@/lib/ids";
import type { ProviderInput } from "../schemas";
import { type IdpField, type IdpSummary, readIdentityProvider, summarizeConfig } from "./idp-config";
import { splitDomains } from "./lookup";

/**
 * SAML identity providers (AUTH-007, ADR-0020), managed by instance admins only. Rows live in the
 * `@better-auth/sso` plugin's `sso_provider` table; the plugin reads them at sign-in. Its own
 * management endpoints are refused (lib/auth/saml.ts), so this service is the only writer.
 */

export type SsoActor = { id: string; role: string; name?: string | null; email?: string | null; impersonatorId?: string | null };
export type RequestMeta = { ip?: string | null; userAgent?: string | null };

export type SsoErrorCode = "FORBIDDEN" | "NOT_FOUND" | "DUPLICATE" | "DOMAIN_TAKEN" | "INVALID_IDP" | "ENTITY_ID_LOCKED";

export class SsoError extends Error {
  constructor(
    readonly code: SsoErrorCode,
    message: string,
    readonly field?: IdpField | "domains",
  ) {
    super(message);
    this.name = "SsoError";
  }
}

export type SsoProviderView = {
  providerId: string;
  name: string;
  domains: string[];
  createdAt: Date;
  idp: IdpSummary;
  /** How the admin entered the identity provider, and what they entered, for the edit form. */
  source: "metadata" | "manual";
  metadataXml: string;
  certificate: string;
  /** Sign-in may start at the identity provider (its app list), not only on MeetPad's sign-in page. */
  idpInitiated: boolean;
  sp: { entityId: string; acsUrl: string; metadataUrl: string };
};

/** Provider ids are also the last part of the ACS URL: `saml-` and 12 hex digits. */
export const SAML_PROVIDER_ID = /^saml-[a-f0-9]{12}$/;

/**
 * A fresh provider id. The add sheet gets one before saving, so it can show the entity ID and ACS
 * URL the identity provider asks for while the admin sets that side up.
 */
export const newSamlProviderId = (): string => `saml-${randomBytes(6).toString("hex")}`;

/**
 * Serializes every change to which domains an organization's providers claim, so two of its admins
 * can't claim one domain at once. Per organization (ADR-0023): each one claims domains among its
 * own providers only, so another organization's changes never wait on it. The connection's
 * organization is the one row-level security shows.
 */
export const DOMAIN_LOCK = sql`select pg_advisory_xact_lock(hashtext('meetpad:sso-domains:' || coalesce(current_setting('app.organization_id', true), '')))`;

function requireAdmin(actor: SsoActor): void {
  if (actor.role !== "admin" || actor.impersonatorId) throw new SsoError("FORBIDDEN", "Only instance administrators can change single sign-on.");
}

const auditActor = (actor: SsoActor): AuditActor => ({ id: actor.id, label: actorLabel(actor), impersonatorId: actor.impersonatorId ?? null });

function parseConfig(raw: string | null): SAMLConfig | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SAMLConfig;
  } catch {
    return null;
  }
}

function toView(row: typeof ssoProvider.$inferSelect, appUrl: string): SsoProviderView | null {
  const config = parseConfig(row.samlConfig);
  if (!config) return null;
  const cert = config.idpMetadata?.cert ?? config.cert;
  return {
    providerId: row.providerId,
    name: row.name ?? row.providerId,
    domains: splitDomains(row.domain),
    createdAt: row.createdAt,
    idp: summarizeConfig(config),
    source: config.idpMetadata?.metadata ? "metadata" : "manual",
    metadataXml: config.idpMetadata?.metadata ?? "",
    certificate: Array.isArray(cert) ? (cert[0] ?? "") : (cert ?? ""),
    idpInitiated: allowsIdpInitiated(config),
    sp: serviceProviderValues(appUrl, row.providerId),
  };
}

/** Every SAML provider, oldest first. Admins only. */
export async function listSsoProviders(db: Database, actor: SsoActor, appUrl: string): Promise<SsoProviderView[]> {
  requireAdmin(actor);
  const rows = await db.select().from(ssoProvider).where(isNotNull(ssoProvider.samlConfig)).orderBy(asc(ssoProvider.createdAt), asc(ssoProvider.providerId));
  return rows.flatMap((row) => toView(row, appUrl) ?? []);
}

/** Refuses a domain another provider already covers (the same domain, or one inside the other). */
async function assertDomainsFree(tx: Tx, domains: readonly string[], exceptProviderId: string | null): Promise<void> {
  const others = await tx
    .select({ providerId: ssoProvider.providerId, domain: ssoProvider.domain })
    .from(ssoProvider)
    .where(exceptProviderId ? ne(ssoProvider.providerId, exceptProviderId) : undefined);
  for (const domain of domains) {
    if (others.some((other) => splitDomains(other.domain).some((claimed) => domainsOverlap(claimed, domain)))) {
      throw new SsoError("DOMAIN_TAKEN", `Another provider already signs in ${domain}`, "domains");
    }
  }
}

function readIdp(input: ProviderInput, spEntityId: string) {
  const parsed = readIdentityProvider(input, spEntityId);
  if (!parsed.ok) throw new SsoError("INVALID_IDP", parsed.problem.message, parsed.problem.field);
  return parsed;
}

/** Adds a provider, under `options.providerId` when the sheet chose one. Returns its id. */
export async function addSsoProvider(
  db: Database,
  actor: SsoActor,
  input: ProviderInput,
  options: { appUrl: string; now: Date; providerId?: string } & RequestMeta,
): Promise<string> {
  requireAdmin(actor);
  const providerId = options.providerId ?? newSamlProviderId();
  if (!SAML_PROVIDER_ID.test(providerId)) throw new SsoError("NOT_FOUND", "This provider no longer exists.");
  const sp = serviceProviderValues(options.appUrl, providerId);
  const idp = readIdp(input, sp.entityId);
  await db.transaction(async (tx) => {
    await tx.execute(DOMAIN_LOCK);
    if ((await tx.$count(ssoProvider, eq(ssoProvider.providerId, providerId))) > 0) {
      throw new SsoError("DUPLICATE", "This provider has been saved already. Reload the page.");
    }
    await assertDomainsFree(tx, input.domains, null);
    await tx.insert(ssoProvider).values({
      id: newId(),
      providerId,
      issuer: sp.entityId,
      domain: input.domains.join(","),
      samlConfig: JSON.stringify(idp.config),
      name: input.name,
      userId: actor.id,
      createdAt: options.now,
    });
    await recordAudit(tx, {
      action: "sso.provider_added",
      actor: auditActor(actor),
      target: { type: "sso_provider", id: providerId, label: input.name },
      data: { domains: input.domains, idpEntityId: idp.summary.entityId, source: input.source, idpInitiated: input.idpInitiated },
      ip: options.ip,
      userAgent: options.userAgent,
    });
  });
  return providerId;
}

/**
 * Replaces a provider's name, domains and identity provider. The identity provider's entity ID
 * can't change while accounts are linked to the provider: their NameIDs belong to that identity
 * provider, and another one could assert the same values for other people.
 */
export async function updateSsoProvider(
  db: Database,
  actor: SsoActor,
  providerId: string,
  input: ProviderInput,
  options: { appUrl: string } & RequestMeta,
): Promise<void> {
  requireAdmin(actor);
  await db.transaction(async (tx) => {
    await tx.execute(DOMAIN_LOCK);
    const [row] = await tx.select().from(ssoProvider).where(eq(ssoProvider.providerId, providerId)).for("update");
    const current = row ? parseConfig(row.samlConfig) : null;
    if (!row || !current) throw new SsoError("NOT_FOUND", "This provider no longer exists.");
    const idp = readIdp(input, row.issuer);
    const before = summarizeConfig(current);
    if (idp.summary.entityId !== before.entityId) {
      const [{ linked }] = await tx.select({ linked: count() }).from(account).where(eq(account.providerId, providerId));
      if (linked > 0) throw new SsoError("ENTITY_ID_LOCKED", "The entity ID can't change while people sign in through this provider. Add a new provider instead.", input.source === "metadata" ? "metadataXml" : "entityId");
    }
    await assertDomainsFree(tx, input.domains, providerId);
    await tx
      .update(ssoProvider)
      .set({ name: input.name, domain: input.domains.join(","), samlConfig: JSON.stringify(idp.config) })
      .where(eq(ssoProvider.providerId, providerId));
    // The identity provider itself, without the IdP-initiated landing (its own change below).
    const idpOnly = (config: SAMLConfig) => JSON.stringify({ ...config, idpInitiatedCallbackUrl: undefined });
    const changed = [
      row.name !== input.name && "name",
      row.domain !== input.domains.join(",") && "domains",
      idpOnly(current) !== idpOnly(idp.config) && "identityProvider",
      allowsIdpInitiated(current) !== input.idpInitiated && "idpInitiated",
    ].filter(Boolean);
    await recordAudit(tx, {
      action: "sso.provider_updated",
      actor: auditActor(actor),
      target: { type: "sso_provider", id: providerId, label: input.name },
      data: { changed, domains: input.domains, idpEntityId: idp.summary.entityId, idpInitiated: input.idpInitiated },
      ip: options.ip,
      userAgent: options.userAgent,
    });
  });
}

/**
 * Removes a provider and the links between it and accounts (as the plugin's own delete does). The
 * accounts stay; their people sign in another way. Sessions already open are not ended.
 */
export async function removeSsoProvider(db: Database, actor: SsoActor, providerId: string, options: RequestMeta = {}): Promise<void> {
  requireAdmin(actor);
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(ssoProvider).where(eq(ssoProvider.providerId, providerId)).for("update");
    if (!row) throw new SsoError("NOT_FOUND", "This provider no longer exists.");
    const unlinked = await tx.delete(account).where(eq(account.providerId, providerId)).returning({ id: account.id });
    await tx.delete(ssoProvider).where(eq(ssoProvider.providerId, providerId));
    await recordAudit(tx, {
      action: "sso.provider_removed",
      actor: auditActor(actor),
      target: { type: "sso_provider", id: providerId, label: row.name },
      data: { domains: splitDomains(row.domain), unlinkedAccounts: unlinked.length },
      ip: options.ip,
      userAgent: options.userAgent,
    });
  });
}
