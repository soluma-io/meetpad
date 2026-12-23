"use server";

import { revalidatePath } from "next/cache";
import { invalidatePublicContext } from "@/features/bookings/server/public-context";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { type ActionState, parsePayload } from "@/lib/actions";
import { requireUser } from "@/lib/auth/session";
import { sessionActor } from "@/features/teams/server/actor";
import { z } from "zod";
import { ConnectionError, setEventTypeCalendars } from "@/features/calendars/server/connections";
import { forgetCachedBusy } from "@/features/calendars/server/runtime";
import { eventTypeFormSchema } from "../schemas";
import { deleteErrorCode } from "../delete-errors";
import {
  createEventType,
  deleteEventType,
  duplicateEventType,
  EventTypeError,
  moveEventType,
  setEventTypeEnabled,
  updateEventType,
} from "./service";

const MESSAGES: Record<EventTypeError["code"], ActionState> = {
  SLUG_TAKEN: { status: "error", message: "Please fix the highlighted fields.", fieldErrors: { slug: "You already use this URL" } },
  SCHEDULE_NOT_FOUND: { status: "error", message: "Please fix the highlighted fields.", fieldErrors: { scheduleId: "Schedule not found" } },
  NOT_FOUND: { status: "error", message: "This event type no longer exists." },
  MANAGED_COPY: {
    status: "error",
    message: "Your team set up this event type for you, so only the team's managers can delete or duplicate it. You can turn it off.",
  },
  HAS_UPCOMING_BOOKINGS: {
    status: "error",
    message: "This event type has upcoming bookings. Turn it off instead, or cancel those bookings first.",
  },
};

const calendarSettingsSchema = z
  .object({
    calendarSettings: z
      .object({ conflictCalendarIds: z.array(z.string().max(64)).max(50), destinationCalendarId: z.string().max(64).nullable() })
      .default({ conflictCalendarIds: [], destinationCalendarId: null }),
  })
  .transform((v) => v.calendarSettings);

async function saveCalendars(userId: string, eventTypeId: string, formData: FormData): Promise<ActionState | null> {
  const parsed = parsePayload(formData, calendarSettingsSchema);
  if (!parsed.ok) return parsed.state;
  try {
    await setEventTypeCalendars(getDb(), userId, eventTypeId, parsed.data);
    await forgetCachedBusy(userId);
    return null;
  } catch (error) {
    if (error instanceof ConnectionError) {
      return { status: "error", message: "Please fix the highlighted fields.", fieldErrors: { destinationCalendarId: "Pick a writable calendar you own" } };
    }
    throw error;
  }
}

async function run(fn: () => Promise<void>): Promise<ActionState | null> {
  try {
    await fn();
    return null;
  } catch (error) {
    if (error instanceof EventTypeError) return MESSAGES[error.code];
    throw error;
  }
}

export async function createEventTypeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parsePayload(formData, eventTypeFormSchema);
  if (!parsed.ok) return parsed.state;
  let id = "";
  const failed = await run(async () => {
    id = await createEventType(getDb(), user.id, parsed.data, { defaultReminder: true });
  });
  if (failed) return failed;
  const calendarsFailed = await saveCalendars(user.id, id, formData);
  if (calendarsFailed) return calendarsFailed;
  invalidatePublicContext();
  revalidatePath("/event-types");
  // On into its editor: the rest of its settings are there.
  redirect(`/event-types/${id}/basics`);
}

export async function saveEventTypeAction(id: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parsePayload(formData, eventTypeFormSchema);
  if (!parsed.ok) return parsed.state;
  const failed = (await run(() => updateEventType(getDb(), user.id, id, parsed.data))) ?? (await saveCalendars(user.id, id, formData));
  if (failed) return failed;
  invalidatePublicContext();
  revalidatePath("/event-types");
  // Every section of the editor (and its sidebar) reads the saved event type.
  revalidatePath(`/event-types/${id}`, "layout");
  return { status: "success", message: "Event type saved." };
}

export async function toggleEventTypeAction(id: string, enabled: boolean): Promise<void> {
  const user = await requireUser();
  await run(() => setEventTypeEnabled(getDb(), user.id, id, enabled));
  invalidatePublicContext();
  revalidatePath("/event-types");
}

export async function duplicateEventTypeAction(id: string): Promise<void> {
  const user = await requireUser();
  let refused: EventTypeError["code"] | null = null;
  try {
    await duplicateEventType(getDb(), sessionActor(user), id);
  } catch (error) {
    if (!(error instanceof EventTypeError)) throw error;
    refused = error.code;
  }
  invalidatePublicContext();
  revalidatePath("/event-types");
  // A team's managed copy: the list says why (a code, never text, as for a refused delete).
  if (refused === "MANAGED_COPY") redirect(`/event-types?error=${deleteErrorCode(refused)}`);
}

export async function deleteEventTypeAction(id: string): Promise<void> {
  const user = await requireUser();
  let refused: EventTypeError["code"] | null = null;
  try {
    await deleteEventType(getDb(), sessionActor(user), id);
  } catch (error) {
    if (!(error instanceof EventTypeError)) throw error;
    refused = error.code;
  }
  invalidatePublicContext();
  revalidatePath("/event-types");
  // A code, never text: the list shows only the messages it knows (delete-errors.ts).
  redirect(refused ? `/event-types?error=${deleteErrorCode(refused)}` : "/event-types");
}

export async function moveEventTypeAction(id: string, direction: "up" | "down"): Promise<void> {
  const user = await requireUser();
  await run(() => moveEventType(getDb(), user.id, id, direction));
  invalidatePublicContext();
  revalidatePath("/event-types");
}
