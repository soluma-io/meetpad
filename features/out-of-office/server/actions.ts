"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { outOfOffice } from "@/db/schema";
import { requestAuditSource } from "@/features/audit/server/request";
import { type ActionState, fieldErrors } from "@/lib/actions";
import { requireUser } from "@/lib/auth/session";
import { oooFormSchema } from "../schemas";
import { createOoo, deleteOoo, OooError, type OooErrorCode, updateOoo } from "./service";

/**
 * Out-of-office server actions (AVL-009) for the pages, which show a person their own days away: they act
 * for the signed-in person only. A team manager adds days for a member through the API, where the service
 * says who may act for whom.
 */

const MESSAGES: Record<Exclude<OooErrorCode, "IN_PAST">, ActionState> = {
  NOT_FOUND: { status: "error", message: "This entry or person no longer exists." },
  FORBIDDEN: { status: "error", message: "Only a team admin or owner can set this for someone else." },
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
  return { status: "success", message: success };
}

/** Whether the entry is this person's: another's answers as one that does not exist. */
async function isOwn(actorId: string, id: string): Promise<boolean> {
  const [row] = await getDb().select({ id: outOfOffice.id }).from(outOfOffice).where(and(eq(outOfOffice.id, id), eq(outOfOffice.userId, actorId)));
  return row !== undefined;
}

export async function createOooAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireUser();
  const parsed = readForm(formData);
  if (!parsed.success) return { status: "error", message: "Please fix the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  const source = await requestAuditSource(actor);
  return run(async () => void (await createOoo(getDb(), actor.id, actor.id, parsed.data, { now: Date.now() }, {}, source)), "Out of office saved.");
}

export async function updateOooAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireUser();
  const id = text(formData, "id");
  if (!id) return MESSAGES.NOT_FOUND;
  const parsed = readForm(formData);
  if (!parsed.success) return { status: "error", message: "Please fix the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  if (!(await isOwn(actor.id, id))) return MESSAGES.NOT_FOUND;
  const source = await requestAuditSource(actor);
  return run(() => updateOoo(getDb(), actor.id, id, parsed.data, { now: Date.now() }, source), "Out of office updated.");
}

export async function deleteOooAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireUser();
  const id = text(formData, "id");
  if (!id || !(await isOwn(actor.id, id))) return MESSAGES.NOT_FOUND;
  const source = await requestAuditSource(actor);
  return run(() => deleteOoo(getDb(), actor.id, id, source), "Out of office removed.");
}
