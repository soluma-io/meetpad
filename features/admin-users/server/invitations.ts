import { and, desc, eq, gt, inArray, isNull, notExists, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { instanceInvitation, user } from "@/db/schema";
import { actorLabel, recordAudit } from "@/features/audit/server/record";
import { type AuditSource, sourceFields } from "@/features/audit/server/source";
import type { UserRole } from "@/lib/auth/policy";
import type { Env } from "@/lib/env";
import { newId } from "@/lib/ids";
import type { EmailRequest } from "@/lib/jobs/queues";

/**
 * Invitations to the instance (Settings > Users > Invite). An invitation lets its address create an
 * account while sign-ups are invite-only, and gives that account the invitation's role once the
 * account has proven it owns the address. Same lifetime as a team invitation.
 */
export const INSTANCE_INVITATION_TTL_MS = 14 * 24 * 3_600_000;

/** Sends (invites and resends) per admin per hour. */
export const INSTANCE_INVITE_LIMIT = { windowMs: 3_600_000, max: 30 };

export type InstanceInvitationRow = { id: string; email: string; role: UserRole; createdAt: Date; expiresAt: Date };

export type InviteResult =
  | { ok: true; inviterName: string; invitations: { id: string; email: string }[] }
  | { ok: false; registered: string[] };

const lower = (column: typeof user.email) => sql`lower(${column})`;

/** The audit source of an invitation change: the action's own, else the bare admin id (ADM-010). */
const inviteSource = (actorId: string | null, source?: AuditSource): AuditSource => source ?? { actor: actorId ? { id: actorId } : null };
const emailTarget = (email: string) => ({ type: "email", id: email, label: email });

/**
 * Invites each address with one role. Refused, inviting nobody, when any address already has an
 * account. An address invited before gets its invitation renewed: the new role, a new 14 days.
 */
export async function inviteToInstance(
  db: Database,
  actorId: string,
  input: { emails: string[]; role: UserRole },
  now: number,
  source?: AuditSource,
): Promise<InviteResult> {
  const emails = [...new Set(input.emails.map((e) => e.toLowerCase()))];
  return db.transaction(async (tx) => {
    const registered = await tx.select({ email: user.email }).from(user).where(inArray(lower(user.email), emails));
    if (registered.length > 0) return { ok: false as const, registered: registered.map((r) => r.email.toLowerCase()).toSorted() };
    const createdAt = new Date(now);
    const expiresAt = new Date(now + INSTANCE_INVITATION_TTL_MS);
    const rows = await tx
      .insert(instanceInvitation)
      .values(emails.map((email) => ({ id: newId(), email, role: input.role, invitedBy: actorId, createdAt, expiresAt })))
      .onConflictDoUpdate({
        target: [instanceInvitation.organizationId, instanceInvitation.email],
        set: { role: input.role, invitedBy: actorId, createdAt, expiresAt, acceptedAt: null },
      })
      .returning({ id: instanceInvitation.id, email: instanceInvitation.email });
    for (const row of rows) {
      await recordAudit(tx, { action: "user.invited", ...sourceFields(inviteSource(actorId, source)), target: emailTarget(row.email), data: { invitationId: row.id, role: input.role } });
    }
    const [inviter] = await tx.select({ name: user.name }).from(user).where(eq(user.id, actorId));
    return { ok: true as const, inviterName: inviter?.name ?? "", invitations: rows };
  });
}

/**
 * Invitations nobody has used yet, newest first, expired ones included (Resend renews them). An
 * address that has an account by now is left out: it no longer needs one.
 */
export async function listInstanceInvitations(db: Database): Promise<InstanceInvitationRow[]> {
  return db
    .select({
      id: instanceInvitation.id,
      email: instanceInvitation.email,
      role: instanceInvitation.role,
      createdAt: instanceInvitation.createdAt,
      expiresAt: instanceInvitation.expiresAt,
    })
    .from(instanceInvitation)
    .where(
      and(
        isNull(instanceInvitation.acceptedAt),
        notExists(db.select({ one: sql`1` }).from(user).where(sql`${lower(user.email)} = ${instanceInvitation.email}`)),
      ),
    )
    .orderBy(desc(instanceInvitation.createdAt), instanceInvitation.email);
}

/** The address of an invitation nobody has used yet. */
export async function invitedAddress(db: Database, invitationId: string): Promise<string | null> {
  const [row] = await db
    .select({ email: instanceInvitation.email })
    .from(instanceInvitation)
    .where(and(eq(instanceInvitation.id, invitationId), isNull(instanceInvitation.acceptedAt)));
  return row?.email ?? null;
}

/**
 * Resend: another 14 days from now, sent in the resending admin's name. Null when the invitation is
 * gone, used, or its address has an account by now.
 */
export async function renewInstanceInvitation(
  db: Database,
  actorId: string,
  invitationId: string,
  now: number,
  source?: AuditSource,
): Promise<{ email: string; role: UserRole; inviterName: string } | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(instanceInvitation)
      .set({ invitedBy: actorId, createdAt: new Date(now), expiresAt: new Date(now + INSTANCE_INVITATION_TTL_MS) })
      .where(and(eq(instanceInvitation.id, invitationId), isNull(instanceInvitation.acceptedAt)))
      .returning({ email: instanceInvitation.email, role: instanceInvitation.role });
    if (!row) return null;
    const [registered] = await tx.select({ id: user.id }).from(user).where(eq(lower(user.email), row.email));
    if (registered) return null;
    await recordAudit(tx, { action: "user.invitation_renewed", ...sourceFields(inviteSource(actorId, source)), target: emailTarget(row.email), data: { invitationId, role: row.role } });
    const [inviter] = await tx.select({ name: user.name }).from(user).where(eq(user.id, actorId));
    return { ...row, inviterName: inviter?.name ?? "" };
  });
}

/** Revoke: the address can no longer sign up through it. False when it was already gone or used. */
export async function revokeInstanceInvitation(db: Database, invitationId: string, source?: AuditSource): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .delete(instanceInvitation)
      .where(and(eq(instanceInvitation.id, invitationId), isNull(instanceInvitation.acceptedAt)))
      .returning({ id: instanceInvitation.id, email: instanceInvitation.email, role: instanceInvitation.role });
    if (!row) return false;
    await recordAudit(tx, { action: "user.invitation_revoked", ...sourceFields(inviteSource(null, source)), target: emailTarget(row.email), data: { invitationId: row.id, role: row.role } });
    return true;
  });
}

/** Whether the address has an invitation it can still sign up with (invite-only sign-ups). */
export async function hasOpenInstanceInvitation(db: Database, email: string, now: Date): Promise<boolean> {
  const count = await db.$count(
    instanceInvitation,
    and(eq(instanceInvitation.email, email.toLowerCase()), isNull(instanceInvitation.acceptedAt), gt(instanceInvitation.expiresAt, now)),
  );
  return count > 0;
}

/**
 * Uses up the address's open invitation for the account that has just proven it owns the address
 * (created through an email link or a sign-in provider, or verified later): marks it accepted and
 * gives the account the invitation's role. Returns that role, or null without an open invitation.
 * An account is never demoted here.
 */
export async function acceptInstanceInvitation(db: Database, account: { id: string; email: string }, now: Date): Promise<UserRole | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(instanceInvitation)
      .set({ acceptedAt: now })
      .where(and(eq(instanceInvitation.email, account.email.toLowerCase()), isNull(instanceInvitation.acceptedAt), gt(instanceInvitation.expiresAt, now)))
      .returning({ id: instanceInvitation.id, role: instanceInvitation.role });
    if (!row) return null;
    if (row.role === "admin") await tx.update(user).set({ role: "admin" }).where(eq(user.id, account.id));
    const [person] = await tx.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, account.id));
    await recordAudit(tx, {
      action: "user.invitation_accepted",
      actor: { id: account.id, label: person ? actorLabel(person) : null },
      target: { type: "user", id: account.id, label: person?.email ?? account.email },
      data: { invitationId: row.id, role: row.role },
    });
    return row.role;
  });
}

/**
 * The email an invited address gets: who invited it, as what, and a link to the sign-in page, where
 * "Email me a sign-in link" creates the account (a password sign-up is refused while sign-ups are
 * invite-only). With OIDC-only (the organization's choice, else OIDC_ONLY; callers pass
 * organizationEnv), the provider's name instead. `appUrl`: the organization's origin.
 */
export function instanceInvitationEmail(
  env: Pick<Env, "OIDC_ONLY" | "oidc"> & { appUrl: string },
  invite: { inviterName: string; role: UserRole },
  to: string,
): EmailRequest {
  return {
    to,
    template: "instance-invitation",
    props: {
      inviterName: invite.inviterName,
      role: invite.role,
      url: `${env.appUrl.replace(/\/$/, "")}/login`,
      ...(env.OIDC_ONLY && env.oidc && { signInWith: env.oidc.name }),
    },
  };
}
