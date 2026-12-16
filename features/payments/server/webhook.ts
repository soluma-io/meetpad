import type { Database } from "@/db/client";
import type { Cipher } from "@/lib/crypto/encryption";
import { logger } from "@/lib/logger";
import { WebhookSignatureError } from "@/lib/payments/types";
import type { PaymentConfig } from "./config";
import { confirmPaid, markUnpaid, recordProviderRefund, type TxEnqueue } from "./service";

export type WebhookDeps = { db: Database; cipher: Cipher; config: PaymentConfig | null; enqueue: TxEnqueue; now: () => number };

type WebhookResult = { status: number; body: Record<string, unknown> };

/** The answer when there is no account to check the signature with. */
export const PAYMENTS_NOT_CONFIGURED: WebhookResult = { status: 404, body: { error: "Payments are not configured" } };

/**
 * The provider's notification (PAY-003). Only a correctly signed body is acted on; the reply is
 * 2xx once handled (or when it doesn't concern MeetPad), so the provider stops retrying.
 */
export async function handlePaymentWebhook(deps: WebhookDeps, rawBody: string, headers: Headers): Promise<WebhookResult> {
  if (!deps.config) return PAYMENTS_NOT_CONFIGURED;
  const { adapter } = deps.config;
  let event;
  try {
    event = adapter.parseWebhook(rawBody, headers, deps.config.webhookSecret, deps.now());
  } catch (error) {
    if (error instanceof WebhookSignatureError) {
      logger.warn("payment.webhook_rejected", { reason: error.message });
      return { status: 400, body: { error: "Invalid signature" } };
    }
    throw error;
  }
  if (!event) return { status: 200, body: { received: true, ignored: true } };
  const provider = adapter.id;
  switch (event.type) {
    case "paid": {
      const outcome = await confirmPaid({ ...deps, provider }, event);
      logger.info("payment.webhook_paid", { outcome });
      return { status: 200, body: { received: true, outcome } };
    }
    case "expired":
    case "failed":
      await markUnpaid({ ...deps, provider }, event.externalId, event.type);
      return { status: 200, body: { received: true } };
    case "refunded":
      await recordProviderRefund(deps.db, provider, event.externalPaymentId, event.amountRefunded, deps.now());
      return { status: 200, body: { received: true } };
  }
}
