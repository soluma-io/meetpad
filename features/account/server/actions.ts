"use server";

import { getDb } from "@/db/client";
import { getIntegrationDeps } from "@/features/calendars/server/runtime";
import { syncCancelled } from "@/features/calendars/server/sync";
import { deletionEmails, deletionPayments } from "@/features/payments/server/runtime";
import type { ActionState } from "@/lib/actions";
import { requireUser } from "@/lib/auth/session";
import { logger } from "@/lib/logger";
import { AccountDeletionStopped, deleteAccount } from "./service";

const PAYMENTS_OFF = "Your bookings have payments to refund or close, but payments are switched off on this server. Ask an administrator to turn them on, then delete your account again.";
const PROVIDER_FAILED =
  "Your account was not deleted: Stripe did not accept every refund or checkout close. Your upcoming bookings are cancelled and their attendees told. Try again in a few minutes; if it keeps failing, ask an administrator.";

const LAST_ADMIN = "You are the only administrator. Make someone else an administrator first, then delete your account.";

export async function deleteAccountAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  // Account security: never by an administrator signed in as the member (ADM-016).
  const user = await requireUser({ access: "account" });
  const confirmation = String(formData.get("confirm") ?? "").trim().toLowerCase();
  if (confirmation !== user.email.toLowerCase()) {
    return { status: "error", message: "Type your email address exactly to confirm.", fieldErrors: { confirm: "Doesn't match" } };
  }
  // External events/meetings must go before the credentials are deleted with the account.
  const db = getDb();
  let result;
  try {
    result = await deleteAccount(db, user.id, Date.now(), {
      payments: await deletionPayments(db),
      emails: await deletionEmails(),
      cleanupExternal: (bookingId) => syncCancelled(getIntegrationDeps(), bookingId),
    });
  } catch (error) {
    if (!(error instanceof AccountDeletionStopped)) throw error;
    // Refused before anything changed: an organization keeps someone who can administer it.
    if (error.reason === "last_admin") return { status: "error", message: LAST_ADMIN };
    // The bookings it cancelled before it stopped are cancelled for good; their attendees' emails are queued.
    logger.warn("account.delete_stopped", { reason: error.reason, ...error.unsettled, cancelledBookings: error.cancelled });
    return { status: "error", message: error.reason === "payments_off" ? PAYMENTS_OFF : PROVIDER_FAILED };
  }
  // The attendees' cancellation emails were queued as each booking was cancelled.
  const { cancelled } = result;
  logger.info("account.deleted", { cancelledBookings: cancelled });
  // The client does a full page load afterwards so no state of the deleted account survives.
  return { status: "success", message: "Your account was deleted." };
}
