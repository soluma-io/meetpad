"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { requireOrganization } from "@/db/tenant";
import { recordAuditSafely } from "@/features/audit/server/record";
import { requestAuditSource } from "@/features/audit/server/request";
import { sourceFields } from "@/features/audit/server/source";
import type { ActionState } from "@/lib/actions";
import { requireAdminAction } from "@/lib/auth/session";
import { logger } from "@/lib/logger";
import { organizationAppUrl } from "@/lib/tenant/origin";
import { BILLING_HREF } from "../plan";
import { billingDeps, BillingError, type BillingErrorCode, openPortal, startCheckout } from "./service";

/**
 * Settings > Billing (ADR-0024): an administrator goes to Stripe to add billing or to manage it. The
 * organization is the one the request came in on, never a field of the form. Both end in a redirect
 * to Stripe, so a form posted before JavaScript loads works the same.
 */

const FORBIDDEN: ActionState = { status: "error", message: "Only administrators can change billing." };
const NO_INTERVAL: ActionState = { status: "error", message: "Choose how to pay." };
const FAILURES: Record<BillingErrorCode, ActionState> = {
  off: { status: "error", message: "Billing isn't set up here." },
  subscribed: { status: "error", message: "Your organization already has a plan. Use Manage billing to change it." },
  unavailable: { status: "error", message: "Stripe can't be reached right now. Nothing was charged. Please try again." },
};

/** Stripe sends people back here, on the organization's own host. */
const returnUrl = async (organizationId: string) => `${await organizationAppUrl(organizationId)}${BILLING_HREF}`;

/** The address to go to, or what to tell the person. */
async function attempt(work: () => Promise<{ url: string }>): Promise<{ url: string } | { failure: ActionState }> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof BillingError)) throw error;
    // The page may show less than is known now: a plan found paid while starting another.
    if (error.code === "subscribed") revalidatePath(BILLING_HREF);
    return { failure: FAILURES[error.code] };
  }
}

export async function addBillingAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const admin = await requireAdminAction();
  if (!admin) return FORBIDDEN;
  const interval = formData.get("interval");
  if (interval !== "monthly" && interval !== "yearly") return NO_INTERVAL;
  const organizationId = await requireOrganization();
  const result = await attempt(async () =>
    startCheckout(getDb(), organizationId, { interval, email: admin.email, returnUrl: await returnUrl(organizationId) }, billingDeps()),
  );
  if ("failure" in result) return result.failure;
  logger.info("billing.checkout_opened", { organizationId, actorId: admin.id, interval });
  await recordAuditSafely(getDb(), { action: "billing.checkout_opened", ...sourceFields(await requestAuditSource(admin)), data: { interval } });
  redirect(result.url);
}

export async function manageBillingAction(): Promise<ActionState> {
  const admin = await requireAdminAction();
  if (!admin) return FORBIDDEN;
  const organizationId = await requireOrganization();
  const result = await attempt(async () => openPortal(getDb(), organizationId, { returnUrl: await returnUrl(organizationId) }, billingDeps()));
  if ("failure" in result) return result.failure;
  logger.info("billing.portal_opened", { organizationId, actorId: admin.id });
  redirect(result.url);
}
