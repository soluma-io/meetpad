import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Database, Tx } from "@/db/client";
import { allQueries } from "@/db/all-queries";
import { account, connectedCalendar, credential, delegationCredential, destinationCalendar, ssoProvider, user } from "@/db/schema";
import { ensureDestination, reconcileCalendars } from "@/features/calendars/server/connections";
import { CREDENTIAL_WORKS, DELEGATED_PAYLOAD, type IntegrationDeps, withCredential } from "@/features/calendars/server/credentials";
import { splitDomains } from "@/features/sso/server/lookup";
import { domainCovers } from "@/lib/auth/saml";
import { IntegrationError } from "@/lib/integrations/errors";
import { newId } from "@/lib/ids";
import { logger } from "@/lib/logger";

/**
 * Provisioning of delegated connections (INT-020). Everyone whose email is in a delegation's
 * domain gets a credential reached through it (label = their address, no tokens) and their
 * calendars, with the primary calendar checked for conflicts and as destination when they have
 * none. Idempotent: run it again any time (a delegation added, enabled or re-keyed, a sign-up,
 * a changed address). Runs in the `delegation.provision` job because it calls the provider.
 *
 * A person who connected the same account themselves (OAuth, same provider and address) keeps
 * that connection: no delegated one is made, and one made earlier is removed.
 */

export const emailDomain = (email: string): string | null => {
  const at = email.lastIndexOf("@");
  return at > 0 ? email.slice(at + 1).trim().toLowerCase() || null : null;
};

const domainOfEmail = sql`lower(split_part(${user.email}, '@', 2))`;

/** Everyone whose address is in the domain, for the fan-out job (each is checked by `addressProven`). */
export async function peopleInDomain(db: Database, domain: string): Promise<string[]> {
  const rows = await db.select({ id: user.id }).from(user).where(sql`${domainOfEmail} = ${domain}`).orderBy(asc(user.id));
  return rows.map((r) => r.id);
}

/**
 * Sign-in methods whose address MeetPad may take as proven: a password (signing up needs MeetPad's
 * own verification link), Google (it confirms an address before marking it verified) and a SAML
 * provider of the person's domain (ADR-0020). Microsoft and the OpenID Connect provider are not
 * enough on their own: either may vouch for an address its own tenant or organisation set.
 */
const PROVEN_BY = new Set(["credential", "google"]);

export type ProofInput = { emailVerified: boolean; disabled: boolean; providers: string[]; samlProvidersForDomain: string[] };

/**
 * Whether a person's address is proven well enough to connect their organization's calendar for
 * it (INT-020): a delegation reads and writes whichever mailbox the address names, so a claimed
 * address is not enough. Verified and active, and either signed in only by MeetPad's own email
 * links (no sign-in account rows), or with at least one method in `PROVEN_BY` or a SAML provider
 * of the domain.
 */
export function addressProven({ emailVerified, disabled, providers, samlProvidersForDomain }: ProofInput): boolean {
  if (!emailVerified || disabled) return false;
  if (providers.length === 0) return true;
  return providers.some((p) => PROVEN_BY.has(p) || samlProvidersForDomain.includes(p));
}


type Person = { id: string; email: string; emailVerified: boolean; disabledAt: Date | null };
const personColumns = { id: user.id, email: user.email, emailVerified: user.emailVerified, disabledAt: user.disabledAt };

async function personProven(db: Database | Tx, person: Person, domain: string): Promise<boolean> {
  const [accounts, saml] = await allQueries(db, [
    () => db.select({ providerId: account.providerId }).from(account).where(eq(account.userId, person.id)),
    () => db.select({ providerId: ssoProvider.providerId, domain: ssoProvider.domain }).from(ssoProvider),
  ]);
  return addressProven({
    emailVerified: person.emailVerified,
    disabled: person.disabledAt !== null,
    providers: accounts.map((a) => a.providerId),
    samlProvidersForDomain: saml.filter((p) => splitDomains(p.domain).some((claimed) => domainCovers(claimed, domain))).map((p) => p.providerId),
  });
}

export type ProvisionResult = { connected: string[]; keptOwn: string[]; failed: string[]; removed: number };

/** Writes a booking to the delegated primary calendar unless the person already has a destination. */
async function destinationIfNone(db: Database, userId: string, credentialId: string): Promise<void> {
  const [pick] = await db
    .select({ id: connectedCalendar.id })
    .from(connectedCalendar)
    .where(and(eq(connectedCalendar.credentialId, credentialId), eq(connectedCalendar.readOnly, false)))
    .orderBy(desc(connectedCalendar.isPrimary), asc(connectedCalendar.createdAt))
    .limit(1);
  if (pick) await db.insert(destinationCalendar).values({ userId, connectedCalendarId: pick.id }).onConflictDoNothing();
}

type Delegation = typeof delegationCredential.$inferSelect;

/**
 * The person's credential through this delegation: created when missing, null when they
 * connected the same account themselves (that one wins; a delegated twin is removed).
 */
async function delegatedCredentialFor(deps: IntegrationDeps, userId: string, email: string, delegation: Delegation): Promise<string | null> {
  const sameAccount = and(eq(credential.userId, userId), eq(credential.provider, delegation.provider), sql`lower(${credential.label}) = ${email}`);
  const rows = await deps.db.select().from(credential).where(sameAccount);
  const own = rows.find((r) => r.delegationCredentialId === null);
  const delegated = rows.find((r) => r.delegationCredentialId !== null);
  if (own) {
    if (delegated) await deps.db.delete(credential).where(eq(credential.id, delegated.id));
    return null;
  }
  if (delegated) {
    if (delegated.delegationCredentialId !== delegation.id) {
      await deps.db.update(credential).set({ delegationCredentialId: delegation.id }).where(eq(credential.id, delegated.id));
    }
    return delegated.id;
  }
  const id = newId();
  const [inserted] = await deps.db
    .insert(credential)
    .values({ id, userId, provider: delegation.provider, label: email, delegationCredentialId: delegation.id, encryptedPayload: deps.cipher.encrypt(JSON.stringify(DELEGATED_PAYLOAD), id) })
    .onConflictDoNothing({ target: [credential.userId, credential.provider, credential.label] })
    .returning({ id: credential.id });
  if (inserted) return inserted.id;
  // A concurrent run inserted it (or the person connected it) meanwhile: decide again.
  return delegatedCredentialFor(deps, userId, email, delegation);
}

/** Deletes delegated credentials that no longer fit: another address or domain, or a removed delegation. */
async function removeStale(db: Database, userId: string, email: string, delegationIds: Set<string>): Promise<number> {
  const mine = await db
    .select({ id: credential.id, label: credential.label, delegationId: credential.delegationCredentialId })
    .from(credential)
    .where(and(eq(credential.userId, userId), isNotNull(credential.delegationCredentialId)));
  const stale = mine.filter((c) => c.label.toLowerCase() !== email || !c.delegationId || !delegationIds.has(c.delegationId));
  if (stale.length) await db.delete(credential).where(inArray(credential.id, stale.map((c) => c.id)));
  return stale.length;
}

/** Lists the person's calendars through the delegation; an `auth` failure was already recorded by withCredential. */
async function connect(deps: IntegrationDeps, userId: string, credentialId: string): Promise<"connected" | "failed"> {
  try {
    const calendars = await withCredential(deps, credentialId, (ctx, provider) => (provider.calendar ? provider.calendar.listCalendars(ctx) : Promise.resolve([])));
    await reconcileCalendars(deps, credentialId, calendars);
    await deps.db.update(credential).set(CREDENTIAL_WORKS).where(eq(credential.id, credentialId));
    await destinationIfNone(deps.db, userId, credentialId);
    return "connected";
  } catch (error) {
    // Retried by the job: the provider was unreachable or busy.
    if (error instanceof IntegrationError && (error.kind === "transient" || error.kind === "rate_limited")) throw error;
    logger.warn("delegation.provision_failed", { credentialId, kind: error instanceof IntegrationError ? error.kind : "unknown" });
    return "failed";
  }
}

export async function provisionPerson(deps: IntegrationDeps, userId: string): Promise<ProvisionResult> {
  const result: ProvisionResult = { connected: [], keptOwn: [], failed: [], removed: 0 };
  const [person] = await deps.db.select(personColumns).from(user).where(eq(user.id, userId));
  if (!person) return result;
  const email = person.email.trim().toLowerCase();
  const domain = emailDomain(email);
  // An address that isn't proven gets no delegated calendar, and loses any it had.
  const proven = domain ? await personProven(deps.db, person, domain) : false;
  const delegations = domain && proven ? await deps.db.select().from(delegationCredential).where(eq(delegationCredential.domain, domain)) : [];
  result.removed = await removeStale(deps.db, userId, email, new Set(delegations.map((d) => d.id)));
  let retry: unknown = null;
  // A turned-off delegation keeps its people's settings and is not used (their credentials are invalid).
  for (const delegation of delegations.filter((d) => d.enabled)) {
    const credentialId = await delegatedCredentialFor(deps, userId, email, delegation);
    if (!credentialId) {
      result.keptOwn.push(delegation.id);
      continue;
    }
    try {
      result[(await connect(deps, userId, credentialId)) === "connected" ? "connected" : "failed"].push(delegation.id);
    } catch (error) {
      retry ??= error;
    }
  }
  // A destination that went with a removed credential falls back to another calendar.
  await ensureDestination(deps.db, userId);
  if (retry) throw retry;
  return result;
}

/**
 * Whether a person's delegated connections may be out of date: a delegation in their domain they
 * have no connection for, or a delegated connection of another address or domain. Cheap, so the
 * sign-up and email change hooks call it before queueing a job.
 */
export async function needsProvisioning(db: Database, userId: string): Promise<boolean> {
  const [person] = await db.select(personColumns).from(user).where(eq(user.id, userId));
  if (!person) return false;
  const email = person.email.trim().toLowerCase();
  const domain = emailDomain(email);
  const proven = domain ? await personProven(db, person, domain) : false;
  const [delegations, mine] = await Promise.all([
    domain && proven
      ? db.select({ id: delegationCredential.id, provider: delegationCredential.provider, enabled: delegationCredential.enabled }).from(delegationCredential).where(eq(delegationCredential.domain, domain))
      : Promise.resolve([]),
    db.select({ provider: credential.provider, label: credential.label, delegationId: credential.delegationCredentialId }).from(credential).where(eq(credential.userId, userId)),
  ]);
  // A turned-off delegation's connections stay (and are not used); only one of another address or domain is stale.
  const ids = new Set(delegations.map((d) => d.id));
  if (mine.some((c) => c.delegationId && (c.label.toLowerCase() !== email || !ids.has(c.delegationId)))) return true;
  return delegations.some((d) => d.enabled && !mine.some((c) => c.provider === d.provider && c.label.toLowerCase() === email));
}

/** People with a connection through the delegation, and how many of those are not working. */
export async function delegationPeople(db: Database): Promise<Map<string, { people: number; failing: number }>> {
  const rows = await db
    .select({
      id: credential.delegationCredentialId,
      people: sql<number>`count(*)::int`,
      failing: sql<number>`count(*) filter (where ${credential.invalidAt} is not null)::int`,
    })
    .from(credential)
    .where(isNotNull(credential.delegationCredentialId))
    .groupBy(credential.delegationCredentialId);
  return new Map(rows.filter((r) => r.id !== null).map((r) => [r.id as string, { people: r.people, failing: r.failing }]));
}

/** Turning a delegation off: its connections stop being used, people's choices stay. */
export const invalidateDelegated = (db: Database | Tx, delegationId: string, reason: string, now: number) =>
  db
    .update(credential)
    .set({ invalidAt: new Date(now), lastError: reason })
    .where(and(eq(credential.delegationCredentialId, delegationId), isNull(credential.invalidAt)));

/** Turning it on again or replacing the key: the job re-checks everyone. */
export const revalidateDelegated = (db: Database | Tx, delegationId: string) =>
  db.update(credential).set(CREDENTIAL_WORKS).where(eq(credential.delegationCredentialId, delegationId));
