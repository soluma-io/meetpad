import type { DbOrTx } from "@/db/client";
import { funnelEvent } from "@/db/schema";
import { newId } from "@/lib/ids";
import { logger } from "@/lib/logger";

/**
 * The sign-up funnel (ADR-0024): the first time a self-serve organization takes each step. One row
 * per step in `funnel_event`, and one `funnel.step` log line, for an analytics tool to read later.
 * Nothing about a person is kept: the organization, the step and the time.
 */
export const FUNNEL_STEPS = [
  "signup_started",
  "email_verified",
  "trial_started",
  "organization_created",
  "calendar_connected",
  "first_event_shared",
  "first_booking_received",
  "teammate_invited",
  "billing_added",
] as const;
export type FunnelStep = (typeof FUNNEL_STEPS)[number];

/** Records a step for the current organization; true the first time. `at`: when it happened, when that was earlier. */
export async function recordFunnel(tx: DbOrTx, organizationId: string, step: FunnelStep, at = new Date()): Promise<boolean> {
  const rows = await tx
    .insert(funnelEvent)
    .values({ id: newId(), organizationId, step, occurredAt: at })
    .onConflictDoNothing({ target: [funnelEvent.organizationId, funnelEvent.step] })
    .returning({ id: funnelEvent.id });
  if (rows.length === 0) return false;
  logger.info("funnel.step", { organizationId, step, at: at.toISOString() });
  return true;
}
