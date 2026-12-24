"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { requestAuditSource } from "@/features/audit/server/request";
import { type ActionState, fieldErrors } from "@/lib/actions";
import { requireUser } from "@/lib/auth/session";
import { oooFormSchema } from "../schemas";
import { createOoo, deleteOoo, OooError, type OooErrorCode, updateOoo } from "./service";

/**
 * Out-of-office server actions (AVL-009): a person's own days away on their Time off page, and a member's
 * on a team's Availability tab (`subjectId`). Who may act for whom is the service's rule, the one the API
 * keeps: yourself, or anyone in a team you manage. An entry or a person the signed-in person may not
 * touch answers as one that does not exist.
 */

const GONE: ActionState = { status: "error", message: "This entry or person no longer exists." };

const MESSAGES: Record<Exclude<OooErrorCode, "IN_PAST">, ActionState> = {
  NOT_FOUND: GONE,
  FORBIDDEN: GONE,
  OVERLAPS: { status: "error", message: "Please fix the highlighted fields.", fieldErrors: { startDate: "This overlaps another out-of-office entry" } },
  BAD_FORWARD: { status: "error", message: "Please fix the highlighted fields.", fieldErrors: { forwardToUserId: "Pick a teammate from one of your teams" } },
};

/** The refusal as the page shows it: a day already over is said at that day's field. */
function refusal(error: OooError): ActionState {
  if (error.code !== "IN_PAST") return MESSAGES[error.code];
  return { status: "error", message: "Please fix the highlighted fields.", fieldErrors: { [error.field ?? "endDate"]: "Pick today or a later day" } };
}

const text = (formData: FormData, key: string): string => String(formData.get(key) ?? "").trim();
const orNull = (value: string): string | null => (value === "" ? null : value);

function readForm(formData: FormData) {
  return oooFormSchema.safeParse({
    startDate: text(formData, "startDate"),
    endDate: text(formData, "endDate"),
    reason: text(formData, "reason") || undefined,
    notes: orNull(text(formData, "notes")),
    forwardToUserId: orNull(text(formData, "forwardToUserId")),
  });
}

async function run(fn: () => Promise<void>, success: string): Promise<ActionState> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof OooError) return refusal(error);
    throw error;
  }
  revalidatePath("/availability/time-off");
  revalidatePath("/teams/[id]", "page");
  return { status: "success", message: success };
}

export async function createOooAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireUser();
  const parsed = readForm(formData);
  if (!parsed.success) return { status: "error", message: "Please fix the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  // Whose days: the signed-in person's, unless a team's tab names a member.
  const subjectId = text(formData, "subjectId") || actor.id;
  if (subjectId.length > 64) return GONE;
  const source = await requestAuditSource(actor);
  return run(async () => void (await createOoo(getDb(), actor.id, subjectId, parsed.data, { now: Date.now() }, {}, source)), "Out of office saved.");
}

export async function updateOooAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireUser();
  const id = text(formData, "id");
  if (!id || id.length > 64) return GONE;
  const parsed = readForm(formData);
  if (!parsed.success) return { status: "error", message: "Please fix the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  const source = await requestAuditSource(actor);
  return run(() => updateOoo(getDb(), actor.id, id, parsed.data, { now: Date.now() }, source), "Out of office updated.");
}

export async function deleteOooAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireUser();
  const id = text(formData, "id");
  if (!id || id.length > 64) return GONE;
  const source = await requestAuditSource(actor);
  return run(() => deleteOoo(getDb(), actor.id, id, source), "Out of office removed.");
}
