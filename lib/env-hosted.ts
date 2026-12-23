import { z } from "zod";
import { isCurrency, toMinorUnits } from "@/lib/payments/money";
import { FRONT_DOOR_PATH } from "@/lib/tenant/front-door-path";
import type { PlatformOffers } from "@/lib/tenant/offers";

/**
 * Hosted self-serve (ADR-0024): people sign their own organization up at SELF_SERVE_URL, try it, and
 * pay per seat through Stripe. Off unless SELF_SERVE_URL is set, so a self-hosted server has no
 * sign-up for organizations, no trial and no billing. Read by lib/env.ts, which adds `selfServe` and
 * `billing` to the environment.
 */

const blankAsUnset = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);
const link = z.preprocess(blankAsUnset, z.string().url().regex(/^https?:\/\//i, "must be an http(s) URL").optional());
const flag = z.preprocess(
  (value) => (typeof value === "string" ? ["true", "1"].includes(value.trim().toLowerCase()) : value),
  z.boolean().default(false),
);

export const hostedFields = {
  /** Where people sign up and, below it, find their organization's sign-in: /start on a host no organization has, e.g. https://meetpad.app/start. */
  SELF_SERVE_URL: z.preprocess(
    blankAsUnset,
    z
      .string()
      .url()
      .refine((value) => {
        const url = URL.canParse(value) ? new URL(value) : null;
        return url !== null && /^https?:$/.test(url.protocol) && url.pathname.replace(/\/$/, "") === FRONT_DOOR_PATH && !url.search && !url.hash && !url.username;
      }, `must end in ${FRONT_DOOR_PATH}, e.g. https://example.com${FRONT_DOOR_PATH}`)
      .transform((value) => `${new URL(value).origin}${FRONT_DOOR_PATH}`)
      .optional(),
  ),
  /** The offer its organizations get (PLATFORM_BASE_DOMAINS); default PLATFORM_DEFAULT_OFFER. */
  SELF_SERVE_OFFER: z.preprocess(blankAsUnset, z.string().trim().toLowerCase().optional()),
  SELF_SERVE_TRIAL_DAYS: z.preprocess(blankAsUnset, z.coerce.number().int().min(1).max(365).default(7)),
  /** Days an unpaid organization's data is kept after its pause; 0 keeps it for good. */
  SELF_SERVE_RETENTION_DAYS: z.preprocess(blankAsUnset, z.coerce.number().int().min(0).max(3650).default(30)),
  /** What visitors read on a paused booking page, in place of the built-in (translated) text. */
  SELF_SERVE_PAUSED_TEXT: z.preprocess(blankAsUnset, z.string().trim().max(300).optional()),
  /** Where the Dedicated plan sends people. */
  SELF_SERVE_DEMO_URL: link,
  SELF_SERVE_TERMS_URL: link,
  SELF_SERVE_PRIVACY_URL: link,
  BILLING_CURRENCY: z.preprocess(
    blankAsUnset,
    z.string().trim().toUpperCase().refine(isCurrency, "must be a currency code MeetPad knows, e.g. USD").default("USD"),
  ),
  /** Per seat per month, in the currency's units: paid by the month, and paid by the year. */
  BILLING_MONTHLY_PRICE: z.preprocess(blankAsUnset, z.string().default("10")),
  BILLING_YEARLY_PRICE: z.preprocess(blankAsUnset, z.string().default("8")),
  BILLING_MIN_SEATS: z.preprocess(blankAsUnset, z.coerce.number().int().min(1).max(1000).default(3)),
  /** The Stripe account MeetPad is paid through. Never the one that takes an organization's booking payments. */
  BILLING_STRIPE_SECRET_KEY: z.preprocess(
    blankAsUnset,
    z.string().regex(/^(sk|rk)_(test|live)_\S+$/, "must be a Stripe secret or restricted key (sk_… or rk_…)").optional(),
  ),
  BILLING_STRIPE_WEBHOOK_SECRET: z.preprocess(
    blankAsUnset,
    z.string().regex(/^whsec_\S+$/, "must be a Stripe webhook signing secret (whsec_…)").optional(),
  ),
  /** Takes a live key: without it one is refused at startup, so nobody is charged by accident. */
  BILLING_STRIPE_LIVE: flag,
  /**
   * A product in that account that subscriptions are charged against, e.g. for its statement text (the
   * name on a card statement). Unset, each Checkout makes its product inline, which has no statement
   * text, so the account's own shows.
   */
  BILLING_STRIPE_PRODUCT: z.preprocess(
    blankAsUnset,
    z.string().trim().regex(/^prod_[A-Za-z0-9]+$/, "must be a Stripe product id (prod_…)").optional(),
  ),
};

type HostedEnv = z.infer<z.ZodObject<typeof hostedFields>> & {
  MULTI_TENANT: boolean;
  PLATFORM_BASE_DOMAIN?: string;
  PLATFORM_BASE_DOMAINS?: Record<string, string>;
  PLATFORM_DEFAULT_OFFER?: string;
  STRIPE_API_BASE?: string;
};

export type SelfServe = {
  /** The sign-up page, e.g. https://meetpad.app/start (its other pages are below it), and the host alone. */
  url: string;
  host: string;
  offer: string | null;
  /** New organizations are `{slug}.{baseDomain}`. */
  baseDomain: string;
  trialDays: number;
  retentionDays: number;
  pausedText?: string;
  demoUrl?: string;
  termsUrl?: string;
  privacyUrl?: string;
};

export type Billing = {
  currency: string;
  /** Minor units per seat per month; `yearlyPrice` is charged twelve months at once. */
  monthlyPrice: number;
  yearlyPrice: number;
  minSeats: number;
  /** Null: billing is off, and no trial ever pauses. */
  stripe: { secretKey: string; webhookSecret: string; apiBase?: string; /** Subscriptions are charged against it; unset, inline. */ productId?: string } | null;
};

const PRICES = ["BILLING_MONTHLY_PRICE", "BILLING_YEARLY_PRICE"] as const;

/** What the variables need from each other, checked at startup. */
export function checkHosted(env: HostedEnv, refuse: (name: string, message: string) => void): void {
  if (env.SELF_SERVE_URL) {
    const offers = Object.keys(env.PLATFORM_BASE_DOMAINS ?? {});
    if (!env.MULTI_TENANT) refuse("SELF_SERVE_URL", "needs MULTI_TENANT=true");
    if (offers.length === 0 && !env.PLATFORM_BASE_DOMAIN) refuse("SELF_SERVE_URL", "needs a base domain (PLATFORM_BASE_DOMAINS or PLATFORM_BASE_DOMAIN)");
    if (env.SELF_SERVE_OFFER && !offers.includes(env.SELF_SERVE_OFFER)) {
      refuse("SELF_SERVE_OFFER", offers.length ? `must be one of PLATFORM_BASE_DOMAINS' offers: ${offers.join(", ")}` : "needs PLATFORM_BASE_DOMAINS");
    }
  }
  for (const name of PRICES) {
    if (!toMinorUnits(env[name], env.BILLING_CURRENCY)) refuse(name, `must be an amount in ${env.BILLING_CURRENCY} above zero, e.g. 10 or 8.50`);
  }
  const key = env.BILLING_STRIPE_SECRET_KEY;
  if (key && !env.SELF_SERVE_URL) refuse("BILLING_STRIPE_SECRET_KEY", "needs SELF_SERVE_URL");
  if (env.BILLING_STRIPE_PRODUCT && !key) refuse("BILLING_STRIPE_PRODUCT", "needs BILLING_STRIPE_SECRET_KEY");
  if (key && /^(sk|rk)_live_/.test(key) && !env.BILLING_STRIPE_LIVE) {
    refuse("BILLING_STRIPE_SECRET_KEY", "is a live key, which charges real cards: use a test key, or set BILLING_STRIPE_LIVE=true");
  }
  if (Boolean(key) !== Boolean(env.BILLING_STRIPE_WEBHOOK_SECRET)) {
    const missing = key ? "BILLING_STRIPE_WEBHOOK_SECRET" : "BILLING_STRIPE_SECRET_KEY";
    refuse(missing, "is required when the other billing Stripe variable is set");
  }
}

export function hostedConfig(env: HostedEnv, platform: PlatformOffers): { selfServe: SelfServe | null; billing: Billing } {
  const offer = env.SELF_SERVE_OFFER ?? platform.defaultOffer;
  const baseDomain = (offer && platform.domains[offer]) || platform.defaultBaseDomain;
  const key = env.BILLING_STRIPE_SECRET_KEY;
  const webhookSecret = env.BILLING_STRIPE_WEBHOOK_SECRET;
  return {
    selfServe:
      env.SELF_SERVE_URL && baseDomain
        ? {
            url: env.SELF_SERVE_URL,
            host: new URL(env.SELF_SERVE_URL).hostname,
            offer,
            baseDomain,
            trialDays: env.SELF_SERVE_TRIAL_DAYS,
            retentionDays: env.SELF_SERVE_RETENTION_DAYS,
            pausedText: env.SELF_SERVE_PAUSED_TEXT,
            demoUrl: env.SELF_SERVE_DEMO_URL,
            termsUrl: env.SELF_SERVE_TERMS_URL,
            privacyUrl: env.SELF_SERVE_PRIVACY_URL,
          }
        : null,
    billing: {
      currency: env.BILLING_CURRENCY,
      monthlyPrice: toMinorUnits(env.BILLING_MONTHLY_PRICE, env.BILLING_CURRENCY)!,
      yearlyPrice: toMinorUnits(env.BILLING_YEARLY_PRICE, env.BILLING_CURRENCY)!,
      minSeats: env.BILLING_MIN_SEATS,
      stripe: key && webhookSecret ? { secretKey: key, webhookSecret, apiBase: env.STRIPE_API_BASE, productId: env.BILLING_STRIPE_PRODUCT } : null,
    },
  };
}
