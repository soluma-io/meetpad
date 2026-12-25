"use server";

import { eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fromDrizzle } from "pg-boss";
import { getDb, type Tx } from "@/db/client";
import { user as userTable } from "@/db/schema";
import { requestAuditSource } from "@/features/audit/server/request";
import { invalidatePublicContext } from "@/features/bookings/server/public-context";
import { eventTypeFormSchema } from "@/features/event-types/schemas";
import { type ActionState, parsePayload } from "@/lib/actions";
import { requireUser } from "@/lib/auth/session";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { organizationEnv } from "@/features/instance/server/service";
import { getEnv } from "@/lib/env";
import { enqueue } from "@/lib/jobs/enqueue";
import { sealEmail } from "@/lib/jobs/queues";
import { logger } from "@/lib/logger";
import { z } from "zod";
import { periodLimitsSchema } from "@/features/settings/schemas";
import { hostsSchema, managedSchema, removeMemberSchema, SCHEDULING_TYPES, type SchedulingType, takeOverForSchema, teamFormSchema, type ManagedState } from "../schemas";
import { TeamError } from "./access";
import { isAdmin, sessionActor } from "./actor";
import { audited } from "./audited";
import { createTeamEventType, type TakenOver, deleteTeamEventType, setHosts, setManaged, setTeamEventTypeEnabled, SlugClash, type SlugClashItem, updateTeamEventType } from "./event-types";
import { invitationEmail } from "./invitation-email";
import { leaveTeam, rehearseLeave, removeMember } from "./removal";
import { hitAccountLimit } from "@/lib/auth/lockout";
import { acceptInvitation, addMember, cancelInvitation, createTeam, declineInvitation, deleteTeam, inviteMember, setManager, updateTeam, updateTeamLimits } from "./service";
import { organizationAppUrl } from "@/lib/tenant/origin";

/** Team server actions (TEAM-001…008). Authentication here; who may do what is checked in the services. */

const FAILED = "Please fix the highlighted fields.";
/** Why the last manager may not leave; the page shows the same line beside its Leave. */
const LAST_MANAGER = "You are this team's only manager. Ask an administrator to make someone else a manager first.";

const MESSAGES: Record<TeamError["code"], ActionState> = {
  NOT_FOUND: { status: "error", message: "This team or item no longer exists." },
  FORBIDDEN: { status: "error", message: "Your role in this team doesn't allow that." },
  SLUG_TAKEN: { status: "error", message: FAILED, fieldErrors: { slug: "This URL is already taken" } },
  ALREADY_MEMBER: { status: "error", message: FAILED, fieldErrors: { email: "Already a member of this team", userId: "Already a member of this team" } },
  INVITATION_NOT_FOUND: { status: "error", message: "This invitation is no longer valid." },
  MEMBER_NOT_FOUND: { status: "error", message: "This person is no longer a member." },
  NOT_A_HOST: { status: "error", message: "Hosts must be members of the team." },
  EMAIL_NOT_VERIFIED: { status: "error", message: "Verify your email address first." },
  RATE_LIMITED: { status: "error", message: "Too many invitations. Please wait a while, or cancel pending ones first." },
  LAST_MANAGER: { status: "error", message: LAST_MANAGER },
  LOCKED: { status: "error", message: "Something else is changing these bookings just now. Try again in a moment." },
  NOT_TEAM_SCHEDULE: { status: "error", message: FAILED, fieldErrors: { scheduleId: "Pick one of this team's schedules." } },
  MANAGED_SCHEDULE: { status: "error", message: FAILED, fieldErrors: { scheduleId: "A managed event type can't use a team schedule: each member's copy keeps their own hours." } },
};

const message = (error: TeamError): ActionState => {
  if (error.code === "FORBIDDEN" && error.detail === "has_upcoming_bookings") {
    return { status: "error", message: "There are upcoming bookings. Turn it off instead, or cancel those bookings first." };
  }
  return MESSAGES[error.code];
};

async function run(fn: () => Promise<void>, success?: string): Promise<ActionState> {
  try {
    await fn();
    return success ? { status: "success", message: success } : { status: "idle" };
  } catch (error) {
    if (error instanceof TeamError) return message(error);
    throw error;
  }
}

const teamPath = (teamId: string) => `/teams/${teamId}`;


const inviteInput = z.object({ email: z.string().trim().toLowerCase().email("Enter a valid email").max(254) });
const addMemberInput = z.object({ userId: z.string().min(1).max(64), isManager: z.boolean().default(false) });
const managerInput = z.object({ userId: z.string().min(1).max(64), isManager: z.boolean() });
const limitsInput = z.object({ bookingLimits: periodLimitsSchema, durationLimits: periodLimitsSchema });

// ---------------------------------------------------------------------------- teams

/** Admins only: teams are part of how the organization is set up. */
export async function createTeamAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parsePayload(formData, teamFormSchema);
  if (!parsed.ok) return parsed.state;
  const actor = sessionActor(user);
  if (!isAdmin(actor)) return MESSAGES.FORBIDDEN;
  let id = "";
  const state = await run(async () => {
    id = await createTeam(getDb(), actor.id, parsed.data, await requestAuditSource(user));
  });
  if (state.status === "error") return state;
  redirect(teamPath(id));
}

export async function updateTeamAction(teamId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parsePayload(formData, teamFormSchema);
  if (!parsed.ok) return parsed.state;
  const actor = await audited(user);
  const state = await run(() => updateTeam(getDb(), actor, teamId, parsed.data), "Team saved.");
  invalidatePublicContext();
  revalidatePath(teamPath(teamId));
  return state;
}

/** TEAM-017: the per-host limits, for the team's admins and managers. */
export async function saveTeamLimitsAction(teamId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parsePayload(formData, limitsInput);
  if (!parsed.ok) return parsed.state;
  const actor = await audited(user);
  const state = await run(() => updateTeamLimits(getDb(), actor, teamId, parsed.data), "Saved.");
  invalidatePublicContext();
  revalidatePath(teamPath(teamId));
  return state;
}

export async function deleteTeamAction(teamId: string, _prev: ActionState): Promise<ActionState> {
  const user = await requireUser();
  const actor = await audited(user);
  const state = await run(() => deleteTeam(getDb(), actor, teamId, Date.now()));
  if (state.status === "error") return state;
  invalidatePublicContext();
  redirect("/teams");
}

// ---------------------------------------------------------------------------- members

export async function inviteMemberAction(teamId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parsePayload(formData, inviteInput);
  if (!parsed.ok) return parsed.state;
  const actor = await audited(user);
  const state = await run(async () => {
    const invite = await inviteMember(getDb(), actor, teamId, parsed.data, Date.now());
    const env = await organizationEnv(getDb(), getEnv());
    await enqueue("emailSend", sealEmail(cipherFromEnv(env), invitationEmail({ ...env, appUrl: await organizationAppUrl() }, invite, parsed.data.email)));
  }, `Invitation sent to ${parsed.data.email}.`);
  revalidatePath(teamPath(teamId));
  return state;
}

export async function cancelInvitationAction(teamId: string, invitationId: string): Promise<void> {
  const user = await requireUser();
  const actor = await audited(user);
  await run(() => cancelInvitation(getDb(), actor, teamId, invitationId));
  revalidatePath(teamPath(teamId));
}

export async function respondToInvitationAction(invitationId: string, accept: boolean, _prev: ActionState): Promise<ActionState> {
  const user = await requireUser();
  const invitee = { id: user.id, email: user.email, emailVerified: user.emailVerified };
  const source = accept ? await requestAuditSource(user) : undefined;
  const state = await run(async () => {
    if (accept) await acceptInvitation(getDb(), invitee, invitationId, Date.now(), source);
    else await declineInvitation(getDb(), invitee, invitationId, Date.now());
  });
  if (state.status === "error") return state;
  // A team member does not open the team's page (only its admins and managers do): stay where they are.
  revalidatePath("/", "layout");
  return { status: "success", message: accept ? "You joined the team." : "Invitation declined." };
}

/** Admins add an existing account to the team; it joins at once. */
export async function addMemberAction(teamId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parsePayload(formData, addMemberInput);
  if (!parsed.ok) return parsed.state;
  const actor = await audited(user);
  const state = await run(() => addMember(getDb(), actor, teamId, parsed.data.userId, { isManager: parsed.data.isManager }), "Saved.");
  invalidatePublicContext();
  revalidatePath(teamPath(teamId));
  return state;
}

/** Admins mark a team member as a manager of the team, or not (themselves included). */
export async function setManagerAction(teamId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parsePayload(formData, managerInput);
  if (!parsed.ok) return parsed.state;
  const actor = await audited(user);
  const state = await run(() => setManager(getDb(), actor, teamId, parsed.data.userId, parsed.data.isManager), "Saved.");
  revalidatePath(teamPath(teamId));
  return state;
}

/** Follow-ups run in the removal transaction: emails and calendar moves through the booking job. */
const bookingJob = (event: "cancelled" | "reassigned") => async (tx: Tx, row: { id: string }, previousOrganizerId?: string) => {
  await enqueue("bookingProcess", { bookingId: row.id, event, ...(previousOrganizerId && { previousOrganizerId }) }, { db: fromDrizzle(tx, sql) });
};

export async function removeMemberAction(teamId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parsePayload(formData, removeMemberSchema);
  if (!parsed.ok) return parsed.state;
  let summary = "";
  const actor = await audited(user);
  const state = await run(async () => {
    const result = await removeMember(
      getDb(),
      { actorId: actor, teamId, userId: parsed.data.userId, futureBookings: parsed.data.futureBookings, now: Date.now() },
      { onCancelled: bookingJob("cancelled"), onReassigned: bookingJob("reassigned") },
    );
    logger.info("team.member_removed", { teamId, ...result });
    summary = `Removed. ${result.reassigned} booking(s) reassigned, ${result.cancelled} cancelled.`;
  });
  if (state.status === "error") return state;
  invalidatePublicContext();
  revalidatePath(teamPath(teamId));
  return { status: "success", message: summary };
}

// ---------------------------------------------------------------------------- leaving

const LEAVE_PREVIEW_LIMIT = { windowMs: 10 * 60_000, max: 30 };
const TRY_LATER = "Too many attempts. Please wait a while and try again.";

/** What leaving would do now, for Leave's confirmation: how many of the person's future team bookings go to another host, and how many are cancelled. */
export type LeavePreview = { status: "ok"; reassigned: number; cancelled: number } | { status: "error"; message: string };

export async function previewLeaveAction(teamId: string): Promise<LeavePreview> {
  // Only reads (its transaction is rolled back): an administrator signed in as the person may look.
  const user = await requireUser({ access: "read" });
  // Each look rehearses the leave under the team's locks: a few a minute is plenty for a person.
  if (await hitAccountLimit(getDb(), { key: `leave-preview:${user.id}`, ...LEAVE_PREVIEW_LIMIT })) return { status: "error", message: TRY_LATER };
  try {
    const result = await rehearseLeave(getDb(), { actor: sessionActor(user), teamId, now: Date.now() });
    return { status: "ok", ...result };
  } catch (error) {
    if (error instanceof TeamError) return { status: "error", message: message(error).message ?? MESSAGES.FORBIDDEN.message! };
    throw error;
  }
}

/** Leaves the team (anyone in it but its last manager), then goes to Teams, which leads Home when no team is left. */
export async function leaveTeamAction(teamId: string, _prev: ActionState, _formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const actor = await audited(user);
  const state = await run(async () => {
    const result = await leaveTeam(getDb(), { actor, teamId, now: Date.now() }, { onCancelled: bookingJob("cancelled"), onReassigned: bookingJob("reassigned") });
    logger.info("team.member_left", { teamId, ...result });
  });
  if (state.status === "error") return state;
  invalidatePublicContext();
  revalidatePath("/teams");
  redirect("/teams");
}

// ---------------------------------------------------------------------------- team event types

export async function createTeamEventTypeAction(teamId: string, type: SchedulingType, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  if (!SCHEDULING_TYPES.includes(type)) return { status: "error", message: "Unknown event type kind." };
  const parsed = parsePayload(formData, eventTypeFormSchema);
  if (!parsed.ok) return parsed.state;
  let id = "";
  const state = await run(async () => {
    id = await createTeamEventType(getDb(), sessionActor(user), teamId, type, parsed.data);
  });
  if (state.status === "error") return state;
  invalidatePublicContext();
  redirect(`${teamPath(teamId)}/event-types/${id}`);
}

export async function saveTeamEventTypeAction(teamId: string, id: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parsePayload(formData, eventTypeFormSchema);
  if (!parsed.ok) return parsed.state;
  const state = await run(() => updateTeamEventType(getDb(), sessionActor(user), teamId, id, parsed.data), "Event type saved.");
  invalidatePublicContext();
  revalidatePath(`${teamPath(teamId)}/event-types/${id}`, "layout");
  return state;
}

export async function toggleTeamEventTypeAction(teamId: string, id: string, enabled: boolean): Promise<ActionState> {
  const user = await requireUser();
  const state = await run(() => setTeamEventTypeEnabled(getDb(), sessionActor(user), teamId, id, enabled));
  invalidatePublicContext();
  revalidatePath(teamPath(teamId));
  return state;
}

export async function deleteTeamEventTypeAction(teamId: string, id: string, _prev: ActionState): Promise<ActionState> {
  const user = await requireUser();
  const state = await run(() => deleteTeamEventType(getDb(), sessionActor(user), teamId, id, Date.now()));
  if (state.status === "error") return state;
  invalidatePublicContext();
  redirect(teamPath(teamId));
}

export async function saveHostsAction(teamId: string, id: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parsePayload(formData, hostsSchema);
  if (!parsed.ok) return parsed.state;
  const state = await run(() => setHosts(getDb(), sessionActor(user), teamId, id, { ...parsed.data, now: Date.now() }), "Hosts saved.");
  invalidatePublicContext();
  revalidatePath(`${teamPath(teamId)}/event-types/${id}`, "layout");
  return state;
}

/** "Saved." with how many copies stayed for their upcoming bookings, in the singular or the plural. */
const copiesKept = (count: number) =>
  count === 1
    ? `Saved. ${count} member copy with upcoming bookings was kept as a personal event type.`
    : `Saved. ${count} member copies with upcoming bookings were kept as personal event types.`;

export async function saveManagedAction(teamId: string, id: string, _prev: ActionState, formData: FormData): Promise<ManagedState> {
  const user = await requireUser();
  const parsed = parsePayload(formData, managedSchema);
  if (!parsed.ok) return parsed.state;
  // The person's answer for this save only (see takeOverForSchema); a form posted without it takes nothing over.
  const agreed = takeOverForSchema.safeParse(formData.getAll("takeOverFor"));
  if (!agreed.success) return { status: "error", message: "The form could not be read. Please reload and try again." };
  let detached: string[] = [];
  let matched = 0;
  let clashes: SlugClashItem[] = [];
  let leftOut: SlugClashItem[] = [];
  // Read before the save's transaction, which holds the template's lock while it queues the mails.
  const mail = { cipher: cipherFromEnv(getEnv()), appUrl: await organizationAppUrl() };
  const state = await run(async () => {
    try {
      ({ detached, matched, leftOut } = await setManaged(getDb(), sessionActor(user), teamId, id, {
        ...parsed.data,
        takeOverFor: agreed.data,
        onTakeOver: (tx, takenOver) => emailTakeovers(tx, takenOver, mail),
        now: Date.now(),
      }));
    } catch (error) {
      if (error instanceof SlugClash) clashes = error.clashes;
      throw error;
    }
  }, "Assignments saved.");
  invalidatePublicContext();
  revalidatePath(`${teamPath(teamId)}/event-types/${id}`, "layout");
  if (clashes.length) {
    // Beside each of them in the list (the screen words it from `clashes`); the API's word for the field.
    return { status: "error", message: FAILED, fieldErrors: Object.fromEntries(clashes.map((c) => [`assignees.${c.userId}`, "This URL is already taken"])), clashes };
  }
  if (state.status !== "success") return state;
  // Members "every team member" left out, as when they joined: named in the list with the offer, the rest saved.
  const named = leftOut.length ? { clashes: leftOut } : {};
  return detached.length ? { status: "success", message: copiesKept(detached.length), matched, ...named } : { ...state, matched, ...named };
}

/**
 * One email per member whose event type was renamed for a managed template, queued in the save's transaction:
 * the rename and its mail are kept or dropped together.
 */
async function emailTakeovers(tx: Tx, takenOver: TakenOver[], { cipher, appUrl }: { cipher: ReturnType<typeof cipherFromEnv>; appUrl: string }): Promise<void> {
  for (const t of takenOver) {
    const [member] = await tx.select({ email: userTable.email }).from(userTable).where(eq(userTable.id, t.userId));
    if (!member) continue;
    await enqueue(
      "emailSend",
      sealEmail(cipher, {
        to: member.email,
        template: "event-type-renamed",
        props: { oldSlug: t.oldSlug, newSlug: t.newSlug, url: `${appUrl}/event-types/${t.eventTypeId}` },
      }),
      { db: fromDrizzle(tx, sql) },
    );
  }
}
