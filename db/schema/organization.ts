import { type BuildExtraConfigColumns, getTableName, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  type PgColumnBuilderBase,
  pgPolicy,
  pgTable,
  type PgTable,
  type PgTableExtraConfigValue,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/**
 * Many organizations in one server (ADR-0023). Every tenant table carries `organization_id`, and
 * row-level security limits each query to the organization in the connection setting
 * `app.organization_id` (set per checkout by db/tenant.ts). Roles that own the tables (migrations,
 * system jobs, and a single-organization server, which connects as the owner) are not subject to it.
 */

/** The organization of the current connection; '' or null when none is set. */
const current = sql`current_setting('app.organization_id', true)`;

/** Server-wide: one row per organization. */
export const organization = pgTable(
  "organization",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * The hosted service's account of the organization (ADR-0023, Stage 5), set through the
     * platform API. `active` serves; `suspended` and `cancelled` keep the data but serve nobody.
     * A server with one organization (no MULTI_TENANT) ignores all of these.
     */
    status: text("status").notNull().default("active"),
    statusChangedAt: timestamp("status_changed_at", { withTimezone: true }),
    /** The control plane's name for the plan; MeetPad only stores it. */
    plan: text("plan"),
    /** Limits from the plan (lib/entitlements.ts). Null: no limit. */
    seatLimit: integer("seat_limit"),
    smsDailyLimit: integer("sms_daily_limit"),
    /** Whether the plan allows custom domains. Null: no limit. */
    customDomains: boolean("custom_domains"),
    /**
     * The offer it is sold under (0.34), one of PLATFORM_BASE_DOMAINS': it picks the base domain of
     * the host it gets when created, and its sender (lib/tenant/offers.ts). Null: the server's
     * default offer. Changing it never moves the hosts it has.
     */
    offer: text("offer"),
    /** The seat count last sent to the control plane (`organization.seats_changed`). */
    reportedSeats: integer("reported_seats"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // Every tenant table cascades from here, and a cascade runs past row-level security, so a role
  // under it may see and touch only its own organization's row.
  (t) => [
    check("organization_status", sql`${t.status} IN ('active', 'suspended', 'cancelled')`),
    check("organization_limits", sql`${t.seatLimit} >= 0 AND ${t.smsDailyLimit} >= 0`),
    check("organization_offer", sql`${t.offer} ~ '^[a-z][a-z0-9-]{0,31}$'`),
    pgPolicy("organization_isolation", {
      as: "permissive",
      for: "all",
      to: "public",
      using: sql`"id" = ${current}`,
      withCheck: sql`"id" = ${current}`,
    }),
  ],
);

/**
 * Server-wide: which organization a host name serves (ADR-0023, Stage 2). `proxy.ts` looks the
 * request's host up here when the server runs several organizations (MULTI_TENANT). Host names
 * are stored lower case, without a port. One host per organization is its primary: its links and
 * its sign-in pages use it. A server with one organization needs no rows.
 */
export const organizationDomain = pgTable(
  "organization_domain",
  {
    host: text("host").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** `subdomain` of the server's own domain, or a `custom` domain the organization brings. */
    kind: text("kind").notNull().default("subdomain"),
    isPrimary: boolean("is_primary").notNull().default(false),
    /** A custom domain serves only once verified; subdomains are set when created. */
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * A custom domain's proof (ADR-0023, Stage 7): the value its owner publishes as the TXT record
     * `_meetpad-challenge.{host}`. Public by nature (it is in DNS), so it is stored as is.
     */
    verificationToken: text("verification_token"),
    /** When the TXT record was last looked up (by an administrator or the re-check job). */
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    /** What that lookup found: `ok`, `missing` (no such record), `mismatch` (another value) or `error` (DNS failed). */
    checkResult: text("check_result"),
    /** A verified domain whose record has been gone since then; it stops serving after the grace period. */
    failingSince: timestamp("failing_since", { withTimezone: true }),
    /**
     * A custom domain not verified: since when (added, or since it lost its verification). The
     * re-check job verifies it within PENDING_TTL_MS of this, and after that another organization
     * may claim the host. Empty for hosts from before 0.33 (then `created_at` counts).
     */
    pendingSince: timestamp("pending_since", { withTimezone: true }),
  },
  (t) => [
    check("organization_domain_kind", sql`${t.kind} IN ('subdomain', 'custom')`),
    check("organization_domain_check_result", sql`${t.checkResult} IN ('ok', 'missing', 'mismatch', 'error')`),
    check("organization_domain_host", sql`${t.host} = lower(${t.host}) AND ${t.host} !~ '[:/]'`),
    uniqueIndex("organization_domain_one_primary_idx").on(t.organizationId).where(sql`${t.isPrimary}`),
    index("organization_domain_organization_idx").on(t.organizationId),
  ],
);

/** The one organization of a server that has not been split; the migration creates it. */
export const DEFAULT_ORGANIZATION_ID = "default";

/** An organization's id (`cli create-organization`): 2 to 63 lower-case letters, digits and dashes. */
export const ORGANIZATION_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/;

/**
 * Default for `organization_id`: the current organization, or `default` when none is set. A
 * single-organization server, which connects as the owner, so writes every row to `default`. For a
 * role under row-level security the policy's check refuses a row written with no organization set.
 */
export const organizationIdDefault = sql`COALESCE(NULLIF(${current}, ''), 'default')`;

/** Rows of the current organization only, for reads and writes alike. */
export function tenantPolicy() {
  return pgPolicy("tenant_isolation", {
    as: "permissive",
    for: "all",
    to: "public",
    using: sql`"organization_id" = ${current}`,
    withCheck: sql`"organization_id" = ${current}`,
  });
}

function organizationIdColumn() {
  return text("organization_id")
    .notNull()
    .default(organizationIdDefault)
    .references(() => organization.id, { onDelete: "cascade" });
}

type OrganizationIdColumn = ReturnType<typeof organizationIdColumn>;

type ReferenceConfig = {
  ref: () => AnyPgColumn;
  actions: { onUpdate?: ForeignKeyAction; onDelete?: ForeignKeyAction };
};
type ForeignKeyAction = "cascade" | "restrict" | "no action" | "set null" | "set default";

const takenFrom = new WeakSet<object>();

/**
 * Drizzle keeps a column's `.references()` here until the table is built. Taking them empties the
 * builder, so a builder shared by two tables would lose its reference in the second: refuse that.
 */
function takeReferences(builder: PgColumnBuilderBase): ReferenceConfig[] {
  const holder = builder as unknown as { foreignKeyConfigs: ReferenceConfig[] };
  const taken = holder.foreignKeyConfigs;
  if (takenFrom.has(builder)) throw new Error("tenantTable: a column with .references() is shared between tables");
  if (taken.length > 0) takenFrom.add(builder);
  holder.foreignKeyConfigs = [];
  return taken;
}

const tenantTables = new WeakSet<PgTable>();

/** Whether `table` was made with `tenantTable`. */
export function isTenantTable(table: PgTable): boolean {
  return tenantTables.has(table);
}

/**
 * `pgTable` for a table that belongs to an organization. It adds:
 *
 * - `organization_id` (see `organizationIdDefault`), referencing `organization`;
 * - a unique key on `(organization_id, id)` when the table has an `id`, which composite keys point at;
 * - the `tenant_isolation` row-level security policy;
 * - and it turns each `.references()` to another tenant table into a composite foreign key on
 *   `(organization_id, column)`. Foreign key checks don't apply row-level security, so a plain key
 *   would let one organization's row point at another's by a known id. The key keeps the name and
 *   actions Drizzle gives the plain one. `ON DELETE SET NULL` clears only the column: the migration
 *   writes it as `SET NULL (column)`, which Drizzle can't express.
 *
 * tests/integration/tenant-catalog.int.test.ts checks the database for all of this.
 */
export function tenantTable<TName extends string, TColumns extends Record<string, PgColumnBuilderBase>>(
  name: TName,
  columns: TColumns,
  extraConfig?: (
    self: BuildExtraConfigColumns<TName, TColumns & { organizationId: OrganizationIdColumn }, "pg">,
  ) => PgTableExtraConfigValue[],
) {
  const references = Object.entries(columns).flatMap(([key, builder]) =>
    takeReferences(builder).map((reference) => ({ key, ...reference })),
  );
  const all = { ...columns, organizationId: organizationIdColumn() };
  const table = pgTable(name, all, (t) => {
    const columnsOf = t as unknown as Record<string, AnyPgColumn>;
    const keys = references.map(({ key, ref, actions }) => {
      const target = ref();
      const targetTable = target.table as PgTable & Record<string, AnyPgColumn>;
      const own = columnsOf[key];
      // The name Drizzle gives the plain key, so the constraint keeps its name.
      const keyName = `${name}_${own.name}_${getTableName(targetTable)}_${target.name}_fk`;
      const built = isTenantTable(targetTable)
        ? foreignKey({
            name: keyName,
            columns: [columnsOf.organizationId, own],
            foreignColumns: [targetTable.organizationId, target],
          })
        : foreignKey({ name: keyName, columns: [own], foreignColumns: [target] });
      if (actions.onDelete) built.onDelete(actions.onDelete);
      if (actions.onUpdate) built.onUpdate(actions.onUpdate);
      return built;
    });
    const idKey = "id" in columns ? [unique(`${name}_organization_id_key`).on(columnsOf.organizationId, columnsOf.id)] : [];
    return [...(extraConfig?.(t) ?? []), ...idKey, ...keys, tenantPolicy()];
  });
  tenantTables.add(table);
  return table;
}
