"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db/client";
import { type ActionState, parsePayload } from "@/lib/actions";
import { requireUser } from "@/lib/auth/session";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { organizationEnv } from "@/features/instance/server/service";
import { getEnv } from "@/lib/env";
import { enqueue } from "@/lib/jobs/enqueue";
import { sealEmail } from "@/lib/jobs/queues";
import { MAX_CSV_BYTES } from "../invites";
import { TeamError } from "./access";
import { audited } from "./audited";
import { invitationEmail } from "./invitation-email";
import { ALREADY_MEMBER_ROW, type CsvInviteOutcome, createInviteLink, importInvitesCsv, revokeInviteLink } from "./invites";
import { organizationAppUrl } from "@/lib/tenant/origin";

/** TEAM-019 server actions. Authentication here; who may do what is checked in the services. */

const teamPath = (teamId: string) => `/teams/${teamId}`;

const BUSY = "Something else is changing these bookings just now. Try again in a moment.";

const MESSAGES: Record<TeamError["code"], string> = {
  NOT_FOUND: "This team or item no longer exists.",
  FORBIDDEN: "Your role in this team doesn't allow that.",
  SLUG_TAKEN: "This URL is already taken.",
  ALREADY_MEMBER: "You are already a member of this team.",
  INVITATION_NOT_FOUND: "This invite link is no longer valid.",
  MEMBER_NOT_FOUND: "This person is no longer a member.",
  NOT_A_HOST: "Hosts must be members of the team.",
  EMAIL_NOT_VERIFIED: "Verify your email address first.",
  RATE_LIMITED: "Too many attempts. Please wait a while and try again.",
  LAST_MANAGER: "Your role in this team doesn't allow that.",
  LOCKED: BUSY,
  NOT_TEAM_SCHEDULE: "Pick one of this team's schedules.",
  MANAGED_SCHEDULE: "A managed event type can't use a team schedule: each member's copy keeps their own hours.",
};

async function guard<T extends ActionState>(fn: () => Promise<T>): Promise<T | ActionState> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof TeamError) return { status: "error", message: MESSAGES[error.code] };
    throw error;
  }
}

const linkSchema = z.object({
  expiresInDays: z.coerce.number().int().min(1).max(30),
  maxUses: z.number().int().min(1).max(1000).nullable(),
});

const UPLOAD_ERRORS: Partial<Record<TeamError["code"], NonNullable<CsvInviteOutcome["error"]>>> = {
  FORBIDDEN: "forbidden",
  NOT_FOUND: "gone",
  EMAIL_NOT_VERIFIED: "notVerified",
};

/**
 * Invites everyone in an uploaded CSV file and emails each invitation. Says what happened to each
 * row: invited, skipped (already in the team) or an error, with its line.
 */
export async function importInvitesCsvAction(teamId: string, _prev: CsvInviteOutcome, formData: FormData): Promise<CsvInviteOutcome> {
  const user = await requireUser();
  const none = { invited: [], skipped: [], errors: [] };
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { status: "error", error: "noFile", ...none };
  if (file.size > MAX_CSV_BYTES) return { status: "error", error: "tooLarge", ...none };
  const text = await file.text();
  let result: Awaited<ReturnType<typeof importInvitesCsv>>;
  try {
    result = await importInvitesCsv(getDb(), await audited(user), teamId, text, Date.now());
  } catch (error) {
    const known = error instanceof TeamError ? UPLOAD_ERRORS[error.code] : undefined;
    if (known) return { status: "error", error: known, ...none };
    throw error;
  }
  const env = await organizationEnv(getDb(), getEnv());
  const cipher = cipherFromEnv(env);
  const links = { ...env, appUrl: await organizationAppUrl() };
  for (const invite of result.invited) await enqueue("emailSend", sealEmail(cipher, invitationEmail(links, invite, invite.email)));
  revalidatePath(teamPath(teamId));
  const skipped = result.failed.filter((f) => f.message === ALREADY_MEMBER_ROW && f.email);
  return {
    status: "done",
    invited: result.invited.map((i) => i.email),
    skipped: skipped.map((f) => ({ line: f.line, email: f.email ?? "", reason: f.message })),
    errors: result.failed.filter((f) => !skipped.includes(f)).map((f) => ({ line: f.line, email: f.email, message: f.message })),
  };
}

export async function createInviteLinkAction(teamId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parsePayload(formData, linkSchema);
  if (!parsed.ok) return parsed.state;
  const state = await guard(async (): Promise<ActionState> => {
    await createInviteLink(getDb(), cipherFromEnv(getEnv()), await audited(user), teamId, { expiresInDays: parsed.data.expiresInDays, maxUses: parsed.data.maxUses }, Date.now());
    return { status: "success", message: "Invite link created." };
  });
  revalidatePath(teamPath(teamId));
  return state;
}

export async function revokeInviteLinkAction(teamId: string, linkId: string): Promise<void> {
  const user = await requireUser();
  await guard(async () => {
    await revokeInviteLink(getDb(), await audited(user), teamId, linkId);
    return { status: "idle" } as ActionState;
  });
  revalidatePath(teamPath(teamId));
}
