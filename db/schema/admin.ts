import { sql } from "drizzle-orm";
import { boolean, check, index, jsonb, pgEnum, primaryKey, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { tenantTable } from "./organization";

/**
 * Administration and security (ADM-010 audit log, blocklist, SAML single sign-on, delegation
 * credentials). See ADR-0017 for the audit log and ADR-0020 for SAML and delegation.
 */

/**
 * ADM-010: one row per security-relevant event. Append-only: a trigger in the migration refuses
 * UPDATE and DELETE, so the actor is a snapshot (id and label, no foreign key) that survives the
 * person's deletion. `impersonator_id` is set when an admin acted while impersonating the actor.
 */
export const auditEvent = tenantTable(
  "audit_event",
  {
    id: text("id").primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    /** Dotted action name, e.g. `auth.sign_in`, `user.role_changed`, `app.revoked`. */
    action: text("action").notNull(),
    /** Who did it; null for the system. Not a foreign key (the row outlives the person). */
    actorId: text("actor_id"),
    /** The actor's name and email when it happened. */
    actorLabel: text("actor_label"),
    /** The admin behind an impersonated session, when there was one. */
    impersonatorId: text("impersonator_id"),
    /** What it was done to: `user`, `team`, `booking`, `app`, `blocklist`, `sso_provider`, … */
    targetType: text("target_type"),
    targetId: text("target_id"),
    /** A readable snapshot of the target (a name or an email). */
    targetLabel: text("target_label"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    /** Action-specific detail; never secrets. */
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    index("audit_event_at_idx").on(t.at.desc(), t.id.desc()),
    index("audit_event_action_at_idx").on(t.action, t.at.desc()),
    index("audit_event_actor_at_idx").on(t.actorId, t.at.desc()),
    index("audit_event_target_idx").on(t.targetType, t.targetId),
  ],
);

export type AuditEventRow = typeof auditEvent.$inferSelect;

export const blocklistKind = pgEnum("blocklist_kind", ["email", "domain"]);

/** An email address or a domain that may not book anyone on this server, stored lower case. */
export const blocklistEntry = tenantTable(
  "blocklist_entry",
  {
    id: text("id").primaryKey(),
    kind: blocklistKind("kind").notNull(),
    value: text("value").notNull(),
    /** Shown to admins only, never to the booker. */
    reason: text("reason"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("blocklist_entry_kind_value_uq").on(t.organizationId, t.kind, t.value)],
);

export type BlocklistEntryRow = typeof blocklistEntry.$inferSelect;

/**
 * `@better-auth/sso` providers (SAML 2.0 and OIDC by email domain). Property names follow the
 * plugin's fields; the configs are the plugin's JSON strings.
 */
export const ssoProvider = tenantTable(
  "sso_provider",
  {
    id: text("id").primaryKey(),
    issuer: text("issuer").notNull(),
    oidcConfig: text("oidc_config"),
    samlConfig: text("saml_config"),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    providerId: text("provider_id").notNull(),
    /**
     * The plugin's own `organizationId` (its organization plugin, not used here), mapped in
     * lib/auth/auth.ts so `organization_id` is the tenant column like everywhere else.
     */
    ssoOrganizationId: text("sso_organization_id"),
    /** Email domain(s) this provider signs in, comma-separated as the plugin stores them. */
    domain: text("domain").notNull(),
    /** MeetPad: shown on the sign-in page. */
    name: text("name"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("sso_provider_organization_id_provider_id_key").on(t.organizationId, t.providerId),
    index("sso_provider_domain_idx").on(t.domain),
    // ADR-0023: the plugin would hand a provider's sign-ins to its own organization plugin, which
    // MeetPad doesn't run; the tenant is `organization_id`. Kept for the plugin's schema, always null.
    check("sso_provider_sso_organization_id_unused", sql`${t.ssoOrganizationId} IS NULL`),
  ],
);

/**
 * The OpenID Connect provider an organization signs in through (AUTH-007, ADR-0023): at most one
 * per organization, set by the server's operator (`cli set-oidc-provider`). With no row, the
 * `default` organization uses the OIDC_* environment variables, as before; other organizations
 * have none. `client_secret_sealed` is sealed with the organization in its associated data.
 */
export const oidcProvider = tenantTable(
  "oidc_provider",
  {
    /** The issuer's base URL; discovery is read from `{issuer}/.well-known/openid-configuration`. */
    issuer: text("issuer").notNull(),
    clientId: text("client_id").notNull(),
    clientSecretSealed: text("client_secret_sealed").notNull(),
    /** Button label: "Sign in with {name}". */
    name: text("name").notNull().default("Single sign-on"),
    scopes: text("scopes").array().notNull().default(sql`ARRAY['openid', 'email', 'profile']`),
    /**
     * The identity provider's organization whose people may sign in here (Zitadel's
     * `urn:zitadel:iam:user:resourceowner:id` claim). Null: any account of the provider.
     */
    requiredOrgClaim: text("required_org_claim"),
    /** The operator's lock: sign in through this provider only, whatever the organization chose. */
    oidcOnly: boolean("oidc_only").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [primaryKey({ name: "oidc_provider_pkey", columns: [t.organizationId] })],
);

export type OidcProviderRow = typeof oidcProvider.$inferSelect;

/**
 * An organization's own mail server (ADR-0023), used instead of the server's SMTP_* settings for
 * its email. `settings_sealed` holds host, port, TLS, user, password and From address as JSON,
 * sealed with the organization in its associated data. Set by the operator (`cli set-smtp`).
 */
export const smtpOverride = tenantTable(
  "smtp_override",
  {
    settingsSealed: text("settings_sealed").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [primaryKey({ name: "smtp_override_pkey", columns: [t.organizationId] })],
);

export const delegationProvider = pgEnum("delegation_provider", ["google", "microsoft"]);

/**
 * Domain-wide delegation: one service account (Google Workspace) or app-only registration
 * (Microsoft 365) that reads and writes the calendars of everyone whose email is in `domain`,
 * without each person connecting. `encrypted_payload` holds the key (AES-256-GCM, row id as
 * associated data, like `credential`).
 */
export const delegationCredential = tenantTable(
  "delegation_credential",
  {
    id: text("id").primaryKey(),
    provider: delegationProvider("provider").notNull(),
    /** Lower-case email domain, e.g. `example.com`. */
    domain: text("domain").notNull(),
    /** Not secret: the service account's email or the Microsoft app's client id, for display. */
    clientLabel: text("client_label").notNull(),
    encryptedPayload: text("encrypted_payload").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [uniqueIndex("delegation_credential_provider_domain_uq").on(t.organizationId, t.provider, t.domain), index("delegation_credential_domain_idx").on(t.domain).where(sql`${t.enabled}`)],
);

export type DelegationCredentialRow = typeof delegationCredential.$inferSelect;
