"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db/client";
import { requestAuditSource } from "@/features/audit/server/request";
import { type ActionState, parsePayload } from "@/lib/actions";
import { requireAdminAction } from "@/lib/auth/session";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { organizationEnv } from "@/features/instance/server/service";
import { overTrialInvites } from "@/features/hosted/server/invite-limit";
import { getEnv } from "@/lib/env";
import { enqueue } from "@/lib/jobs/enqueue";
import { sealEmail } from "@/lib/jobs/queues";
import { logger } from "@/lib/logger";
import { inviteUsersSchema } from "../schemas";
import { instanceInvitationEmail, invitedAddress, renewInstanceInvitation, revokeInstanceInvitation } from "./invitations";
import { invitePeople, overInviteLimit, RATE_LIMITED, TRIAL_LIMITED } from "./invite-people";
import { organizationAppUrl } from "@/lib/tenant/origin";

const USERS_PATH = "/settings/users";

const FORBIDDEN: ActionState = { status: "error", message: "Only admins can invite people." };
const GONE: ActionState = { status: "error", message: "This invitation is no longer pending." };

const invitationId = z.object({ invitationId: z.string().min(1).max(100) });

/**
 * Settings > Users > Invite: invites every address with the picked role and emails each a link to
 * sign in, which creates the account. Admins only, checked here. Refused for all when any address
 * already has an account. Sent, the sheet closes onto the list, where the invitations now show.
 */
export async function inviteUsersAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const admin = await requireAdminAction();
  if (!admin) return FORBIDDEN;
  const parsed = parsePayload(formData, inviteUsersSchema);
  if (!parsed.ok) return parsed.state;
  const refused = await invitePeople(admin, parsed.data);
  if (refused) return refused;
  revalidatePath(USERS_PATH);
  redirect(USERS_PATH);
}

/** A pending invitation's ⋮ > Resend: another 14 days, and the email again. */
export async function resendInvitationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const admin = await requireAdminAction();
  if (!admin) return FORBIDDEN;
  const parsed = invitationId.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: "Invalid request." };
  if (await overInviteLimit(admin.id)) return RATE_LIMITED;
  const address = await invitedAddress(getDb(), parsed.data.invitationId);
  if (address && (await overTrialInvites(getDb(), [address]))) return TRIAL_LIMITED;
  const renewed = await renewInstanceInvitation(getDb(), admin.id, parsed.data.invitationId, Date.now(), await requestAuditSource(admin));
  revalidatePath(USERS_PATH);
  if (!renewed) return GONE;
  const env = await organizationEnv(getDb(), getEnv());
  await enqueue("emailSend", sealEmail(cipherFromEnv(env), instanceInvitationEmail({ ...env, appUrl: await organizationAppUrl() }, renewed, renewed.email)));
  logger.info("admin.invitation_resent", { actorId: admin.id, invitationId: parsed.data.invitationId });
  return { status: "success", message: `Invitation sent again to ${renewed.email}.` };
}

/** A pending invitation's ⋮ > Revoke: the address can no longer sign up through it. */
export async function revokeInvitationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const admin = await requireAdminAction();
  if (!admin) return FORBIDDEN;
  const parsed = invitationId.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: "Invalid request." };
  const revoked = await revokeInstanceInvitation(getDb(), parsed.data.invitationId, await requestAuditSource(admin));
  revalidatePath(USERS_PATH);
  if (!revoked) return GONE;
  logger.info("admin.invitation_revoked", { actorId: admin.id, invitationId: parsed.data.invitationId });
  return { status: "success", message: "Invitation revoked." };
}
