import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { stripe } from "@/lib/payments/stripe";
import type { CheckoutInput, PaymentContext, PaymentEvent } from "@/lib/payments/types";
import { createCustomer, createPortalSession, createSubscriptionCheckout, listSubscriptions } from "@/lib/payments/stripe-billing";
import { verifyStripeSignature } from "@/lib/payments/stripe";
import { type FakeStripeServer, startFakeStripeServer } from "../e2e/fake-stripe-server";

/**
 * The E2E suite's fake Stripe (tests/e2e/fake-stripe-server.ts), driven over HTTP by the real
 * Stripe adapter: the API the app calls, the checkout page a booker clicks through, and the
 * signed webhooks it sends back to the app.
 */

const SECRET = "whsec_e2e_fake";
const APP = "http://app.test";

let fake: FakeStripeServer;
let ctx: PaymentContext;
/** What the "app" received; `answer` is what it replies. */
let received: { url: string; event: PaymentEvent | null }[] = [];
let answer = 200;

beforeAll(async () => {
  fake = await startFakeStripeServer({
    port: 0,
    appUrl: APP,
    webhookSecret: SECRET,
    idPrefix: "t_",
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      // The app's check: the adapter verifies the signature over the raw body.
      const event = stripe.parseWebhook(String(init?.body), headers, SECRET, Date.now());
      received.push({ url: String(input), event });
      return new Response(JSON.stringify({ received: true }), { status: answer });
    },
  });
  ctx = { secretKey: "sk_test_e2e_fake", fetch: (url, init) => fetch(url, init), apiBase: fake.url };
});

afterAll(async () => {
  await fake?.close();
});

beforeEach(() => {
  received = [];
  answer = 200;
});

const input = (paymentId: string): CheckoutInput => ({
  paymentId,
  bookingUid: `uid-${paymentId}`,
  description: "Intro <call>",
  amount: 5000,
  currency: "EUR",
  customerEmail: "bob@example.com",
  locale: "en",
  successUrl: `${APP}/booking/uid-${paymentId}?token=t&paid=1`,
  cancelUrl: `${APP}/booking/uid-${paymentId}?token=t`,
  expiresAt: Date.now() + 31 * 60_000,
});

const post = (path: string) => fetch(`${fake.url}${path}`, { method: "POST", redirect: "manual" });
const sessionPath = (redirectUrl: string) => new URL(redirectUrl).pathname;

describe("MeetPad's own subscriptions on the fake Stripe server (ADR-0024)", () => {
  it("starts one at the checkout page and cancels it in the portal, and tells the billing endpoint with its own secret", async () => {
    const seen: { url: string; type: string }[] = [];
    const billing = await startFakeStripeServer({
      port: 0,
      appUrl: APP,
      webhookSecret: SECRET,
      billingWebhookSecret: "whsec_e2e_billing",
      fetch: async (input, init) => {
        verifyStripeSignature(String(init?.body), new Headers(init?.headers).get("stripe-signature"), "whsec_e2e_billing", Date.now());
        seen.push({ url: String(input), type: (JSON.parse(String(init?.body)) as { type: string }).type });
        return new Response("{}");
      },
    });
    try {
      const on = { ...ctx, apiBase: billing.url };
      const customerId = await createCustomer(on, { organizationId: "acme", name: "Acme", email: "maya@acme.example" });
      const returnUrl = `${APP}/settings/billing`;
      const checkout = await createSubscriptionCheckout(on, {
        organizationId: "acme", attempt: 1, customerId, productName: "MeetPad Organization", currency: "USD", seats: 3, interval: "monthly",
        monthlyPrice: 1000, yearlyPrice: 800, trialEndsAt: 0, returnUrl, now: Date.now(),
      });
      expect(await (await fetch(checkout.url)).text()).toContain("$30.00");
      const paid = await fetch(`${checkout.url}/pay`, { method: "POST", redirect: "manual" });
      expect(paid.headers.get("location")).toBe(`${returnUrl}?checkout=done`);
      const portal = await createPortalSession(on, { customerId, returnUrl });
      expect(await (await fetch(portal)).text()).toContain("Cancel plan");
      expect((await fetch(`${portal}/cancel`, { method: "POST", redirect: "manual" })).status).toBe(303);
      expect((await fetch(`${portal}/return`, { method: "POST", redirect: "manual" })).headers.get("location")).toBe(returnUrl);
      expect(await listSubscriptions(on, customerId)).toMatchObject([{ status: "active", seats: 3, cancelAtPeriodEnd: true }]);
      const url = `${APP}/api/billing/stripe/webhook`;
      expect(seen).toEqual([{ url, type: "checkout.session.completed" }, { url, type: "customer.subscription.updated" }]);
    } finally {
      await billing.close();
    }
  });
});

describe("the fake Stripe server", () => {
  it("opens a checkout the adapter can read, once per idempotency key", async () => {
    const first = await stripe.createCheckout(ctx, input("p1"));
    const again = await stripe.createCheckout(ctx, input("p1"));
    expect(first.externalId).toMatch(/^cs_test_t_\d+$/);
    expect(again.externalId).toBe(first.externalId);
    expect(first.redirectUrl).toBe(`${fake.url}/pay/${first.externalId}`);
    expect(await stripe.getCheckout(ctx, first.externalId)).toEqual({ status: "open" });
  });

  it("refuses API calls without a test key", async () => {
    await expect(stripe.getCheckout({ ...ctx, secretKey: "sk_live_nope" }, "cs_test_x")).rejects.toMatchObject({ status: 401 });
  });

  it("shows the amount with Pay and Back, escapes the title, and Back returns to cancel_url", async () => {
    const { redirectUrl } = await stripe.createCheckout(ctx, input("p2"));
    const page = await fetch(redirectUrl);
    const html = await page.text();
    expect(page.status).toBe(200);
    expect(html).toContain("€50.00");
    expect(html).toContain("Intro &lt;call&gt;");
    expect(html).toMatch(/<button[^>]*>Pay<\/button>/);
    expect(html).toMatch(/<button[^>]*>Back<\/button>/);

    const back = await post(`${sessionPath(redirectUrl)}/back`);
    expect(back.status).toBe(303);
    expect(back.headers.get("location")).toBe(input("p2").cancelUrl);
    expect(received).toEqual([]);
  });

  it("Pay sends the signed checkout.session.completed to the app, then redirects to success_url", async () => {
    const { redirectUrl, externalId } = await stripe.createCheckout(ctx, input("p3"));
    const pay = await post(`${sessionPath(redirectUrl)}/pay`);
    expect(pay.status).toBe(303);
    expect(pay.headers.get("location")).toBe(input("p3").successUrl);
    expect(received).toEqual([
      { url: `${APP}/api/payments/stripe/webhook/default`, event: { type: "paid", externalId, externalPaymentId: `pi_${externalId}`, amount: 5000, currency: "EUR" } },
    ]);
    expect(await stripe.getCheckout(ctx, externalId)).toEqual({ status: "paid", externalPaymentId: `pi_${externalId}`, amount: 5000, currency: "EUR" });

    // Paid once: no second charge, and the page sends the booker on.
    expect((await post(`${sessionPath(redirectUrl)}/pay`)).status).toBe(409);
    const reopened = await fetch(redirectUrl, { redirect: "manual" });
    expect(reopened.status).toBe(303);
    expect(reopened.headers.get("location")).toBe(input("p3").successUrl);
    // An expire after payment is the 400 the adapter treats as "already finished".
    await expect(stripe.expireCheckout(ctx, externalId)).resolves.toBeUndefined();
    expect(received).toHaveLength(1);
  });

  it("stops at an error page when the app refuses the webhook", async () => {
    answer = 400;
    const { redirectUrl } = await stripe.createCheckout(ctx, input("p4"));
    const pay = await post(`${sessionPath(redirectUrl)}/pay`);
    expect(pay.status).toBe(502);
    expect(await pay.text()).toContain("The webhook was not accepted");
  });

  it("__expire sends checkout.session.expired and closes the page", async () => {
    const { redirectUrl, externalId } = await stripe.createCheckout(ctx, input("p5"));
    const expired = await post(`/__expire/${externalId}`);
    expect(expired.status).toBe(200);
    expect(received.map((r) => r.event)).toEqual([{ type: "expired", externalId }]);
    expect(await stripe.getCheckout(ctx, externalId)).toEqual({ status: "expired" });
    expect((await post(`/__expire/${externalId}`)).status).toBe(409);
    expect((await fetch(redirectUrl)).status).toBe(410);
    expect((await post(`${sessionPath(redirectUrl)}/pay`)).status).toBe(409);
    expect((await post("/__expire/cs_test_missing")).status).toBe(404);
  });

  it("expires an open session through the API, as the hold's end does", async () => {
    const { externalId } = await stripe.createCheckout(ctx, input("p6"));
    await stripe.expireCheckout(ctx, externalId);
    expect(await stripe.getCheckout(ctx, externalId)).toEqual({ status: "expired" });
    const session = (await (await fetch(`${fake.url}/__sessions/${externalId}`)).json()) as { status: string };
    expect(session.status).toBe("expired");
  });

  it("records refunds once per idempotency key and lists them", async () => {
    const { redirectUrl, externalId } = await stripe.createCheckout(ctx, input("p7"));
    await post(`${sessionPath(redirectUrl)}/pay`);
    const refund = { externalPaymentId: `pi_${externalId}`, amount: 5000, idempotencyKey: "refund:p7:5000" };
    await stripe.refund(ctx, refund);
    await stripe.refund(ctx, refund);
    const refunds = (await (await fetch(`${fake.url}/__refunds`)).json()) as { payment_intent: string; amount: number }[];
    expect(refunds.filter((r) => r.payment_intent === `pi_${externalId}`)).toEqual([
      { payment_intent: `pi_${externalId}`, amount: 5000, idempotencyKey: "refund:p7:5000" },
    ]);
  });

  it("answers unknown paths like Stripe", async () => {
    const response = await fetch(`${fake.url}/v1/payouts`, { headers: { authorization: "Bearer sk_test_e2e_fake" } });
    expect(response.status).toBe(404);
    expect((await fetch(`${fake.url}/pay/cs_test_missing`)).status).toBe(404);
  });
});
