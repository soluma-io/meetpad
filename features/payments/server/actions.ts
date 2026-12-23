"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { type ActionState, parsePayload } from "@/lib/actions";
import { currentAuditActor, requireAdminAction, requireUser } from "@/lib/auth/session";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { paymentKeysSchema } from "../schemas";
import { clearPaymentSettings, envKeysApply, savePaymentSettings } from "./config";
import { markPaymentReviewed } from "./review";

/**
 * Settings > Payments (PAY-001): an administrator saves or removes the organization's Stripe keys.
 * Admins only, checked here. The keys are sealed before they are stored and never come back to
 * the browser; the page shows only their last characters.
 */

const FORBIDDEN: ActionState = { status: "error", message: "Only instance administrators can change these settings." };
const FROM_ENV: ActionState = { status: "error", message: "The Stripe keys are set in the server environment. Change them there." };

/** The `default` organization's keys may come from the environment; no other organization's do. */
const fromEnv = () => envKeysApply(getEnv());

const PAYMENTS_PATH = "/settings/payments";

const refresh = () => {
  revalidatePath(PAYMENTS_PATH);
  // The editors' Payment section and the booking pages ask whether payments are available.
  revalidatePath("/", "layout");
};

export async function savePaymentKeysAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const admin = await requireAdminAction();
  if (!admin) return FORBIDDEN;
  if (await fromEnv()) return FROM_ENV;
  const parsed = parsePayload(formData, paymentKeysSchema);
  if (!parsed.ok) return parsed.state;
  await savePaymentSettings(getDb(), cipherFromEnv(getEnv()), parsed.data, admin.id);
  logger.info("payments.settings_saved", { actorId: admin.id });
  refresh();
  return { status: "success", message: "Stripe is connected." };
}

export async function disconnectPaymentsAction(): Promise<ActionState> {
  const admin = await requireAdminAction();
  if (!admin) return FORBIDDEN;
  if (await fromEnv()) return FROM_ENV;
  await clearPaymentSettings(getDb(), admin.id);
  logger.info("payments.settings_cleared", { actorId: admin.id });
  refresh();
  return { status: "success", message: "Stripe is disconnected." };
}

/**
 * "Mark as checked" on a payment Stripe charged at another amount than the price: from the
 * booking's sheet (a host of the booking) or from Settings > Payments (an administrator).
 */
export async function markPaymentReviewedAction(paymentId: string): Promise<ActionState> {
  const user = await requireUser();
  if (typeof paymentId !== "string" || !paymentId || paymentId.length > 64) return { status: "error", message: "Invalid request." };
  // An impersonated session never counts as an administrator.
  const admin = (await requireAdminAction()) !== null;
  const actor = (await currentAuditActor()) ?? { id: user.id };
  const ok = await markPaymentReviewed(getDb(), { paymentId, userId: user.id, admin, actor, now: Date.now() });
  if (!ok) return { status: "error", message: "This payment can't be marked as checked." };
  revalidatePath("/bookings");
  revalidatePath("/home");
  revalidatePath(PAYMENTS_PATH);
  return { status: "success" };
}
