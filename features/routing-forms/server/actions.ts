"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db/client";
import { type ActionState, parsePayload } from "@/lib/actions";
import { requireUser } from "@/lib/auth/session";
import { clientIp, overAddressLimit, overLimit } from "@/lib/security/public-limits";
import { visitorPausedText } from "@/features/hosted/server/pause";
import { formHref, formsListHref } from "../paths";
import { routingFormSchema } from "../schemas";
import { createForm, deleteForm, getManagedForm, RoutingError, setFormDisabled, submitResponse, type RoutingTarget, updateForm } from "./service";
import { sessionActor } from "@/features/teams/server/actor";

const FIX: ActionState = { status: "error", message: "Please fix the highlighted fields." };

function stateFor(error: RoutingError): ActionState {
  switch (error.code) {
    case "NOT_FOUND":
      return { status: "error", message: "This routing form no longer exists." };
    case "INVALID_TARGET":
    case "INVALID_ANSWERS":
      return { ...FIX, fieldErrors: error.fieldErrors };
    case "PAUSED":
      return { status: "error", message: visitorPausedText() };
  }
}

/** Where a form is listed: a personal form on Routing forms, a team's on its team page. */
const listPath = (teamId: string | null) => (teamId === null ? "/routing-forms" : `/teams/${teamId}`);

/** The list a form appears on and the form's own page (under its team for a team's form). */
function revalidateForm(id: string, teamId: string | null): void {
  revalidatePath(listPath(teamId));
  revalidatePath(formHref({ id, teamId }));
}

/**
 * Creates a form owned by the person (`teamId` null) or by a team they run; the service checks
 * the team again. The page binds the owner, so a new form never changes hands on the way.
 */
export async function createRoutingFormAction(teamId: string | null, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parsePayload(formData, routingFormSchema);
  if (!parsed.ok) return parsed.state;
  let id: string;
  try {
    id = await createForm(getDb(), sessionActor(user), teamId, parsed.data);
  } catch (error) {
    if (error instanceof RoutingError) return stateFor(error);
    throw error;
  }
  revalidatePath(listPath(teamId));
  redirect(formHref({ id, teamId }));
}

export async function saveRoutingFormAction(id: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parsePayload(formData, routingFormSchema);
  if (!parsed.ok) return parsed.state;
  const db = getDb();
  const actor = sessionActor(user);
  let teamId: string | null;
  try {
    ({ teamId } = await getManagedForm(db, actor, id));
    await updateForm(db, actor, id, parsed.data);
  } catch (error) {
    if (error instanceof RoutingError) return stateFor(error);
    throw error;
  }
  revalidateForm(id, teamId);
  return { status: "success", message: "Saved." };
}

const acceptingSchema = z.object({ id: z.string().min(1).max(64), accepting: z.boolean() });

/** The overview's "Accepting" switch: opens or closes a form without saving the whole builder. */
export async function setRoutingFormAcceptingAction(id: string, accepting: boolean): Promise<ActionState> {
  const user = await requireUser();
  const parsed = acceptingSchema.safeParse({ id, accepting });
  if (!parsed.success) return { status: "error", message: "That didn't work. Please try again." };
  const db = getDb();
  const actor = sessionActor(user);
  let teamId: string | null;
  try {
    ({ teamId } = await getManagedForm(db, actor, parsed.data.id));
    await setFormDisabled(db, actor, parsed.data.id, !parsed.data.accepting);
  } catch (error) {
    if (error instanceof RoutingError) return stateFor(error);
    throw error;
  }
  revalidateForm(parsed.data.id, teamId);
  return { status: "success", message: parsed.data.accepting ? "Accepting responses." : "Closed for responses." };
}

/** Deletes a form, then goes back to the list it was on: Routing forms, or its team's Routing forms tab. */
export async function deleteRoutingFormAction(id: string): Promise<void> {
  const user = await requireUser();
  const db = getDb();
  const actor = sessionActor(user);
  let teamId: string | null = null;
  try {
    ({ teamId } = await getManagedForm(db, actor, id));
    await deleteForm(db, actor, id);
  } catch (error) {
    if (!(error instanceof RoutingError)) throw error;
  }
  revalidatePath(listPath(teamId));
  redirect(formsListHref(teamId));
}

export type SubmitState = ActionState & { target?: RoutingTarget };

/** The page sends the submitter's zone and language with the answers; submitResponse checks them. */
const submitSchema = z.object({ answers: z.record(z.string().max(40), z.unknown()), timeZone: z.unknown().optional(), locale: z.unknown().optional() });

/** Public submit (RTE-002…005): no session, rate limited per client IP and per form. */
export async function submitRoutingFormAction(formId: string, _prev: SubmitState, formData: FormData): Promise<SubmitState> {
  if ((await overAddressLimit("routing", clientIp(await headers()))) || (await overLimit("routingForm", formId.slice(0, 64)))) {
    return { status: "error", message: "Too many requests. Please wait a moment and try again." };
  }
  const parsed = parsePayload(formData, submitSchema);
  if (!parsed.ok) return parsed.state;
  try {
    const { answers, timeZone, locale } = parsed.data;
    const { target } = await submitResponse(getDb(), formId, answers, {}, { timeZone, locale });
    return { status: "success", target };
  } catch (error) {
    if (error instanceof RoutingError) return stateFor(error);
    throw error;
  }
}
