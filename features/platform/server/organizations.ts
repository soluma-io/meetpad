import { and, asc, count, eq, gte, isNotNull, lt, ne, or, sql } from "drizzle-orm";
import type { Database, Tx } from "@/db/client";
import { account, booking, hostedAccount, instanceInvitation, organization, organizationDomain, organizationSettings } from "@/db/schema";
import { ORGANIZATION_ID_PATTERN } from "@/db/schema/organization";
import { runAsTenant } from "@/db/tenant";
import { insertMember } from "@/features/admin-users/server/add-member";
import { instanceInvitationEmail, INSTANCE_INVITATION_TTL_MS } from "@/features/admin-users/server/invitations";
import { recordAudit } from "@/features/audit/server/record";
import { newVerificationToken, withdrawCustomDomains } from "@/features/domains/server/service";
import { recordFunnel } from "@/features/hosted/server/funnel";
import { resolveOidcOnly } from "@/features/instance/defaults";
import { loadOidcProvider } from "@/features/sso/server/oidc-provider";
import type { Cipher } from "@/lib/crypto/encryption";
import { assertCustomDomainAllowed, usedSeats } from "@/lib/entitlements";
import type { Env } from "@/lib/env";
import { newId } from "@/lib/ids";
import { sealEmail, type QueueKey, type QueuePayload } from "@/lib/jobs/queues";
import { normalizeHost, originForHost } from "@/lib/tenant/domains";
import { selfServe } from "@/lib/tenant/front-door";
import { baseDomainFor, chooseOffer, type PlatformOffers } from "@/lib/tenant/offers";

/**
 * Organizations as the hosted service's control plane sees them (ADR-0023, Stage 5): created,
 * changed, suspended and measured through the platform API (`/api/platform/v1`) and the CLI. Every
 * function here runs on the owner's connection, which row-level security does not limit, and names
 * the organization explicitly.
 */

export const ORGANIZATION_STATUSES = ["active", "suspended", "cancelled"] as const;
export type OrganizationStatus = (typeof ORGANIZATION_STATUSES)[number];

/** Not `active`: the organization's data is kept, but it serves nobody. */
export const isServing = (status: string): boolean => status === "active";

export type OrganizationView = {
  id: string;
  slug: string;
  name: string;
  status: OrganizationStatus;
  statusChangedAt: string | null;
  plan: string | null;
  /** The offer it is sold under (null: the server's default), and that offer's base domain. */
  offer: string | null;
  baseDomain: string | null;
  seatLimit: number | null;
  smsDailyLimit: number | null;
  customDomains: boolean | null;
  primaryHost: string | null;
  hosts: string[];
  createdAt: string;
  updatedAt: string;
};

/** Queues a job inside the caller's transaction, as the organization the caller works as. */
export type TxEnqueue = <K extends QueueKey>(tx: Tx, key: K, payload: QueuePayload<K>, options?: { id?: string }) => Promise<void>;

export type PlatformDeps = {
  env: Pick<Env, "APP_URL" | "OIDC_ONLY" | "oidc" | "platform" | "PLATFORM_EVENTS_URL"> & Partial<Pick<Env, "DEFAULT_LOCALE" | "selfServe">>;
  /** Seals the first admin's invitation email, bound to the new organization. */
  cipher: (organizationId: string) => Cipher;
  enqueue: TxEnqueue;
  now?: () => number;
  /** Runs inside the transaction once everything is there: what must be true together with the organization. */
  within?: (tx: Tx) => Promise<void>;
};

export class PlatformError extends Error {
  constructor(
    readonly code: "invalid" | "not_found" | "conflict" | "entitlement",
    message: string,
  ) {
    super(message);
    this.name = "PlatformError";
  }
}

const iso = (value: Date | null) => (value ? value.toISOString() : null);

async function viewOf(db: Database | Tx, id: string, offers: PlatformOffers): Promise<OrganizationView | null> {
  const [row] = await db.select().from(organization).where(eq(organization.id, id));
  if (!row) return null;
  const domains = await db
    .select({ host: organizationDomain.host, isPrimary: organizationDomain.isPrimary })
    .from(organizationDomain)
    // The hosts that serve: custom domains once verified (Stage 7).
    .where(and(eq(organizationDomain.organizationId, id), or(eq(organizationDomain.kind, "subdomain"), isNotNull(organizationDomain.verifiedAt))))
    .orderBy(sql`${organizationDomain.isPrimary} DESC`, asc(organizationDomain.createdAt), asc(organizationDomain.host));
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    status: row.status as OrganizationStatus,
    statusChangedAt: iso(row.statusChangedAt),
    plan: row.plan,
    offer: row.offer,
    baseDomain: baseDomainFor(offers, row.offer),
    seatLimit: row.seatLimit,
    smsDailyLimit: row.smsDailyLimit,
    customDomains: row.customDomains,
    primaryHost: domains.find((d) => d.isPrimary)?.host ?? null,
    hosts: domains.map((d) => d.host),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getOrganization(db: Database, id: string, offers: PlatformOffers): Promise<OrganizationView | null> {
  return viewOf(db, id, offers);
}

/** The id of the organization with this slug, or this id (an operator may give either), or null. Throws when it names two. */
export async function organizationIdFor(db: Database | Tx, slugOrId: string): Promise<string | null> {
  const wanted = slugOrId.trim().toLowerCase();
  const rows = await db
    .select({ id: organization.id, slug: organization.slug })
    .from(organization)
    .where(or(eq(organization.slug, wanted), eq(organization.id, wanted)));
  // A slug may equal another organization's id: then the name is ambiguous, and refused.
  if (rows.length > 1) throw new Error(`"${wanted}" is one organization's slug and another's id; give the id.`);
  return rows[0]?.id ?? null;
}

export async function listOrganizations(db: Database, offers: PlatformOffers): Promise<OrganizationView[]> {
  const rows = await db.select({ id: organization.id }).from(organization).orderBy(asc(organization.createdAt), asc(organization.id));
  const views = await Promise.all(rows.map((row) => viewOf(db, row.id, offers)));
  return views.filter((view): view is OrganizationView => view !== null);
}

export type Limits = { plan?: string | null; seatLimit?: number | null; smsDailyLimit?: number | null; customDomains?: boolean | null };

export type ProvisionInput = Limits & {
  slug: string;
  name: string;
  firstAdminEmail: string;
  /** The offer it is sold under; default PLATFORM_DEFAULT_OFFER. */
  offer?: string | null;
  /** Its primary host; default `{slug}.{the base domain of its offer}`. */
  host?: string;
  /**
   * A self-serve sign-up (ADR-0024): `firstAdminEmail` is proven already, so its account is made here
   * and nobody is invited. `provider`: the Google or Microsoft account it was proven with, which
   * signs them in from then on.
   */
  owner?: { name: string; locale?: string; timeZone?: string; provider?: { id: "google" | "microsoft"; accountId: string } };
  /** The trial a self-serve organization starts with. */
  trial?: { endsAt: Date; plan: string; interval: "monthly" | "yearly" };
};

/** Sets the transaction's organization, so column defaults (and the audit log) belong to it. */
const actAs = (tx: Tx, id: string) => tx.execute(sql`SELECT set_config('app.organization_id', ${id}, true)`);

/** A slug as stored (trimmed, lower case), or `invalid`: the rule of an organization id. */
function validSlug(input: string): string {
  const slug = input.trim().toLowerCase();
  if (!ORGANIZATION_ID_PATTERN.test(slug)) throw new PlatformError("invalid", "slug: 2 to 63 lower-case letters, digits and dashes");
  return slug;
}

/**
 * Creates an organization for the control plane (D4): its row, its primary host, its settings with
 * sign-ups by invitation only, and an invitation for its first administrator, emailed to them. All
 * in one transaction, with the email and the `organization.created` event queued inside it.
 * With `owner` it is a self-serve sign-up (ADR-0024) instead: the administrator's account in place of
 * the invitation, the trial, and the welcome email. Nothing else creates an organization.
 */
export async function provisionOrganization(db: Database, input: ProvisionInput, deps: PlatformDeps): Promise<OrganizationView> {
  const slug = validSlug(input.slug);
  const name = input.name.trim();
  const email = input.firstAdminEmail.trim().toLowerCase();
  if (!name || name.length > 200) throw new PlatformError("invalid", "name: 1 to 200 characters");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new PlatformError("invalid", "firstAdminEmail: an email address");
  const offer = offerOf(deps.env.platform, input.offer);
  const baseDomain = baseDomainFor(deps.env.platform, offer);
  const wanted = input.host ?? (baseDomain ? `${slug}.${baseDomain}` : undefined);
  if (!wanted) throw new PlatformError("invalid", "host: required when the server has no base domain (PLATFORM_BASE_DOMAINS or PLATFORM_BASE_DOMAIN)");
  const host = normalizeHost(wanted);
  if (!host || host !== wanted.trim().toLowerCase()) throw new PlatformError("invalid", "host: a host name without scheme, port or path");
  // The host where people sign up is the server's own: an organization there would never be reached.
  if (host === deps.env.selfServe?.host) throw new PlatformError("conflict", `The host ${host} is the server's own`);
  const now = (deps.now ?? Date.now)();
  const id = slug;

  await runAsTenant(id, () =>
    db.transaction(async (tx) => {
      await actAs(tx, id);
      const [taken] = await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, id));
      if (taken) throw new PlatformError("conflict", `An organization ${id} exists`);
      const [hostTaken] = await tx.select({ id: organizationDomain.organizationId }).from(organizationDomain).where(eq(organizationDomain.host, host));
      if (hostTaken) throw new PlatformError("conflict", `The host ${host} serves another organization`);
      await tx.insert(organization).values({
        id,
        slug,
        name,
        plan: input.plan ?? null,
        offer,
        seatLimit: input.seatLimit ?? null,
        smsDailyLimit: input.smsDailyLimit ?? null,
        customDomains: input.customDomains ?? null,
        status: "active",
        statusChangedAt: new Date(now),
      });
      await tx.insert(organizationDomain).values({ host, organizationId: id, kind: "subdomain", isPrimary: true });
      await tx.insert(organizationSettings).values({ organizationId: id, signupMode: "invite_only" });
      const appUrl = originForHost(host, deps.env.APP_URL);
      if (input.owner) {
        await openTrial(tx, id, { ...input, name, email, owner: input.owner, appUrl }, deps, now);
      } else {
        await inviteFirstAdmin(tx, id, { name, email, appUrl }, deps, now);
      }
      await queueEvent(tx, deps, "organization.created", now, { slug, name, plan: input.plan ?? null, offer, primaryHost: host });
      await deps.within?.(tx);
    }),
  );
  const view = await getOrganization(db, id, deps.env.platform);
  if (!view) throw new Error(`Organization ${id} vanished after it was created`);
  return view;
}

async function inviteFirstAdmin(tx: Tx, id: string, { name, email, appUrl }: { name: string; email: string; appUrl: string }, deps: PlatformDeps, now: number): Promise<void> {
  const [invitation] = await tx
    .insert(instanceInvitation)
    .values({ id: newId(), organizationId: id, email, role: "admin", invitedBy: null, createdAt: new Date(now), expiresAt: new Date(now + INSTANCE_INVITATION_TTL_MS) })
    .returning({ id: instanceInvitation.id });
  await recordAudit(tx, {
    action: "user.invited",
    actor: null,
    target: { type: "email", id: email, label: email },
    data: { invitationId: invitation.id, role: "admin", via: "platform" },
  });
  // The sign-in the new organization offers, not the server's: OIDC_* is `default`'s provider
  // alone, so the invitation names an identity provider only if the organization has its own.
  const oidc = await loadOidcProvider(tx, deps.env, id);
  const signIn = { oidc, OIDC_ONLY: resolveOidcOnly({ oidcOnly: null }, { OIDC_ONLY: deps.env.OIDC_ONLY, oidc }) };
  await deps.enqueue(tx, "emailSend", sealEmail(deps.cipher(id), instanceInvitationEmail({ ...signIn, appUrl }, { inviterName: name, role: "admin" }, email)));
}

/**
 * A self-serve organization (ADR-0024): its first administrator's account, already proven, the sign-in
 * it was proven with, the trial, the first steps of the funnel and the welcome email.
 */
async function openTrial(
  tx: Tx,
  id: string,
  input: Pick<ProvisionInput, "trial"> & { owner: NonNullable<ProvisionInput["owner"]>; name: string; email: string; appUrl: string },
  deps: PlatformDeps,
  now: number,
): Promise<void> {
  const { owner, trial, email } = input;
  const userId = await insertMember(tx, id, { email, name: owner.name, role: "admin", via: "signup", own: owner }, { defaultLocale: deps.env.DEFAULT_LOCALE, now: new Date(now) });
  if (owner.provider) {
    await tx.insert(account).values({ id: newId(), organizationId: id, userId, providerId: owner.provider.id, accountId: owner.provider.accountId });
  }
  if (!trial) return;
  await tx.insert(hostedAccount).values({
    id: newId(),
    organizationId: id,
    plan: trial.plan,
    interval: trial.interval,
    trialEndsAt: trial.endsAt,
    createdAt: new Date(now),
    sentStages: ["welcome"],
  });
  for (const step of ["trial_started", "organization_created"] as const) await recordFunnel(tx, id, step, new Date(now));
  await deps.enqueue(
    tx,
    "emailSend",
    sealEmail(deps.cipher(id), {
      template: "hosted-lifecycle",
      to: email,
      props: { stage: "welcome", organizationName: input.name, url: `${input.appUrl}/home`, date: trial.endsAt.getTime(), timeZone: owner.timeZone ?? "UTC" },
    }),
  );
}

export type OrganizationPatch = Limits & { name?: string; slug?: string; offer?: string | null; status?: OrganizationStatus };

/** The offer to store: one the server has, or its default when none is asked for. */
function offerOf(offers: PlatformOffers, requested: string | null | undefined): string | null {
  const chosen = chooseOffer(offers, requested);
  if ("error" in chosen) throw new PlatformError("invalid", chosen.error);
  return chosen.offer;
}

/**
 * Changes an organization's name, slug, offer, plan, limits or status. The slug is checked as at
 * creation and must be no other organization's; the id (and so its data and hosts) stays. A new
 * offer changes the base domain and sender it follows, never its hosts: serving it on the new
 * base domain is a step of its own (`cli add-domain {slug}.{base domain} {id} --primary`). Null
 * puts it back on the server's default offer. Suspending (or
 * cancelling) keeps every row: people, booking pages and jobs stop being served (ADR-0023, Stage
 * 5), and the control plane hears `organization.suspended`. Returns the old status with the new view.
 */
export async function updateOrganization(
  db: Database,
  id: string,
  patch: OrganizationPatch,
  deps: Pick<PlatformDeps, "enqueue" | "now" | "env">,
): Promise<{ view: OrganizationView; previousStatus: OrganizationStatus }> {
  if (patch.name !== undefined && (!patch.name.trim() || patch.name.trim().length > 200)) throw new PlatformError("invalid", "name: 1 to 200 characters");
  if (patch.status !== undefined && !ORGANIZATION_STATUSES.includes(patch.status)) throw new PlatformError("invalid", `status: one of ${ORGANIZATION_STATUSES.join(", ")}`);
  const slug = patch.slug === undefined ? undefined : validSlug(patch.slug);
  const offer = patch.offer === undefined || patch.offer === null ? patch.offer : offerOf(deps.env.platform, patch.offer);
  const now = (deps.now ?? Date.now)();
  const previousStatus = await runAsTenant(id, () =>
    db.transaction(async (tx) => {
      await actAs(tx, id);
      const [row] = await tx.select({ status: organization.status }).from(organization).where(eq(organization.id, id)).for("update");
      if (!row) throw new PlatformError("not_found", `No organization ${id}`);
      if (slug !== undefined) {
        const [taken] = await tx.select({ id: organization.id }).from(organization).where(and(eq(organization.slug, slug), ne(organization.id, id)));
        if (taken) throw new PlatformError("conflict", `The slug ${slug} is another organization's`);
      }
      const statusChanges = patch.status !== undefined && patch.status !== row.status;
      await tx
        .update(organization)
        .set({
          ...(patch.name !== undefined && { name: patch.name.trim() }),
          ...(slug !== undefined && { slug }),
          ...(offer !== undefined && { offer }),
          ...(patch.plan !== undefined && { plan: patch.plan }),
          ...(patch.seatLimit !== undefined && { seatLimit: patch.seatLimit }),
          ...(patch.smsDailyLimit !== undefined && { smsDailyLimit: patch.smsDailyLimit }),
          ...(patch.customDomains !== undefined && { customDomains: patch.customDomains }),
          ...(statusChanges && { status: patch.status, statusChangedAt: new Date(now) }),
          updatedAt: new Date(now),
        })
        .where(eq(organization.id, id));
      // A plan without custom domains: they stop serving now (their rows stay, Stage 7).
      if (patch.customDomains === false) await withdrawCustomDomains(tx, id, "plan");
      if (statusChanges && isServing(row.status) && !isServing(patch.status!)) {
        await queueEvent(tx, deps, "organization.suspended", now, { status: patch.status, previousStatus: row.status });
      }
      return row.status as OrganizationStatus;
    }),
  );
  const view = await getOrganization(db, id, deps.env.platform);
  if (!view) throw new PlatformError("not_found", `No organization ${id}`);
  return { view, previousStatus };
}

export type Period = { from: Date; to: Date };

/** The calendar month (UTC) around `now`. */
export function monthOf(now: number): Period {
  const at = new Date(now);
  return { from: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)), to: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)) };
}

const MAX_PERIOD_MS = 366 * 24 * 3_600_000;

/**
 * A usage period from `from` and `to` (ISO dates, both or neither; at most 366 days), else this
 * calendar month. A string says what is wrong.
 */
export function periodFromQuery(from: string | null | undefined, to: string | null | undefined, now: number): Period | string {
  if (!from && !to) return monthOf(now);
  if (!from || !to) return "from and to go together";
  const period = { from: new Date(from), to: new Date(to) };
  if (Number.isNaN(period.from.getTime()) || Number.isNaN(period.to.getTime())) return "from and to are ISO dates";
  const span = period.to.getTime() - period.from.getTime();
  if (span <= 0) return "to is after from";
  if (span > MAX_PERIOD_MS) return "the period is at most 366 days";
  return period;
}

export type OrganizationUsage = {
  organizationId: string;
  seats: { used: number; limit: number | null };
  bookings: { from: string; to: string; created: number };
};

/** Seats in use now, and bookings made in the period (default: this calendar month, UTC). */
export async function organizationUsage(db: Database, id: string, period: Period): Promise<OrganizationUsage> {
  const [row] = await db.select({ seatLimit: organization.seatLimit }).from(organization).where(eq(organization.id, id));
  if (!row) throw new PlatformError("not_found", `No organization ${id}`);
  const [used, [{ created }]] = await Promise.all([
    usedSeats(db, id),
    db
      .select({ created: count() })
      .from(booking)
      .where(and(eq(booking.organizationId, id), gte(booking.createdAt, period.from), lt(booking.createdAt, period.to))),
  ]);
  return {
    organizationId: id,
    seats: { used, limit: row.seatLimit },
    bookings: { from: period.from.toISOString(), to: period.to.toISOString(), created },
  };
}

/**
 * Serves an organization on a host. A custom domain (the organization's own) needs a plan that
 * includes them, and serves only once verified by its TXT record (Stage 7; the token is returned);
 * a subdomain of the server's serves at once. A custom domain can't be the primary before it serves.
 */
export async function addOrganizationDomain(
  db: Database,
  input: { host: string; organizationId: string; kind?: "subdomain" | "custom"; primary?: boolean },
): Promise<{ verificationToken?: string }> {
  const host = normalizeHost(input.host);
  if (!host) throw new PlatformError("invalid", "host: a host name without scheme, port or path");
  if (host === selfServe()?.host) throw new PlatformError("conflict", `The host ${host} is the server's own`);
  const kind = input.kind ?? "subdomain";
  const [found] = await db.select({ id: organization.id }).from(organization).where(eq(organization.id, input.organizationId));
  if (!found) throw new PlatformError("not_found", `No organization ${input.organizationId}`);
  if (kind === "custom" && input.primary) throw new PlatformError("invalid", "A custom domain can be the primary only once it is verified");
  if (kind === "custom") {
    try {
      await assertCustomDomainAllowed(db, input.organizationId);
    } catch (error) {
      throw new PlatformError("entitlement", error instanceof Error ? error.message : String(error));
    }
  }
  await db.transaction(async (tx) => {
    if (input.primary) await tx.update(organizationDomain).set({ isPrimary: false }).where(eq(organizationDomain.organizationId, input.organizationId));
    await tx.insert(organizationDomain).values({
      host,
      organizationId: input.organizationId,
      kind,
      isPrimary: input.primary ?? false,
      // A custom domain is proven by its TXT record (Stage 7): `cli verify-domain` or the admin screen.
      ...(kind === "custom" && { verificationToken: newVerificationToken() }),
    });
  });
  if (kind !== "custom") return {};
  const [row] = await db.select({ token: organizationDomain.verificationToken }).from(organizationDomain).where(eq(organizationDomain.host, host));
  return { verificationToken: row?.token ?? undefined };
}

/** Queues an event for the control plane, when one listens (PLATFORM_EVENTS_URL). */
async function queueEvent(
  tx: Tx,
  deps: Pick<PlatformDeps, "enqueue" | "env">,
  type: QueuePayload<"platformEvent">["type"],
  occurredAt: number,
  data: Record<string, unknown>,
): Promise<void> {
  if (!deps.env.PLATFORM_EVENTS_URL) return;
  await deps.enqueue(tx, "platformEvent", { type, occurredAt, data });
}
