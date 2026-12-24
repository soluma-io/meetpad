"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db/client";
import { fromLegacyForm, workflowFormSchema } from "@/features/workflows/schemas";
import { createWorkflow, deleteWorkflow, setWorkflowEnabled, updateWorkflow, WorkflowError } from "@/features/workflows/server/service";
import { type ActionState, parsePayload } from "@/lib/actions";
import { parseDate } from "@/lib/availability/tz";
import { requireUser } from "@/lib/auth/session";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { invalidatePublicContext } from "@/features/bookings/server/public-context";
import { linkExpiresAt } from "../private-link-days";
import { createPrivateLink, deletePrivateLink } from "./private-links";
import { EventTypeError } from "./service";
import { sessionActor } from "@/features/teams/server/actor";

/** Event-type extras edited outside the main form: private links (EVT-015) and workflows (NTF-005). */

const path = (eventTypeId: string) => `/event-types/${eventTypeId}`;

/** A real day ("2026-02-31" is not one). */
const isDay = (value: string) => {
  try {
    parseDate(value);
    return true;
  } catch {
    return false;
  }
};
const linkSchema = z.object({ expiresAt: z.string().refine(isDay).optional().or(z.literal("")) });

export async function createPrivateLinkAction(eventTypeId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = linkSchema.safeParse({ expiresAt: formData.get("expiresAt") ?? "" });
  if (!parsed.success) return { status: "error", message: "Pick a valid expiry date." };
  // Valid through the chosen day where the owner is: the day their list shows.
  const expiresAt = parsed.data.expiresAt ? linkExpiresAt(parsed.data.expiresAt, user.timeZone) : null;
  try {
    await createPrivateLink(getDb(), cipherFromEnv(getEnv()), user.id, eventTypeId, expiresAt);
  } catch (error) {
    if (error instanceof EventTypeError) return { status: "error", message: "Couldn't create the link." };
    throw error;
  }
  revalidatePath(path(eventTypeId));
  return { status: "success", message: "Link created." };
}

export async function deletePrivateLinkAction(eventTypeId: string, id: string): Promise<void> {
  const user = await requireUser();
  await deletePrivateLink(getDb(), user.id, eventTypeId, id).catch((e) => {
    if (!(e instanceof EventTypeError)) throw e;
  });
  invalidatePublicContext();
  revalidatePath(path(eventTypeId));
}

export async function saveWorkflowAction(eventTypeId: string, workflowId: string | null, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parsePayload(formData, workflowFormSchema);
  if (!parsed.ok) return parsed.state;
  try {
    if (workflowId) await updateWorkflow(getDb(), sessionActor(user), workflowId, fromLegacyForm(parsed.data));
    else await createWorkflow(getDb(), sessionActor(user), eventTypeId, fromLegacyForm(parsed.data));
  } catch (error) {
    if (error instanceof WorkflowError) return { status: "error", message: "This workflow no longer exists." };
    throw error;
  }
  revalidatePath(path(eventTypeId));
  return { status: "success", message: "Workflow saved." };
}

export async function toggleWorkflowAction(eventTypeId: string, workflowId: string, enabled: boolean): Promise<void> {
  const user = await requireUser();
  await setWorkflowEnabled(getDb(), sessionActor(user), workflowId, enabled).catch((e) => {
    if (!(e instanceof WorkflowError)) throw e;
  });
  revalidatePath(path(eventTypeId));
}

export async function deleteWorkflowAction(eventTypeId: string, workflowId: string): Promise<void> {
  const user = await requireUser();
  await deleteWorkflow(getDb(), sessionActor(user), workflowId).catch((e) => {
    if (!(e instanceof WorkflowError)) throw e;
  });
  revalidatePath(path(eventTypeId));
}
