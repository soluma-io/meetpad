/**
 * Operator CLI (`node cli.js <command>` in the image, `npm run db:migrate` locally).
 */
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { fromDrizzle, type PgBoss } from "pg-boss";
import { Pool } from "pg";
import { createDatabase, type Database, ownerDatabaseUrl } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { organization, user } from "@/db/schema";
import { DEFAULT_ORGANIZATION_ID, ORGANIZATION_ID_PATTERN } from "@/db/schema/organization";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { z } from "zod";
import { resetTwoFactorByEmail } from "@/features/account/server/two-factor";
import { addMember } from "@/features/admin-users/server/add-member";
import { createAppWithSecretFile, parseScopeList, scopesOfApp } from "@/features/apps/server/operator";
import { API_SCOPES } from "@/lib/api/keys";
import {
  addOrganizationDomain,
  getOrganization,
  type Limits,
  organizationIdFor,
  listOrganizations,
  ORGANIZATION_STATUSES,
  type OrganizationPatch,
  type OrganizationStatus,
  organizationUsage,
  periodFromQuery,
  type PlatformDeps,
  provisionOrganization,
  updateOrganization,
} from "@/features/platform/server/organizations";
import { ORG_CLAIM, removeOidcProvider, saveOidcProvider } from "@/features/sso/server/oidc-provider";
import { removeSmtpOverride, saveSmtpOverride } from "@/features/mail/server/smtp-override";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { rotateKeys } from "@/lib/crypto/rotate";
import { EnvValidationError, getEnv } from "@/lib/env";
import { startBoss } from "@/lib/jobs/boss";
import { enqueueWith } from "@/lib/jobs/enqueue";
import { appRoleGrants } from "@/lib/tenant/app-role";
import { challengeName, resolverTxtLookup } from "@/lib/tenant/dns";
import { baseDomainFor, chooseOffer } from "@/lib/tenant/offers";
import { setPrimaryDomain, verifyCustomDomain } from "@/features/domains/server/service";
import { billAfterAdding } from "@/features/billing/server/seat-note";

/**
 * Every command connects as the owner (DATABASE_OWNER_URL, else DATABASE_URL): they do work across
 * organizations or set up the database. Row-level security does not limit the owner, so commands
 * about one account name its organization (`--organization`, default `default`) and filter by it;
 * the connection is stamped with it as well, so rows they write (the audit log) belong to it.
 */
async function withDb(fn: (db: Database) => Promise<void>, { tenant = false } = {}) {
  // `tenant`: a connection stamped with `runAsTenant`'s organization, so rows it writes are that organization's.
  const { db, pool } = tenant ? createTenantDatabase(ownerDatabaseUrl(getEnv()), 2) : createDatabase(ownerDatabaseUrl(getEnv()), 2);
  try {
    await fn(db);
  } finally {
    await pool.end();
  }
}

/** The organization a command names by its slug or id; refused when there is none. */
async function organizationNamed(db: Database, slugOrId: string): Promise<string> {
  const id = await organizationIdFor(db, slugOrId);
  if (!id) throw new Error(`No organization ${slugOrId}.`);
  return id;
}

async function inOrganization(fn: (db: Database, organizationId: string) => Promise<void>, organizationId = option("--organization") ?? DEFAULT_ORGANIZATION_ID) {
  const { db, pool } = createTenantDatabase(ownerDatabaseUrl(getEnv()), 2);
  try {
    const [found] = await db.select({ id: organization.id }).from(organization).where(eq(organization.id, organizationId));
    if (!found) throw new Error(`No organization ${organizationId}.`);
    await runAsTenant(organizationId, () => fn(db, organizationId));
  } finally {
    await pool.end();
  }
}

/** `--name value` from the command line; a valued option given without its value is refused. */
function option(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  if (at <= 2) return undefined;
  const value = process.argv[at + 1]?.trim();
  if (!value || (value.startsWith("--") && VALUED_OPTIONS.has(name))) throw new Error(`${name} needs a value.`);
  return value;
}

/** Options followed by a value; any other `--flag` stands alone. */
const VALUED_OPTIONS = new Set([
  "--organization",
  "--admin-email",
  "--offer",
  "--plan",
  "--seat-limit",
  "--sms-daily-limit",
  "--custom-domains",
  "--host",
  "--name",
  "--slug",
  "--status",
  "--from",
  "--to",
  "--issuer",
  "--client-id",
  "--secret-env",
  "--scopes",
  "--required-org",
  "--port",
  "--user",
  "--password-env",
  "--like",
  "--secret-file",
  "--role",
]);

/** A limit option: a whole number, `none` for no limit (null), or unset (undefined). */
function limitOption(name: string): number | null | undefined {
  const value = option(name);
  if (value === undefined) return undefined;
  if (value === "none") return null;
  if (!/^\d{1,7}$/.test(value)) throw new Error(`${name} takes a whole number or "none".`);
  return Number(value);
}

/** `--custom-domains yes|no|none`: allowed, not allowed, or no limit (null). */
function customDomainsOption(): boolean | null | undefined {
  const value = option("--custom-domains");
  if (value === undefined) return undefined;
  if (value === "yes") return true;
  if (value === "no") return false;
  if (value === "none") return null;
  throw new Error('--custom-domains takes "yes", "no" or "none".');
}

/** The plan and limit options shared by create-organization and update-organization; unset ones left out. */
function limitOptions(): Limits {
  const plan = option("--plan");
  const limits: Limits = {
    plan: plan === undefined ? undefined : plan === "none" ? null : plan,
    seatLimit: limitOption("--seat-limit"),
    smsDailyLimit: limitOption("--sms-daily-limit"),
    customDomains: customDomainsOption(),
  };
  return Object.fromEntries(Object.entries(limits).filter(([, value]) => value !== undefined)) as Limits;
}

/**
 * The platform service's dependencies for one command: its jobs (the invitation email, the control
 * plane's events) go through a pg-boss producer of its own, inside the service's transaction.
 */
async function withPlatform(fn: (db: Database, deps: PlatformDeps) => Promise<void>, { tenant = false } = {}) {
  const env = getEnv();
  let boss: PgBoss | undefined;
  try {
    await withDb(async (db) => {
      const deps: PlatformDeps = {
        env,
        cipher: (organizationId) => cipherFromEnv(env).forOrganization(organizationId),
        enqueue: async (tx, key, payload, options) => {
          boss ??= await startBoss(ownerDatabaseUrl(env), "producer");
          await enqueueWith(boss, key, payload, { ...options, db: fromDrizzle(tx, sql) });
        },
      };
      await fn(db, deps);
    }, { tenant });
  } finally {
    await boss?.stop({ graceful: true, close: true });
  }
}

/** A failed validation as one line per problem. */
function describeInvalid(error: unknown): unknown {
  return error instanceof z.ZodError ? new Error(error.issues.map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`).join("\n")) : error;
}

/** The command's positional arguments (after its name, without `--options` and their values). */
function positional(): string[] {
  const args = process.argv.slice(3);
  return args.filter((arg, i) => !arg.startsWith("--") && !VALUED_OPTIONS.has(args[i - 1] ?? ""));
}

const COMMANDS: Record<string, { help: string; run: () => Promise<void> }> = {
  migrate: {
    help: "Apply pending database migrations (safe to run concurrently).",
    run: async () => {
      const pool = new Pool({ connectionString: ownerDatabaseUrl(getEnv()), max: 1 });
      try {
        await runMigrations(pool, process.env.MIGRATIONS_DIR ?? path.join(process.cwd(), "db", "migrations"));
        process.stdout.write("Migrations applied.\n");
      } finally {
        await pool.end();
      }
    },
  },
  "rotate-keys": {
    help: "Re-encrypt stored secrets with ENCRYPTION_KEY (set the old key as ENCRYPTION_KEY_PREVIOUS), and bind values sealed before 0.30 to their organization.",
    run: () =>
      withDb(async (db) => {
        const env = getEnv();
        // Without a previous key it only binds values sealed before 0.30 to their organization (ADR-0023).
        const report = await rotateKeys(db, cipherFromEnv(env));
        let failed = 0;
        for (const [table, r] of Object.entries(report)) {
          process.stdout.write(`${table.padEnd(21)} ${r.reencrypted} of ${r.checked} re-encrypted${r.failed.length ? `, ${r.failed.length} unreadable: ${r.failed.join(", ")}` : ""}\n`);
          failed += r.failed.length;
        }
        if (failed) {
          throw new Error(`${failed} value(s) could not be decrypted with either key. Keep ENCRYPTION_KEY_PREVIOUS until they are fixed or removed.`);
        }
        process.stdout.write(env.ENCRYPTION_KEY_PREVIOUS ? "Done. Remove ENCRYPTION_KEY_PREVIOUS once queued jobs have drained (a few minutes).\n" : "Done.\n");
      }),
  },
  "create-admin": {
    help: "create-admin <email> [--organization <id>]: make an existing account an administrator of its organization.",
    run: () =>
      inOrganization(async (db, organizationId) => {
        const email = positional()[0]?.toLowerCase();
        if (!email) throw new Error("Usage: cli create-admin <email> [--organization <id>]");
        const updated = await db
          .update(user)
          .set({ role: "admin" })
          .where(and(eq(user.organizationId, organizationId), eq(sql`lower(${user.email})`, email)))
          .returning({ id: user.id });
        if (!updated.length) throw new Error(`No account with the email ${email}. Sign up first, then run this again.`);
        process.stdout.write(`${email} is now an administrator.\n`);
      }),
  },
  "reset-two-factor": {
    help: "reset-two-factor <email> [--organization <id>]: turn two-factor sign-in off for an account that lost its app and backup codes (signs it out everywhere).",
    run: () =>
      inOrganization(async (db, organizationId) => {
        const email = positional()[0]?.toLowerCase();
        if (!email) throw new Error("Usage: cli reset-two-factor <email> [--organization <id>]");
        if (!(await resetTwoFactorByEmail(db, email, organizationId))) throw new Error(`No account with the email ${email}.`);
        process.stdout.write(`Two-factor sign-in is off for ${email}, and it is signed out everywhere. They can sign in with their password and set it up again.\n`);
      }),
  },
  "grant-app-role": {
    help: "grant-app-role <role>: give an existing database role the rights of the app role (MULTI_TENANT=true). Run after migrate.",
    run: () =>
      withDb(async (db) => {
        const role = positional()[0];
        if (!role) throw new Error("Usage: cli grant-app-role <role>");
        const owner = ((await db.execute(sql`SELECT current_user AS name`)).rows[0] as { name: string }).name;
        for (const statement of appRoleGrants(role, owner)) await db.execute(sql.raw(statement));
        process.stdout.write(`${role} has the app role's rights. Use it in DATABASE_URL, and ${owner} in DATABASE_OWNER_URL.\n`);
      }),
  },
  "create-organization": {
    help:
      "create-organization <id> <name> [--offer <offer>] [--admin-email <email> [--host <host>] [--plan <plan>] [--seat-limit <n>] [--sms-daily-limit <n>] [--custom-domains yes|no]]: add an organization to the server (MULTI_TENANT=true), sold under an offer of PLATFORM_BASE_DOMAINS (default PLATFORM_DEFAULT_OFFER). With --admin-email, as the platform API does: its primary host ({id}.{the offer's base domain} unless --host), sign-ups by invitation only, and an emailed invitation for its first administrator. Without, only the organization: then add-domain.",
    run: async () => {
      const [id, ...words] = positional();
      const name = words.join(" ").trim();
      if (!id || !name) throw new Error("Usage: cli create-organization <id> <name> [--admin-email <email> ...]");
      if (!ORGANIZATION_ID_PATTERN.test(id)) throw new Error("The id is 2 to 63 lower-case letters, digits and dashes.");
      const firstAdminEmail = option("--admin-email");
      const env = getEnv();
      const chosen = chooseOffer(env.platform, option("--offer"));
      if ("error" in chosen) throw new Error(chosen.error);
      if (!firstAdminEmail) {
        await withDb(async (db) => {
          await db.insert(organization).values({ id, slug: id, name, offer: chosen.offer, ...limitOptions() });
        });
        const base = baseDomainFor(env.platform, chosen.offer);
        process.stdout.write(`Organization ${id} created${chosen.offer ? ` (offer ${chosen.offer})` : ""}. Give it a host with add-domain${base ? ` (${id}.${base})` : ""}.\n`);
        return;
      }
      await withPlatform(async (db, deps) => {
        const created = await provisionOrganization(db, { slug: id, name, firstAdminEmail, offer: chosen.offer, host: option("--host"), ...limitOptions() }, deps);
        process.stdout.write(`Organization ${created.id} created on ${created.primaryHost}${created.offer ? ` (offer ${created.offer})` : ""}. Its first administrator has an invitation by email.\n`);
      });
    },
  },
  "update-organization": {
    help:
      "update-organization <id> [--name <name>] [--slug <slug>] [--offer <offer>|none] [--plan <plan>|none] [--seat-limit <n>|none] [--sms-daily-limit <n>|none] [--custom-domains yes|no|none] [--status active|suspended|cancelled]: change an organization's name, slug (2 to 63 lower-case letters, digits and dashes; its id stays), offer (none: the default offer), plan, limits or status. A new offer keeps the organization's hosts: serve it on the offer's base domain with add-domain {slug}.{base domain} {id} --primary. Running servers pick up a status change within a minute.",
    run: async () => {
      const [id] = positional();
      if (!id) throw new Error("Usage: cli update-organization <id> [--name ...] [--slug ...] [--plan ...] [--seat-limit ...] [--status ...]");
      const status = option("--status");
      if (status !== undefined && !ORGANIZATION_STATUSES.includes(status as OrganizationStatus)) {
        throw new Error(`--status takes one of ${ORGANIZATION_STATUSES.join(", ")}.`);
      }
      const name = option("--name");
      const slug = option("--slug");
      const offer = option("--offer");
      const patch: OrganizationPatch = {
        ...limitOptions(),
        ...(name !== undefined && { name }),
        ...(slug !== undefined && { slug }),
        ...(offer !== undefined && { offer: offer === "none" ? null : offer }),
        ...(status !== undefined && { status: status as OrganizationStatus }),
      };
      if (Object.keys(patch).length === 0) throw new Error("Nothing to change: give at least one option.");
      await withPlatform(async (db, deps) => {
        const { view, previousStatus } = await updateOrganization(db, id, patch, deps);
        const statusNote = view.status !== previousStatus ? ` Status ${previousStatus} -> ${view.status}; servers pick it up within a minute.` : "";
        const wanted = view.baseDomain ? `${view.slug}.${view.baseDomain}` : null;
        const offerNote =
          patch.offer !== undefined && wanted && !view.hosts.includes(wanted)
            ? ` Its hosts stay (${view.hosts.join(", ") || "none"}); to serve it on ${wanted}: add-domain ${wanted} ${id} --primary.`
            : "";
        process.stdout.write(`Organization ${id} updated.${statusNote}${offerNote}\n`);
      });
    },
  },
  "list-organizations": {
    help: "list-organizations [<id>]: every organization (or one) as the platform API shows it, with its offer, base domain and hosts, as JSON.",
    run: () =>
      withDb(async (db) => {
        const [id] = positional();
        const offers = getEnv().platform;
        const views = id ? [await getOrganization(db, id, offers)] : await listOrganizations(db, offers);
        if (views[0] === null) throw new Error(`No organization ${id}.`);
        process.stdout.write(`${JSON.stringify(id ? views[0] : views, null, 2)}\n`);
      }),
  },
  "organization-usage": {
    help: "organization-usage <id> [--from <ISO date> --to <ISO date>]: seats in use and bookings made in the period (default: this month, UTC), as JSON.",
    run: () =>
      withDb(async (db) => {
        const [id] = positional();
        if (!id) throw new Error("Usage: cli organization-usage <id> [--from <ISO date> --to <ISO date>]");
        const period = periodFromQuery(option("--from"), option("--to"), Date.now());
        if (typeof period === "string") throw new Error(period);
        process.stdout.write(`${JSON.stringify(await organizationUsage(db, id, period), null, 2)}\n`);
      }),
  },
  "add-domain": {
    help: "add-domain <host> <organization> [--primary] [--custom]: serve an organization on a host (MULTI_TENANT=true). --custom: the organization's own domain, which its plan must allow.",
    run: () =>
      withDb(async (db) => {
        const [host, organizationId] = positional();
        if (!host || !organizationId) throw new Error("Usage: cli add-domain <host> <organization> [--primary] [--custom]");
        const primary = process.argv.includes("--primary");
        const kind = process.argv.includes("--custom") ? "custom" : "subdomain";
        const { verificationToken } = await addOrganizationDomain(db, { host, organizationId, primary, kind });
        if (verificationToken) {
          process.stdout.write(
            `${host.toLowerCase()} added for ${organizationId}, not verified yet. Publish the TXT record\n  ${challengeName(host.toLowerCase())}  TXT  ${verificationToken}\nthen run verify-domain (the hourly re-check also verifies it once the record shows).\n`,
          );
          return;
        }
        process.stdout.write(`${host.toLowerCase()} now serves ${organizationId}${primary ? " (its primary host)" : ""}. Servers pick it up within a minute.\n`);
      }),
  },
  "verify-domain": {
    help: "verify-domain <host> <organization> [--primary]: look a custom domain's TXT record (_meetpad-challenge.<host>) up now; found, the domain serves the organization. --primary: then make it the organization's primary domain (its links use it).",
    run: () =>
      withDb(async (db) => {
        const [host, organizationId] = positional();
        if (!host || !organizationId) throw new Error("Usage: cli verify-domain <host> <organization> [--primary]");
        const who = { actor: null, ip: null, userAgent: "cli" };
        const { result, domain } = await verifyCustomDomain(db, { organizationId, host, lookup: resolverTxtLookup(getEnv().DOMAIN_DNS_SERVERS), ...who });
        if (!domain.serving) throw new Error(`${domain.host} is not verified: the TXT record ${challengeName(domain.host)} ${result === "error" ? "could not be looked up" : result === "mismatch" ? "holds another value" : "was not found"}; it must be ${domain.token}.`);
        if (process.argv.includes("--primary")) await setPrimaryDomain(db, { organizationId, host: domain.host, ...who });
        process.stdout.write(`${domain.host} is verified and serves ${organizationId}${process.argv.includes("--primary") ? " as its primary domain" : ""}. Servers pick it up within a minute.\n`);
      }),
  },
  "create-app": {
    help: `create-app <organization> <name> (--scopes <list> | --like <organization>/<app name>) --secret-file <path>: install an app for an organization (its slug or id), as Administration > Integrations > Apps does, e.g. the webmail's: create-app runwild "Soluma Mail" --like "default/Soluma Mail" --secret-file ./runwild-mail.secret. --scopes: scope names separated by commas (${API_SCOPES.join(", ")}). --like: the scopes of that organization's working app of that name. The secret is written to <path>, a new file readable by its owner only (an existing file is refused), and never printed. A working app of the same name there is refused: its secret can't be shown again.`,
    run: () =>
      withDb(
        async (db) => {
          const usage = 'Usage: cli create-app <organization> <name> (--scopes <list> | --like <organization>/<app name>) --secret-file <path>';
          const [ref, ...words] = positional();
          const name = words.join(" ").trim();
          const secretFile = option("--secret-file");
          const like = option("--like");
          const scopeList = option("--scopes");
          if (!ref || !name || !secretFile) throw new Error(usage);
          if (Boolean(like) === Boolean(scopeList)) throw new Error(`Give the scopes with --scopes or --like, one of them.\n${usage}`);
          const organizationId = await organizationNamed(db, ref);
          const scopes = like ? await scopesOfApp(db, like) : parseScopeList(scopeList!);
          const made = await createAppWithSecretFile(db, { organizationId, name, scopes, secretFile, now: Date.now() });
          process.stdout.write(
            `App "${made.name}" created for ${organizationId} (id ${made.id}) with the scopes ${made.scopes.join(", ")}.\nIts secret is in ${secretFile} (readable by you only) and nowhere else: enter it in the app's settings (the webmail: Meet's admin setting App secret), then delete the file. It works on ${organizationId}'s hosts only.\n`,
          );
        },
        { tenant: true },
      ),
  },
  "add-member": {
    help: "add-member <organization> <email> [--role member|admin] [--name <name>] [--invite]: add a person to an organization (its slug or id) as an active member with a verified address, the account an accepted invitation makes; they sign in on the organization's host with an email link or its identity provider. An address with a working account there is left as it is. No email is sent unless --invite: then the invitation email, with a link to the organization's sign-in page.",
    run: () =>
      withPlatform(
        async (db, deps) => {
          const [ref, rawEmail] = positional();
          if (!ref || !rawEmail) throw new Error("Usage: cli add-member <organization> <email> [--role member|admin] [--name <name>] [--invite]");
          const roleOption = option("--role") ?? "member";
          if (roleOption !== "member" && roleOption !== "admin") throw new Error('--role takes "member" or "admin".');
          const role = roleOption === "admin" ? "admin" : "user";
          const organizationId = await organizationNamed(db, ref);
          const env = getEnv();
          const result = await addMember(db, organizationId, { email: rawEmail, role, name: option("--name"), invite: process.argv.includes("--invite") }, { env, enqueue: deps.enqueue });
          const email = rawEmail.trim().toLowerCase();
          const as = (r: string) => (r === "admin" ? "an administrator" : "a member");
          if (result.status === "exists") {
            const promote = role === "admin" && result.role !== "admin" ? ` To make them an administrator: create-admin ${email} --organization ${organizationId}.` : "";
            process.stdout.write(`${email} is already a member of ${organizationId} (${as(result.role)}); nothing changed.${promote}\n`);
            return;
          }
          const mail = result.invited ? "The invitation email is queued." : "No email was sent.";
          process.stdout.write(`${email} is now a member of ${organizationId}, as ${as(result.role)}, active with a verified address. ${mail}\n`);
          // The account is in use at once: say what that did to the organization's bill, where it did anything.
          const bill = await billAfterAdding(db, organizationId, env);
          if (bill) process.stdout.write(`${bill}\n`);
        },
        { tenant: true },
      ),
  },
  "set-oidc-provider": {
    help: `set-oidc-provider --issuer <url> --client-id <id> --secret-env <VAR> [--name <label>] [--scopes "openid email profile"] [--required-org <id>] [--oidc-only] [--organization <id>]: the identity provider an organization signs in through. The secret is read from the named environment variable. --required-org admits only that organization of the provider (${ORG_CLAIM}).`,
    run: () =>
      inOrganization(async (db, organizationId) => {
        const issuer = option("--issuer");
        const clientId = option("--client-id");
        const secretEnv = option("--secret-env");
        if (!issuer || !clientId || !secretEnv) throw new Error("Usage: cli set-oidc-provider --issuer <url> --client-id <id> --secret-env <VAR> [--organization <id>]");
        const clientSecret = process.env[secretEnv];
        if (!clientSecret) throw new Error(`The environment variable ${secretEnv} is empty.`);
        await saveOidcProvider(db, getEnv(), organizationId, {
          issuer,
          clientId,
          clientSecret,
          name: option("--name"),
          scopes: option("--scopes")?.split(/\s+/).filter(Boolean),
          requiredOrgClaim: option("--required-org") ?? null,
          oidcOnly: process.argv.includes("--oidc-only"),
        });
        process.stdout.write(`${organizationId} signs in through ${issuer}. Register https://<each of its hosts>/api/auth/callback/oidc as a redirect URI at the provider. Servers pick it up within a minute.\n`);
      }),
  },
  "remove-oidc-provider": {
    help: "remove-oidc-provider [--organization <id>]: remove an organization's identity provider (default falls back to OIDC_*).",
    run: () =>
      inOrganization(async (db, organizationId) => {
        const removed = await removeOidcProvider(db, organizationId);
        process.stdout.write(removed ? `${organizationId}'s identity provider is removed. Servers drop it within a minute.\n` : `${organizationId} has no identity provider row.\n`);
      }),
  },
  "set-smtp": {
    help: "set-smtp <organization> --host <host> --port <port> [--secure] [--user <user> --password-env <VAR>] --from <address>: send an organization's email through its own SMTP server (MULTI_TENANT=true). The password is read from the environment variable VAR.",
    run: async () => {
      const usage = "Usage: cli set-smtp <organization> --host <host> --port <port> [--secure] [--user <user> --password-env <VAR>] --from <address>";
      const organizationId = positional()[0];
      if (!organizationId) throw new Error(usage);
      if (!getEnv().MULTI_TENANT) throw new Error("set-smtp is for a server with several organizations (MULTI_TENANT=true). A server with one sends through SMTP_*.");
      const user = option("--user");
      const passwordVar = option("--password-env");
      if (user && !passwordVar) throw new Error(`--user needs --password-env <VAR>, the environment variable that holds the password.\n${usage}`);
      const password = passwordVar ? process.env[passwordVar] : undefined;
      if (passwordVar && !password) throw new Error(`The environment variable ${passwordVar} is not set.`);
      await inOrganization(async (db) => {
        const input = { host: option("--host") ?? "", port: option("--port") ?? "", secure: process.argv.includes("--secure"), user, password, from: option("--from") ?? "" };
        let saved;
        try {
          saved = await saveSmtpOverride(db, cipherFromEnv(getEnv()), organizationId, input);
        } catch (error) {
          throw describeInvalid(error);
        }
        process.stdout.write(`${organizationId} now sends email through ${saved.host}:${saved.port} from ${saved.from}. Workers pick it up within a minute.\n`);
      }, organizationId);
    },
  },
  "remove-smtp": {
    help: "remove-smtp <organization>: send an organization's email through the server's SMTP_* again.",
    run: async () => {
      const organizationId = positional()[0];
      if (!organizationId) throw new Error("Usage: cli remove-smtp <organization>");
      await inOrganization(async (db) => {
        const removed = await removeSmtpOverride(db, organizationId);
        process.stdout.write(removed ? `${organizationId} sends email through the server's SMTP again. Workers pick it up within a minute.\n` : `${organizationId} had no SMTP server of its own.\n`);
      }, organizationId);
    },
  },
};

async function main() {
  const name = process.argv[2];
  const command = name ? COMMANDS[name] : undefined;
  if (!command) {
    const list = Object.entries(COMMANDS).map(([n, c]) => `  ${n.padEnd(20)} ${c.help}`).join("\n");
    process.stdout.write(`Usage: cli <command>\n\nCommands:\n${list}\n`);
    process.exit(name ? 1 : 0);
  }
  await command.run();
}

main().catch((error) => {
  process.stderr.write(`${error instanceof EnvValidationError ? error.message : String(error)}\n`);
  process.exit(1);
});
