import type { FetchLike } from "@/lib/integrations/types";

/**
 * Payment provider adapter (INT-001, PAY-001, ADR-0016). Core code only talks to a payment API
 * through this interface, so a second provider is one more implementation of it.
 */

export type PaymentProviderId = "stripe";

/** The instance's provider account, resolved from the environment or Administration. */
export type PaymentContext = {
  secretKey: string;
  fetch: FetchLike;
  /** The provider's API origin; only tests and local mocks change it. */
  apiBase?: string;
};

export type CheckoutInput = {
  /** Our payment row id: the provider's idempotency key and the reference in its dashboard. */
  paymentId: string;
  bookingUid: string;
  /** Shown on the checkout page, e.g. the event type's title. */
  description: string;
  /** Minor units (cents). */
  amount: number;
  /** ISO 4217, e.g. "EUR". */
  currency: string;
  customerEmail: string;
  /** The booker's language for the checkout page ("en", "de"). */
  locale?: string;
  successUrl: string;
  cancelUrl: string;
  /** Epoch ms; the provider refuses payment after it. */
  expiresAt: number;
};

export type CheckoutState =
  | { status: "open" }
  /** The booker finished the checkout with a method that settles later; its outcome arrives as an event. */
  | { status: "processing" }
  | { status: "paid"; externalPaymentId: string | null; amount: number; currency: string }
  | { status: "expired" };

/** A verified provider notification, reduced to what MeetPad acts on. */
export type PaymentEvent =
  | { type: "paid"; externalId: string; externalPaymentId: string | null; amount: number; currency: string }
  | { type: "failed" | "expired"; externalId: string }
  /** `amountRefunded`: the total refunded so far on that payment. */
  | { type: "refunded"; externalPaymentId: string; amountRefunded: number };

export class PaymentProviderError extends Error {
  constructor(
    message: string,
    /** true: a retry may succeed (network, 5xx, rate limit). */
    public readonly retryable: boolean,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "PaymentProviderError";
  }
}

/** Thrown when a webhook's signature is missing, wrong or too old. */
export class WebhookSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookSignatureError";
  }
}

export interface PaymentAdapter {
  id: PaymentProviderId;
  name: string;
  createCheckout(ctx: PaymentContext, input: CheckoutInput): Promise<{ redirectUrl: string; externalId: string }>;
  getCheckout(ctx: PaymentContext, externalId: string): Promise<CheckoutState>;
  /** Stops a checkout from being paid; a checkout that is already finished is left alone. */
  expireCheckout(ctx: PaymentContext, externalId: string): Promise<void>;
  /**
   * Verifies the signature over the raw body and parses it. Returns null for events MeetPad does
   * not act on. Throws WebhookSignatureError when the request is not genuine.
   */
  parseWebhook(rawBody: string, headers: Headers, secret: string, now: number): PaymentEvent | null;
  /** Refunds `amount` (minor units); the same `idempotencyKey` never refunds twice. */
  refund(ctx: PaymentContext, input: { externalPaymentId: string; amount: number; idempotencyKey: string }): Promise<void>;
  /** "test" or "live" from the key's shape, for the admin screen. */
  keyMode(secretKey: string): "test" | "live" | null;
}
