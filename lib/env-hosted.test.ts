import { describe, expect, it } from "vitest";
import { EnvValidationError, parseEnv } from "./env";

const base = {
  DATABASE_URL: "postgres://app:p@localhost:5432/db",
  DATABASE_OWNER_URL: "postgres://owner:p@localhost:5432/db",
  MULTI_TENANT: "true",
  APP_URL: "https://meet.example.com",
  AUTH_SECRET: "a".repeat(32),
  ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
  SMTP_HOST: "localhost",
  SMTP_FROM: "MeetPad <no-reply@localhost>",
  PLATFORM_BASE_DOMAINS: "hosted=meetpad.app,soluma=meet.soluma.io",
  PLATFORM_DEFAULT_OFFER: "soluma",
};
const on = { ...base, SELF_SERVE_URL: "https://meetpad.app/start/", SELF_SERVE_OFFER: "hosted" };
const stripe = { BILLING_STRIPE_SECRET_KEY: "sk_test_abc", BILLING_STRIPE_WEBHOOK_SECRET: "whsec_abc" };

describe("self-serve configuration", () => {
  it("is off by default, with billing off", () => {
    const env = parseEnv(base);
    expect(env.selfServe).toBeNull();
    expect(env.billing.stripe).toBeNull();
  });

  it("has the planned terms as defaults", () => {
    const env = parseEnv(on);
    expect(env.selfServe).toEqual({
      url: "https://meetpad.app/start",
      host: "meetpad.app",
      offer: "hosted",
      baseDomain: "meetpad.app",
      trialDays: 7,
      retentionDays: 30,
    });
    expect(env.billing).toEqual({ currency: "USD", monthlyPrice: 1000, yearlyPrice: 800, minSeats: 3, stripe: null });
  });

  it("takes every term from the environment", () => {
    const env = parseEnv({
      ...on,
      SELF_SERVE_TRIAL_DAYS: "14",
      SELF_SERVE_RETENTION_DAYS: "0",
      SELF_SERVE_PAUSED_TEXT: "Back soon.",
      SELF_SERVE_DEMO_URL: "https://meetpad.app/demo",
      BILLING_CURRENCY: "eur",
      BILLING_MONTHLY_PRICE: "12.50",
      BILLING_YEARLY_PRICE: "9",
      BILLING_MIN_SEATS: "1",
      ...stripe,
    });
    expect(env.selfServe).toMatchObject({ trialDays: 14, retentionDays: 0, pausedText: "Back soon.", demoUrl: "https://meetpad.app/demo" });
    expect(env.billing).toEqual({
      currency: "EUR",
      monthlyPrice: 1250,
      yearlyPrice: 900,
      minSeats: 1,
      stripe: { secretKey: "sk_test_abc", webhookSecret: "whsec_abc" },
    });
  });

  it("keeps billing's Stripe apart from the one that takes booking payments", () => {
    const env = parseEnv({ ...on, STRIPE_SECRET_KEY: "sk_test_bookings", STRIPE_WEBHOOK_SECRET: "whsec_bookings" });
    expect(env.billing.stripe).toBeNull();
  });

  it.each([
    ["a server with one organization", { ...on, MULTI_TENANT: "false" }, /SELF_SERVE_URL needs MULTI_TENANT=true/],
    ["no base domain", { ...on, PLATFORM_BASE_DOMAINS: "", PLATFORM_DEFAULT_OFFER: "", SELF_SERVE_OFFER: "" }, /SELF_SERVE_URL needs a base domain/],
    ["an offer that doesn't exist", { ...on, SELF_SERVE_OFFER: "gold" }, /SELF_SERVE_OFFER must be one of .*hosted, soluma/],
    ["another path than /start", { ...on, SELF_SERVE_URL: "https://meetpad.app/signup" }, /SELF_SERVE_URL must end in \/start/],
    ["a host alone", { ...on, SELF_SERVE_URL: "https://meetpad.app" }, /SELF_SERVE_URL must end in \/start/],
    ["a query in the URL", { ...on, SELF_SERVE_URL: "https://meetpad.app/start?plan=organization" }, /SELF_SERVE_URL must end in \/start/],
    ["a live key", { ...on, ...stripe, BILLING_STRIPE_SECRET_KEY: "sk_live_abc" }, /BILLING_STRIPE_SECRET_KEY is a live key.*BILLING_STRIPE_LIVE=true/],
    ["a live restricted key", { ...on, ...stripe, BILLING_STRIPE_SECRET_KEY: "rk_live_abc" }, /BILLING_STRIPE_LIVE=true/],
    ["a key without its webhook secret", { ...on, BILLING_STRIPE_SECRET_KEY: "sk_test_abc" }, /BILLING_STRIPE_WEBHOOK_SECRET is required/],
    ["billing without self-serve", { ...base, ...stripe }, /BILLING_STRIPE_SECRET_KEY needs SELF_SERVE_URL/],
    ["a price finer than the currency", { ...on, BILLING_MONTHLY_PRICE: "9.999" }, /BILLING_MONTHLY_PRICE must be an amount/],
    ["a currency we don't know", { ...on, BILLING_CURRENCY: "dollars" }, /BILLING_CURRENCY/],
  ])("refuses %s at startup", (_, source, message) => {
    expect(() => parseEnv(source)).toThrow(EnvValidationError);
    expect(() => parseEnv(source)).toThrow(message);
  });

  it("charges against a Stripe product of the operator's when one is named, and makes one inline otherwise", () => {
    expect(parseEnv({ ...on, ...stripe }).billing.stripe?.productId).toBeUndefined();
    expect(parseEnv({ ...on, ...stripe, BILLING_STRIPE_PRODUCT: " prod_Abc123 " }).billing.stripe?.productId).toBe("prod_Abc123");
    expect(() => parseEnv({ ...on, ...stripe, BILLING_STRIPE_PRODUCT: "price_Abc123" })).toThrow(/BILLING_STRIPE_PRODUCT must be a Stripe product id/);
    expect(() => parseEnv({ ...on, BILLING_STRIPE_PRODUCT: "prod_Abc123" })).toThrow(/BILLING_STRIPE_PRODUCT needs BILLING_STRIPE_SECRET_KEY/);
  });

  it("takes a live key only when told to", () => {
    const env = parseEnv({ ...on, ...stripe, BILLING_STRIPE_SECRET_KEY: "sk_live_abc", BILLING_STRIPE_LIVE: "true" });
    expect(env.billing.stripe?.secretKey).toBe("sk_live_abc");
  });
});
