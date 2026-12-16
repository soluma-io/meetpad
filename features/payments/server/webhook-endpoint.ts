import { getDb } from "@/db/client";
import { ORGANIZATION_ID_PATTERN } from "@/db/schema/organization";
import { runAsTenant } from "@/db/tenant";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { loadPaymentConfig } from "./config";
import { enqueueInTx } from "./runtime";
import { handlePaymentWebhook, PAYMENTS_NOT_CONFIGURED } from "./webhook";

/** Bodies Stripe sends are a few kilobytes; anything far larger is not Stripe. */
export const MAX_WEBHOOK_BODY = 512 * 1024;
export const NO_STORE = { "cache-control": "no-store" };

/**
 * Stripe's signed notifications for one organization (PAY-003, ADR-0023). Everything runs as the
 * organization the path names: its own webhook secret checks the signature over the raw body
 * before any payment is looked up, and only its payments are visible. An id that is not an
 * organization's shape, an organization that doesn't exist and one without payments all get the
 * same answer, so the endpoint doesn't tell which organizations exist.
 */
export async function receiveStripeWebhook(request: Request, organizationId: string): Promise<Response> {
  const raw = await request.text();
  if (raw.length > MAX_WEBHOOK_BODY) return Response.json({ error: "Too large" }, { status: 413, headers: NO_STORE });
  const result = ORGANIZATION_ID_PATTERN.test(organizationId)
    ? await runAsTenant(organizationId, async () => {
        const env = getEnv();
        const db = getDb();
        const cipher = cipherFromEnv(env);
        const config = await loadPaymentConfig(db, env, cipher, organizationId);
        return handlePaymentWebhook({ db, cipher, config, enqueue: enqueueInTx, now: Date.now }, raw, request.headers);
      })
    : PAYMENTS_NOT_CONFIGURED;
  return Response.json(result.body, { status: result.status, headers: NO_STORE });
}
