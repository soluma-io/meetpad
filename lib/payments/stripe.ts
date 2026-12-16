import { createHmac, timingSafeEqual } from "node:crypto";
import {
  type CheckoutState,
  type PaymentAdapter,
  type PaymentContext,
  type PaymentEvent,
  PaymentProviderError,
  WebhookSignatureError,
} from "./types";

/**
 * Stripe Checkout over its REST API with plain fetch, like the calendar adapters (no SDK). Only
 * fields that are stable across Stripe API versions are read, so the account's default version
 * applies and webhook endpoints may use any version.
 */

export const STRIPE_API = "https://api.stripe.com";
/** Stripe's own default tolerance for webhook timestamps. */
export const WEBHOOK_TOLERANCE_S = 300;
const CHECKOUT_LOCALES = new Set(["de", "en"]);

type Form = Record<string, string | number | undefined>;

function encode(form: Form): string {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(form)) if (value !== undefined) body.append(key, String(value));
  return body.toString();
}

/**
 * One API call. Every way it can fail, a time limit that runs out half-way through the answer and an
 * answer that isn't Stripe's included, is a `PaymentProviderError`.
 */
export async function call<T>(ctx: PaymentContext, method: "GET" | "POST", path: string, form?: Form, idempotencyKey?: string): Promise<T> {
  const headers: Record<string, string> = { authorization: `Bearer ${ctx.secretKey}` };
  if (form) headers["content-type"] = "application/x-www-form-urlencoded";
  if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
  let response: Response;
  let text: string;
  try {
    response = await ctx.fetch(`${ctx.apiBase ?? STRIPE_API}${path}`, { method, headers, body: form ? encode(form) : undefined });
    text = await response.text();
  } catch (error) {
    throw new PaymentProviderError(`Stripe unreachable: ${(error as Error).message}`, true);
  }
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // Not JSON (a proxy's error page): reported by status below.
  }
  if (!response.ok) {
    const message = (json as { error?: { message?: string } } | null)?.error?.message ?? `HTTP ${response.status}`;
    throw new PaymentProviderError(`Stripe: ${message}`, response.status >= 500 || response.status === 429, response.status);
  }
  if (json === null) throw new PaymentProviderError("Stripe: the answer is not JSON", true, response.status);
  return json as T;
}

type Session = {
  id: string;
  url?: string | null;
  status?: "open" | "complete" | "expired" | null;
  payment_status?: "paid" | "unpaid" | "no_payment_required";
  payment_intent?: string | { id: string } | null;
  amount_total?: number | null;
  currency?: string | null;
};

const intentId = (value: Session["payment_intent"]) => (typeof value === "string" ? value : (value?.id ?? null));

/**
 * Methods that settle days later (bank debits, vouchers, bank transfers). The checkout would finish
 * unpaid and outlive the hold, so they aren't offered; cards and wallets settle at once. A method
 * missing here still works: its checkout counts as processing until Stripe reports the outcome.
 */
const DELAYED_METHODS = ["acss_debit", "au_becs_debit", "bacs_debit", "boleto", "customer_balance", "konbini", "nz_bank_account", "oxxo", "sepa_debit", "sofort", "us_bank_account"];
const EXCLUDED_METHODS = Object.fromEntries(DELAYED_METHODS.map((m, i) => [`excluded_payment_method_types[${i}]`, m]));

function sessionState(session: Session): CheckoutState {
  if (session.status === "complete" && session.payment_status === "paid") {
    return { status: "paid", externalPaymentId: intentId(session.payment_intent), amount: session.amount_total ?? 0, currency: (session.currency ?? "").toUpperCase() };
  }
  if (session.status === "expired") return { status: "expired" };
  if (session.status === "complete") return { status: "processing" };
  return { status: "open" };
}

/** Checks a `Stripe-Signature` header (t=…,v1=…) against the raw body. */
export function verifyStripeSignature(rawBody: string, header: string | null, secret: string, now: number): void {
  if (!header) throw new WebhookSignatureError("missing Stripe-Signature");
  const parts = header.split(",").map((p) => p.trim().split("="));
  const timestamp = Number(parts.find(([k]) => k === "t")?.[1]);
  const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v ?? "");
  if (!Number.isFinite(timestamp) || !signatures.length) throw new WebhookSignatureError("malformed Stripe-Signature");
  if (Math.abs(now / 1000 - timestamp) > WEBHOOK_TOLERANCE_S) throw new WebhookSignatureError("timestamp outside the tolerance");
  const expected = Buffer.from(createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex"));
  const matches = signatures.some((s) => {
    const given = Buffer.from(s);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!matches) throw new WebhookSignatureError("signature mismatch");
}

/** Builds a `Stripe-Signature` header the way Stripe does (tests, local mocks). */
export function signStripePayload(rawBody: string, secret: string, now: number): string {
  const t = Math.floor(now / 1000);
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex")}`;
}

type StripeEvent = { type?: string; data?: { object?: Record<string, unknown> } };

function toPaymentEvent(event: StripeEvent): PaymentEvent | null {
  const object = event.data?.object;
  if (!object) return null;
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      const session = object as Session;
      // A delayed method (e.g. SEPA debit) completes unpaid first; its success comes later.
      if (session.payment_status !== "paid") return null;
      return {
        type: "paid",
        externalId: session.id,
        externalPaymentId: intentId(session.payment_intent),
        amount: session.amount_total ?? 0,
        currency: (session.currency ?? "").toUpperCase(),
      };
    }
    case "checkout.session.async_payment_failed":
      return { type: "failed", externalId: (object as Session).id };
    case "checkout.session.expired":
      return { type: "expired", externalId: (object as Session).id };
    case "charge.refunded": {
      const charge = object as { payment_intent?: string | { id: string } | null; amount_refunded?: number };
      const id = intentId(charge.payment_intent);
      return id ? { type: "refunded", externalPaymentId: id, amountRefunded: charge.amount_refunded ?? 0 } : null;
    }
    default:
      return null;
  }
}

export const stripe: PaymentAdapter = {
  id: "stripe",
  name: "Stripe",

  async createCheckout(ctx, input) {
    const session = await call<Session>(
      ctx,
      "POST",
      "/v1/checkout/sessions",
      {
        mode: "payment",
        ...EXCLUDED_METHODS,
        "line_items[0][quantity]": 1,
        "line_items[0][price_data][currency]": input.currency.toLowerCase(),
        "line_items[0][price_data][unit_amount]": input.amount,
        "line_items[0][price_data][product_data][name]": input.description.slice(0, 250),
        customer_email: input.customerEmail,
        client_reference_id: input.bookingUid,
        "metadata[bookingUid]": input.bookingUid,
        "metadata[paymentId]": input.paymentId,
        "payment_intent_data[metadata][bookingUid]": input.bookingUid,
        "payment_intent_data[metadata][paymentId]": input.paymentId,
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        expires_at: Math.floor(input.expiresAt / 1000),
        locale: input.locale && CHECKOUT_LOCALES.has(input.locale) ? input.locale : "auto",
      },
      `checkout:${input.paymentId}`,
    );
    if (!session.url) throw new PaymentProviderError("Stripe: the checkout session has no URL", false);
    return { redirectUrl: session.url, externalId: session.id };
  },

  async getCheckout(ctx, externalId) {
    return sessionState(await call<Session>(ctx, "GET", `/v1/checkout/sessions/${encodeURIComponent(externalId)}`));
  },

  async expireCheckout(ctx, externalId) {
    try {
      await call<Session>(ctx, "POST", `/v1/checkout/sessions/${encodeURIComponent(externalId)}/expire`, {});
    } catch (error) {
      // 400: the session is no longer open (paid or expired already); the caller asks getCheckout.
      if (error instanceof PaymentProviderError && error.status === 400) return;
      throw error;
    }
  },

  parseWebhook(rawBody, headers, secret, now) {
    verifyStripeSignature(rawBody, headers.get("stripe-signature"), secret, now);
    let event: StripeEvent;
    try {
      event = JSON.parse(rawBody) as StripeEvent;
    } catch {
      throw new WebhookSignatureError("body is not JSON");
    }
    return toPaymentEvent(event);
  },

  async refund(ctx, input) {
    await call(
      ctx,
      "POST",
      "/v1/refunds",
      { payment_intent: input.externalPaymentId, amount: input.amount, reason: "requested_by_customer" },
      input.idempotencyKey,
    );
  },

  keyMode(secretKey) {
    if (/^(sk|rk)_test_/.test(secretKey)) return "test";
    if (/^(sk|rk)_live_/.test(secretKey)) return "live";
    return null;
  },
};
