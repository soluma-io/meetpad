import { getDb } from "@/db/client";
import { requestAuditSource } from "@/features/audit/server/request";
import { overTrialInvites } from "@/features/hosted/server/invite-limit";
import { organizationEnv } from "@/features/instance/server/service";
import type { ActionState } from "@/lib/actions";
import { hitAccountLimit } from "@/lib/auth/lockout";
import type { SessionUser } from "@/lib/auth/session";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { enqueue } from "@/lib/jobs/enqueue";
import { sealEmail } from "@/lib/jobs/queues";
import { logger } from "@/lib/logger";
import { organizationAppUrl } from "@/lib/tenant/origin";
import type { InviteUsersInput } from "../schemas";
import { INSTANCE_INVITE_LIMIT, instanceInvitationEmail, inviteToInstance } from "./invitations";

export const RATE_LIMITED: ActionState = { status: "error", message: "Too many invitations sent. Try again in an hour." };
export const TRIAL_LIMITED: ActionState = { status: "error", message: "Too many invitations sent today. Try again tomorrow." };

export const overInviteLimit = (actorId: string) => hitAccountLimit(getDb(), { key: `instance-invite:${actorId}`, ...INSTANCE_INVITE_LIMIT });

/**
 * Invites every address with one role and emails each its link. The caller has checked that `admin`
 * is one. Null when they are sent, else why none was.
 */
export async function invitePeople(admin: SessionUser, input: InviteUsersInput): Promise<ActionState | null> {
  const db = getDb();
  if (await overInviteLimit(admin.id)) return RATE_LIMITED;
  if (await overTrialInvites(db, input.emails)) return TRIAL_LIMITED;
  const result = await inviteToInstance(db, admin.id, input, Date.now(), await requestAuditSource(admin));
  if (!result.ok) {
    return {
      status: "error",
      message: "Please fix the highlighted fields.",
      fieldErrors: { emails: `Already has an account: ${result.registered.slice(0, 5).join(", ")}` },
    };
  }
  // The organization's OIDC-only choice decides what the email says.
  const env = await organizationEnv(db, getEnv());
  const cipher = cipherFromEnv(env);
  const appUrl = await organizationAppUrl();
  for (const { email } of result.invitations) {
    await enqueue("emailSend", sealEmail(cipher, instanceInvitationEmail({ ...env, appUrl }, { inviterName: result.inviterName, role: input.role }, email)));
  }
  logger.info("admin.users_invited", { actorId: admin.id, count: result.invitations.length, role: input.role });
  return null;
}
