import { getOwnerDb } from "@/db/client";
import { billingDeps } from "@/features/billing/server/service";
import { handleBillingWebhook } from "@/features/billing/server/webhook";
import { MAX_WEBHOOK_BODY, NO_STORE } from "@/features/payments/server/webhook-endpoint";

export const dynamic = "force-dynamic";

/**
 * POST /api/billing/stripe/webhook (ADR-0024): Stripe's events about MeetPad's own subscriptions,
 * signed with BILLING_STRIPE_WEBHOOK_SECRET. One endpoint for the whole server, on any of its hosts;
 * apart from the organizations' own endpoints for booking payments (/api/payments/stripe/webhook/…).
 */
export async function POST(request: Request) {
  const raw = await request.text();
  if (raw.length > MAX_WEBHOOK_BODY) return Response.json({ error: "Too large" }, { status: 413, headers: NO_STORE });
  const result = await handleBillingWebhook(getOwnerDb(), billingDeps(), raw, request.headers);
  return Response.json(result.body, { status: result.status, headers: NO_STORE });
}
