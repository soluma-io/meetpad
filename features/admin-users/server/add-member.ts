import { and, eq, sql } from "drizzle-orm";
import type { Database, Tx } from "@/db/client";
import { instanceInvitation, organization, organizationDomain, user } from "@/db/schema";
import { runAsTenant } from "@/db/tenant";
import { actorLabel, recordAudit } from "@/features/audit/server/record";
import { CLI_AUDIT_SOURCE, sourceFields } from "@/features/audit/server/source";
import { resolveOidcOnly } from "@/features/instance/defaults";
import { loadInstanceSettings } from "@/features/instance/server/service";
import type { TxEnqueue } from "@/features/platform/server/organizations";
import { loadOidcProvider } from "@/features/sso/server/oidc-provider";
import type { UserRole } from "@/lib/auth/policy";
import { newUserDefaults } from "@/lib/auth/user-defaults";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { assertSeatAvailable } from "@/lib/entitlements";
import type { Env } from "@/lib/env";
import { newId } from "@/lib/ids";
import { sealEmail } from "@/lib/jobs/queues";
import { originForHost } from "@/lib/tenant/domains";
import { INSTANCE_INVITATION_TTL_MS, instanceInvitationEmail } from "./invitations";

/**
 * `cli add-member`: a server operator adds a person to an organization as an active member whose
 * address counts as verified, the account an accepted invitation (Settings > Users > Invite) ends
 * in. It is recorded that way too: the invitation, by the CLI, then its acceptance by the account,
 * in one transaction with the account. The organization's defaults for new accounts and its plan's
 * seats apply as at a sign-up. No email unless `invite`: then the invitation email, which points
 * at the organization's sign-in page. The CLI connects as the owner, which row-level security does
 * not limit, so every read here names the organization itself.
 */

export type AddMemberInput = { email: string; role: UserRole; name?: string; invite?: boolean };

export type AddMemberResult = { status: "created" | "exists"; userId: string; role: UserRole; invited: boolean };

export type AddMemberDeps = {
  env: Pick<Env, "APP_URL" | "OIDC_ONLY" | "oidc" | "ENCRYPTION_KEY"> & Partial<Pick<Env, "ENCRYPTION_KEY_PREVIOUS" | "DEFAULT_LOCALE">>;
  /** Queues the invitation email inside the transaction (`invite`). */
  enqueue: TxEnqueue;
  now?: () => number;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UNIQUE_VIOLATION = "23505";

const isUniqueViolation = (error: unknown) =>
  [error, (error as { cause?: unknown })?.cause].some((e) => (e as { code?: string } | undefined)?.code === UNIQUE_VIOLATION);

async function existingAccount(db: Database, organizationId: string, email: string) {
  const [row] = await db
    .select({ id: user.id, role: user.role, emailVerified: user.emailVerified, disabledAt: user.disabledAt })
    .from(user)
    .where(and(eq(user.organizationId, organizationId), eq(sql`lower(${user.email})`, email)));
  return row;
}

/** An account already there: a working one is the member asked for; a turned-off or unproven one is refused. */
function asExisting(row: NonNullable<Awaited<ReturnType<typeof existingAccount>>>, email: string, organizationId: string): AddMemberResult {
  if (row.disabledAt) throw new Error(`${email} has an account in ${organizationId}, turned off. An administrator turns it on in Settings > Users.`);
  if (!row.emailVerified) {
    throw new Error(`${email} has an account in ${organizationId} whose address is not verified. Its owner verifies it from the sign-in page (Email me a sign-in link).`);
  }
  return { status: "exists", userId: row.id, role: row.role, invited: false };
}

/**
 * The account itself, as `addMember` and a self-serve sign-up (ADR-0024) make it: its address counts
 * as verified, the organization's defaults apply (`own` wins over them), and the audit log shows an
 * invitation and its acceptance. Works as `organizationId`, in the caller's transaction.
 */
export async function insertMember(
  tx: Tx,
  organizationId: string,
  input: { email: string; name: string; role: UserRole; via: "cli" | "signup"; own?: { locale?: string; timeZone?: string } },
  deps: { defaultLocale?: string; now: Date },
): Promise<string> {
  const { email, name, role, via, own } = input;
  const { now } = deps;
  const id = newId();
  await tx.insert(user).values({
    id,
    name,
    email,
    emailVerified: true,
    role,
    ...(await newUserDefaults(tx, null, deps.defaultLocale, organizationId)),
    ...(own?.locale && { locale: own.locale }),
    ...(own?.timeZone && { timeZone: own.timeZone }),
  });
  // The invitation, used up at once: an open one for the address takes this role and ends.
  const [invitation] = await tx
    .insert(instanceInvitation)
    .values({ id: newId(), email, role, invitedBy: null, createdAt: now, expiresAt: new Date(now.getTime() + INSTANCE_INVITATION_TTL_MS), acceptedAt: now })
    .onConflictDoUpdate({ target: [instanceInvitation.organizationId, instanceInvitation.email], set: { role, acceptedAt: now } })
    .returning({ id: instanceInvitation.id });
  const data = { invitationId: invitation.id, role };
  const source = via === "cli" ? sourceFields(CLI_AUDIT_SOURCE) : { actor: null };
  await recordAudit(tx, { action: "user.invited", ...source, target: { type: "email", id: email, label: email }, data: { ...data, via } });
  await recordAudit(tx, { action: "user.invitation_accepted", actor: { id, label: actorLabel({ name, email }) }, target: { type: "user", id, label: email }, data });
  return id;
}

export async function addMember(db: Database, organizationId: string, input: AddMemberInput, deps: AddMemberDeps): Promise<AddMemberResult> {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 254) throw new Error(`"${input.email.trim()}" is not an email address.`);
  const name = input.name?.trim() ?? "";
  const now = new Date((deps.now ?? Date.now)());
  const [found] = await db.select({ id: organization.id }).from(organization).where(eq(organization.id, organizationId));
  if (!found) throw new Error(`No organization ${organizationId}.`);

  const existing = await existingAccount(db, organizationId, email);
  if (existing) return asExisting(existing, email, organizationId);

  try {
    return await runAsTenant(organizationId, () =>
      db.transaction(async (tx) => {
        await assertSeatAvailable(tx, organizationId);
        const id = await insertMember(tx, organizationId, { email, name, role: input.role, via: "cli" }, { defaultLocale: deps.env.DEFAULT_LOCALE, now });
        if (input.invite) {
          const [primary] = await tx
            .select({ host: organizationDomain.host })
            .from(organizationDomain)
            .where(and(eq(organizationDomain.organizationId, organizationId), eq(organizationDomain.isPrimary, true)));
          const appUrl = primary ? originForHost(primary.host, deps.env.APP_URL) : deps.env.APP_URL;
          // The sign-in the organization offers: its own provider and its OIDC-only choice.
          const oidc = await loadOidcProvider(tx, deps.env, organizationId);
          const settings = await loadInstanceSettings(tx, organizationId);
          const signIn = { oidc, OIDC_ONLY: resolveOidcOnly(settings, { OIDC_ONLY: deps.env.OIDC_ONLY, oidc }) };
          const [org] = await tx.select({ name: organization.name }).from(organization).where(eq(organization.id, organizationId));
          const cipher = cipherFromEnv(deps.env).forOrganization(organizationId);
          await deps.enqueue(tx, "emailSend", sealEmail(cipher, instanceInvitationEmail({ ...signIn, appUrl }, { inviterName: org.name, role: input.role }, email)));
        }
        return { status: "created" as const, userId: id, role: input.role, invited: Boolean(input.invite) };
      }),
    );
  } catch (error) {
    // Added by someone else at the same moment: theirs is the member.
    if (!isUniqueViolation(error)) throw error;
    const raced = await existingAccount(db, organizationId, email);
    if (!raced) throw error;
    return asExisting(raced, email, organizationId);
  }
}
