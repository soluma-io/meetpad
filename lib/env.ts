import { type Billing, checkHosted, hostedConfig, hostedFields, type SelfServe } from "./env-hosted";
import { z } from "zod";
import { SUPPORTED_LOCALES } from "@/lib/i18n/config";
import { EmbedOriginsError, parseEmbedAllowedOrigins } from "@/lib/security/csp";
import { DOMAIN_PATTERN, parseBaseDomains, parsePairs, type PlatformOffers, senderFrom } from "@/lib/tenant/offers";

/**
 * Runtime configuration (ADM-002). Everything is read from process.env at runtime and
 * validated here, never baked into the build via NEXT_PUBLIC_* (see ADR-0003).
 */

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const optionalString = z.preprocess(emptyToUndefined, z.string().min(1).optional());

const booleanish = (fallback: boolean) =>
  z.preprocess(
    emptyToUndefined,
    z
      .enum(["true", "false", "1", "0"])
      .optional()
      .transform((value) => (value === undefined ? fallback : value === "true" || value === "1")),
  );

const base64Key32 = z.string().refine(
  (value) => Buffer.from(value, "base64").length === 32,
  "must be 32 bytes encoded as base64 (openssl rand -base64 32)",
);

// Loopback and private networks: typical reverse proxy / Docker network addresses.
const DEFAULT_TRUSTED_PROXIES = "127.0.0.1/32,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7";

const PLACEHOLDER_SECRET = /change-me/i;

/** Default SOURCE_URL: the MeetPad repository (AGPL-3.0 §13 source offer, ADR-0001). */
export const UPSTREAM_SOURCE_URL = "https://github.com/soluma-io/meetpad";

const baseSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, "must be a postgres:// connection URL"),
  /**
   * The role that owns the tables (ADR-0023): migrations, the job queue and server-wide work use
   * it. Unset: `DATABASE_URL` does all of it, which is right for a server with one organization.
   */
  DATABASE_OWNER_URL: z.preprocess(emptyToUndefined, z.string().regex(/^postgres(ql)?:\/\//, "must be a postgres:// connection URL").optional()),
  /**
   * Several organizations on one server, each on its own host (organization_domain). Needs
   * `DATABASE_URL` to be an app role under row-level security and `DATABASE_OWNER_URL` the owner.
   */
  MULTI_TENANT: booleanish(false),
  /** Connections per app process; keep (replicas × this + workers) below Postgres max_connections. */
  DATABASE_POOL_MAX: z.coerce.number().int().min(2).max(200).default(20),
  APP_URL: z
    .string()
    .url()
    .transform((value) => value.replace(/\/+$/, "")),
  /**
   * The domain part of the iCalendar UIDs MeetPad writes into invitations and calendars
   * (`{uid}@{domain}`), and recognises its own events by. An identifier, not a link: one per
   * server, kept when organizations get or change hosts. Unset: APP_URL's host.
   */
  ICAL_UID_DOMAIN: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/, "must be a domain name, e.g. cal.example.com")
      .optional(),
  ),
  AUTH_SECRET: z.string().min(32, "must be at least 32 characters"),
  ENCRYPTION_KEY: base64Key32,
  ENCRYPTION_KEY_PREVIOUS: z.preprocess(emptyToUndefined, base64Key32.optional()),

  SMTP_HOST: z.string().min(1),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: optionalString,
  SMTP_PASSWORD: optionalString,
  SMTP_SECURE: booleanish(false),
  SMTP_FROM: z.string().min(3),

  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,
  MICROSOFT_CLIENT_ID: optionalString,
  MICROSOFT_CLIENT_SECRET: optionalString,
  MICROSOFT_TENANT_ID: z.preprocess(emptyToUndefined, z.string().default("common")),
  /**
   * AUTH-007: sign-in through one OpenID Connect provider, on only when issuer, client id and
   * secret are all set. The issuer is the provider's base URL; discovery is read from
   * `{OIDC_ISSUER}/.well-known/openid-configuration`.
   */
  OIDC_ISSUER: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .url()
      .refine((value) => /^https?:\/\//i.test(value), "must be an http(s) URL")
      .transform((value) => value.replace(/\/+$/, ""))
      .optional(),
  ),
  OIDC_CLIENT_ID: optionalString,
  OIDC_CLIENT_SECRET: optionalString,
  /** Button label: "Sign in with {OIDC_NAME}". */
  OIDC_NAME: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(60).default("Single sign-on")),
  /** Space-separated scopes to request. */
  OIDC_SCOPES: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .default("openid email profile")
      .transform((value) => [...new Set(value.split(/\s+/).filter(Boolean))])
      .refine((scopes) => scopes.includes("openid"), "must include openid"),
  ),
  /** Only the OIDC provider signs people in: no passwords, email links or other providers. */
  OIDC_ONLY: booleanish(false),
  /**
   * INT-017: the provider's CalDAV server (its root or a base that serves /.well-known/caldav).
   * With it, every OIDC sign-in also connects the person's calendars there, using the sign-in's
   * OAuth tokens. Kept as given (a CalDAV root may need its trailing slash).
   */
  OIDC_CALDAV_URL: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .url()
      .refine((value) => /^https?:\/\//i.test(value), "must be an http(s) URL")
      .optional(),
  ),
  /**
   * Soluma: the identity provider's accounts hook may disable and enable an account by its
   * provider subject (`/api/soluma/v1/users/*`, AUTH-007). Unset: those endpoints answer 404.
   */
  SOLUMA_HOOK_SECRET: z.preprocess(emptyToUndefined, z.string().min(32, "must be at least 32 characters").optional()),
  /**
   * The platform API (ADR-0023, Stage 5): a hosted service's control plane creates, changes and
   * suspends organizations and reads their usage at `/api/platform/v1/*`, with this bearer token.
   * Only with MULTI_TENANT=true, and only on a host that serves no organization. Unset: 404.
   */
  PLATFORM_API_TOKEN: z.preprocess(emptyToUndefined, z.string().min(32, "must be at least 32 characters").optional()),
  /**
   * The host a new organization gets is `{slug}.{PLATFORM_BASE_DOMAIN}`, unless the platform API
   * names one. Unset: the platform API needs a host for each organization it creates.
   */
  PLATFORM_BASE_DOMAIN: z.preprocess(
    emptyToUndefined,
    z.string().trim().toLowerCase().regex(DOMAIN_PATTERN, "must be a domain name, e.g. meet.example.com").optional(),
  ),
  /**
   * Offers (0.34): a base domain for each, `hosted=meetpad.app,soluma=meet.soluma.io`. An
   * organization's offer picks the host it gets (`{slug}.{its base domain}`) and its sender.
   * Instead of PLATFORM_BASE_DOMAIN, not beside it.
   */
  PLATFORM_BASE_DOMAINS: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .transform((value, ctx) => {
        const parsed = parseBaseDomains(value);
        if (typeof parsed === "string") {
          ctx.addIssue({ code: "custom", message: parsed });
          return z.NEVER;
        }
        return parsed;
      })
      .optional(),
  ),
  /** The offer of an organization created without one; default the first of PLATFORM_BASE_DOMAINS. */
  PLATFORM_DEFAULT_OFFER: z.preprocess(emptyToUndefined, z.string().trim().toLowerCase().optional()),
  /**
   * Each offer's sender for mail through the shared SMTP server, `hosted=MeetPad <hello@meetpad.app>`
   * (a bare name keeps SMTP_FROM's address). An offer not listed sends as SMTP_FROM.
   */
  PLATFORM_SENDERS: z.preprocess(emptyToUndefined, z.string().optional()),
  /**
   * Where the platform's events go (organization created, suspended, seats changed): a signed
   * POST, like a webhook, with PLATFORM_EVENTS_SECRET. Unset: no events are sent.
   */
  PLATFORM_EVENTS_URL: z.preprocess(emptyToUndefined, z.string().url().regex(/^https?:\/\//i, "must be an http(s) URL").optional()),
  PLATFORM_EVENTS_SECRET: z.preprocess(emptyToUndefined, z.string().min(32, "must be at least 32 characters").optional()),
  ...hostedFields,
  /**
   * Custom domains (ADR-0023, Stage 7): the DNS servers that look up a domain's TXT record
   * (`_meetpad-challenge.{host}`), comma-separated IP addresses with an optional port
   * (`1.1.1.1,9.9.9.9:53`). Unset: the system's resolver.
   */
  DOMAIN_DNS_SERVERS: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .transform((value) => value.split(",").map((part) => part.trim()).filter(Boolean))
      .pipe(
        z
          .array(z.string().regex(/^(\d{1,3}(\.\d{1,3}){3}(:\d{1,5})?|\[[0-9a-fA-F:]+\](:\d{1,5})?|[0-9a-fA-F:]+)$/, "must be IP addresses, e.g. 1.1.1.1,9.9.9.9:53"))
          .min(1),
      )
      .optional(),
  ),
  ZOOM_CLIENT_ID: optionalString,
  ZOOM_CLIENT_SECRET: optionalString,
  JITSI_BASE_URL: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .url()
      .default("https://meet.jit.si")
      .transform((value) => value.replace(/\/+$/, "")),
  ),
  /**
   * Own meeting server (INT-016): an HTTP API that makes one call room per booking (POST
   * {bookingUid, title, startTime, endTime} -> {id, url}; PATCH and DELETE /{id}). Off unless the
   * URL and the secret are both set. The URL is the operator's, so it may be on a private network.
   */
  MEETING_SERVER_URL: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .url()
      .transform((value) => value.replace(/\/+$/, ""))
      .optional(),
  ),
  MEETING_SERVER_SECRET: z.preprocess(emptyToUndefined, z.string().min(32, "must be at least 32 characters").optional()),
  MEETING_SERVER_NAME: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(60).default("Video call")),
  /** Lets CalDAV servers and ICS feeds live on private networks (e.g. a LAN Nextcloud). */
  ALLOW_PRIVATE_NETWORK_INTEGRATIONS: booleanish(false),
  /** Lets webhook targets be private/loopback addresses and plain http (e.g. a LAN n8n). */
  WEBHOOK_ALLOW_PRIVATE: booleanish(false),
  /**
   * NTF-009: SMS for workflows. "twilio" or "http" (your own gateway: POST JSON {to, from, body});
   * "none" turns SMS off.
   */
  SMS_PROVIDER: z.enum(["none", "twilio", "http"]).default("none"),
  TWILIO_ACCOUNT_SID: optionalString,
  TWILIO_AUTH_TOKEN: optionalString,
  TWILIO_FROM: optionalString,
  TWILIO_MESSAGING_SERVICE_SID: optionalString,
  SMS_HTTP_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  SMS_HTTP_TOKEN: optionalString,
  SMS_HTTP_FROM: optionalString,
  /** Bearer secret the HTTP gateway sends with inbound replies (STOP). */
  SMS_INBOUND_SECRET: optionalString,
  /**
   * Caps the SMS send job applies: messages per number and in total, per day. With MULTI_TENANT
   * both count per organization, and the per-number cap also across the server.
   */
  SMS_PER_NUMBER_DAILY: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).default(5)),
  SMS_DAILY_LIMIT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).default(500)),
  /** Most SMS per day from the whole server, all organizations together; unset for no such cap. */
  SMS_SERVER_DAILY_LIMIT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).optional()),
  /**
   * PAY-001: Stripe for paid event types. When both are set they win over the keys an
   * administrator enters in Administration; a test key (sk_test_…) keeps everything in test mode.
   */
  STRIPE_SECRET_KEY: z.preprocess(emptyToUndefined, z.string().regex(/^(sk|rk)_(test|live)_\S+$/, "must be a Stripe secret or restricted key (sk_… or rk_…)").optional()),
  STRIPE_WEBHOOK_SECRET: z.preprocess(emptyToUndefined, z.string().regex(/^whsec_\S+$/, "must be a Stripe webhook signing secret (whsec_…)").optional()),
  /** Stripe's API origin; only for tests and local mocks (stripe-mock). */
  STRIPE_API_BASE: z.preprocess(emptyToUndefined, z.string().url().transform((value) => value.replace(/\/+$/, "")).optional()),
  /** PAY-003: minutes an unpaid booking holds its slot before it is released (Stripe's checkout lasts 24 h at most). */
  PAYMENT_HOLD_MINUTES: z.preprocess(emptyToUndefined, z.coerce.number().int().min(5).max(1380).default(15)),
  /** AVL-007: how often connected calendars are re-read (CalDAV/ICS; Google/Microsoft at most every 2 min). */
  CALENDAR_POLL_SECONDS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(30).max(3600).default(300)),
  /** ADM-007: "altcha" adds a privacy-friendly proof-of-work check to public booking. */
  CAPTCHA: z.enum(["off", "altcha"]).default("off"),
  /** Enables GET /api/metrics when set; requests must send "Authorization: Bearer <token>". */
  METRICS_TOKEN: z.preprocess(emptyToUndefined, z.string().min(16).optional()),

  /** The UI and email language when a visitor asks for none we have; an admin setting overrides it. */
  DEFAULT_LOCALE: z.preprocess(emptyToUndefined, z.enum(SUPPORTED_LOCALES).optional()),
  SIGNUP_MODE: z.preprocess(
    emptyToUndefined,
    z.enum(["open", "invite_only", "disabled"]).default("open"),
  ),
  WORKER_MODE: z.preprocess(emptyToUndefined, z.enum(["external", "inline"]).default("external")),
  MIGRATE_ON_START: booleanish(true),
  // Reverse proxies whose X-Forwarded-For entries are trusted (CIDRs, comma-separated).
  TRUSTED_PROXIES: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .default(DEFAULT_TRUSTED_PROXIES)
      .transform((value) =>
        value
          .split(",")
          .map((entry) => entry.trim())
          .filter(Boolean),
      ),
  ),
  /**
   * Origins allowed to frame public booking pages in embed mode (EMB-005), space-separated,
   * e.g. "https://example.com https://*.example.org". Unset = any origin; "none" = no embedding.
   * proxy.ts reads the raw value per request; this validates it at startup.
   */
  EMBED_ALLOWED_ORIGINS: z.string().optional().transform((value, ctx) => {
    try {
      return parseEmbedAllowedOrigins(value);
    } catch (error) {
      ctx.addIssue({ code: "custom", message: error instanceof EmbedOriginsError ? error.message : "is invalid" });
      return z.NEVER;
    }
  }),
  LOG_LEVEL: z.preprocess(
    emptyToUndefined,
    z.enum(["debug", "info", "warn", "error"]).default("info"),
  ),
  SOURCE_URL: z.preprocess(
    emptyToUndefined,
    z.string().url().default(UPSTREAM_SOURCE_URL),
  ),
});

const schema = baseSchema.superRefine((env, ctx) => {
  // A hand-typed or zero-filled key is not random: refuse it in production (NFR-007).
  for (const name of ["ENCRYPTION_KEY", "ENCRYPTION_KEY_PREVIOUS"] as const) {
    const value = env[name];
    if (env.NODE_ENV === "production" && value && new Set(Buffer.from(value, "base64")).size < 16) {
      ctx.addIssue({ code: "custom", path: [name], message: "is not random; generate it with `openssl rand -base64 32`" });
    }
  }
  if (env.NODE_ENV === "production" && PLACEHOLDER_SECRET.test(env.AUTH_SECRET)) {
    ctx.addIssue({ code: "custom", path: ["AUTH_SECRET"], message: "still has the placeholder value from .env.example" });
  }
  // The issuer's discovery document names the endpoints that receive the client secret.
  if (env.NODE_ENV === "production" && env.OIDC_ISSUER && !/^https:\/\//i.test(env.OIDC_ISSUER)) {
    ctx.addIssue({ code: "custom", path: ["OIDC_ISSUER"], message: "must use https in production" });
  }
  if (env.SMS_PROVIDER === "twilio") {
    for (const name of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"] as const) {
      if (!env[name]) ctx.addIssue({ code: "custom", path: [name], message: "is required when SMS_PROVIDER=twilio" });
    }
    if (!env.TWILIO_FROM && !env.TWILIO_MESSAGING_SERVICE_SID) {
      ctx.addIssue({ code: "custom", path: ["TWILIO_FROM"], message: "or TWILIO_MESSAGING_SERVICE_SID is required when SMS_PROVIDER=twilio" });
    }
  }
  if (env.SMS_PROVIDER === "http") {
    if (!env.SMS_HTTP_URL) {
      ctx.addIssue({ code: "custom", path: ["SMS_HTTP_URL"], message: "is required when SMS_PROVIDER=http" });
    } else if (env.NODE_ENV === "production" && !/^https:\/\//i.test(env.SMS_HTTP_URL) && !env.WEBHOOK_ALLOW_PRIVATE) {
      ctx.addIssue({ code: "custom", path: ["SMS_HTTP_URL"], message: "must use https in production" });
    }
    if (!env.SMS_HTTP_TOKEN) ctx.addIssue({ code: "custom", path: ["SMS_HTTP_TOKEN"], message: "is required when SMS_PROVIDER=http" });
    if (!env.SMS_INBOUND_SECRET || env.SMS_INBOUND_SECRET.length < 32) {
      ctx.addIssue({ code: "custom", path: ["SMS_INBOUND_SECRET"], message: "must be at least 32 characters when SMS_PROVIDER=http" });
    }
  }
  // Several organizations need the owner for migrations and the job queue, and an app role under
  // row-level security for requests (checked against the database at startup).
  if (env.MULTI_TENANT && !env.DATABASE_OWNER_URL) {
    ctx.addIssue({ code: "custom", path: ["DATABASE_OWNER_URL"], message: "is required when MULTI_TENANT=true" });
  }
  if (env.PLATFORM_BASE_DOMAIN && env.PLATFORM_BASE_DOMAINS) {
    ctx.addIssue({ code: "custom", path: ["PLATFORM_BASE_DOMAIN"], message: "is replaced by PLATFORM_BASE_DOMAINS: set one of them" });
  }
  const offerNames = Object.keys(env.PLATFORM_BASE_DOMAINS ?? {});
  if (env.PLATFORM_DEFAULT_OFFER && !offerNames.includes(env.PLATFORM_DEFAULT_OFFER)) {
    const message = offerNames.length ? `must be one of PLATFORM_BASE_DOMAINS' offers: ${offerNames.join(", ")}` : "needs PLATFORM_BASE_DOMAINS";
    ctx.addIssue({ code: "custom", path: ["PLATFORM_DEFAULT_OFFER"], message });
  }
  if (env.PLATFORM_SENDERS) {
    const pairs = parsePairs(env.PLATFORM_SENDERS);
    const problems =
      typeof pairs === "string"
        ? [pairs]
        : pairs.flatMap(([offer, value]) => {
            if (!offerNames.includes(offer)) return [`${offer} is not an offer of PLATFORM_BASE_DOMAINS`];
            const sender = senderFrom(value, env.SMTP_FROM);
            return typeof sender === "string" ? [] : [`${offer}: ${sender.error}`];
          });
    for (const message of problems) ctx.addIssue({ code: "custom", path: ["PLATFORM_SENDERS"], message });
  }
  if (env.PLATFORM_EVENTS_URL && !env.PLATFORM_EVENTS_SECRET) {
    ctx.addIssue({ code: "custom", path: ["PLATFORM_EVENTS_SECRET"], message: "is required when PLATFORM_EVENTS_URL is set" });
  }
  if (Boolean(env.STRIPE_SECRET_KEY) !== Boolean(env.STRIPE_WEBHOOK_SECRET)) {
    const missing = env.STRIPE_SECRET_KEY ? "STRIPE_WEBHOOK_SECRET" : "STRIPE_SECRET_KEY";
    ctx.addIssue({ code: "custom", path: [missing], message: "is required when the other Stripe variable is set" });
  }
  checkHosted(env, (name, message) => ctx.addIssue({ code: "custom", path: [name], message }));
  const oidcConfigured = Boolean(env.OIDC_ISSUER && env.OIDC_CLIENT_ID && env.OIDC_CLIENT_SECRET);
  // Without a provider, OIDC_ONLY would leave no way to sign in at all.
  if (env.OIDC_ONLY && !oidcConfigured) {
    ctx.addIssue({ code: "custom", path: ["OIDC_ONLY"], message: "needs OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET" });
  }
  if (env.OIDC_CALDAV_URL) {
    // The calendar connection outlives the sign-in only with a refresh token (INT-017).
    if (!oidcConfigured) {
      ctx.addIssue({ code: "custom", path: ["OIDC_CALDAV_URL"], message: "needs OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET" });
    } else if (!env.OIDC_SCOPES.includes("offline_access")) {
      // Reported on OIDC_CALDAV_URL: OIDC_SCOPES may be unset (its default), which would read "is required".
      ctx.addIssue({
        code: "custom",
        path: ["OIDC_CALDAV_URL"],
        message: "needs offline_access in OIDC_SCOPES, next to a scope that grants calendar access at your provider",
      });
    }
    // Access tokens travel to it; plain http only where private-network integrations are allowed.
    if (env.NODE_ENV === "production" && !/^https:\/\//i.test(env.OIDC_CALDAV_URL) && !env.ALLOW_PRIVATE_NETWORK_INTEGRATIONS) {
      ctx.addIssue({ code: "custom", path: ["OIDC_CALDAV_URL"], message: "must use https in production (unless ALLOW_PRIVATE_NETWORK_INTEGRATIONS=true)" });
    }
  }
});

type RawEnv = z.infer<typeof schema>;

export type OAuthClient = { clientId: string; clientSecret: string };

export type MeetingServer = { url: string; secret: string; name: string };
/**
 * The single sign-on provider (AUTH-007). `name` is the button label. `caldavUrl` (INT-017): its
 * CalDAV server, set when sign-ins also connect the person's calendars there.
 */
export type OidcProvider = OAuthClient & { issuer: string; name: string; scopes: string[]; caldavUrl?: string };

export type Env = RawEnv & {
  oauth: {
    google: OAuthClient | null;
    microsoft: (OAuthClient & { tenantId: string }) | null;
    zoom: OAuthClient | null;
  };
  /** The own meeting server, or null when MEETING_SERVER_URL or MEETING_SERVER_SECRET is unset. */
  meetingServer: MeetingServer | null;
  oidc: OidcProvider | null;
  /** Offers, their base domains and senders (lib/tenant/offers.ts); empty on most servers. */
  platform: PlatformOffers;
  /** Hosted self-serve and its billing (lib/env-hosted.ts): null, and Stripe off, on most servers. */
  selfServe: SelfServe | null;
  billing: Billing;
};

export class EnvValidationError extends Error {
  constructor(public readonly issues: readonly string[]) {
    super(`Invalid environment configuration:\n${issues.map((i) => `  - ${i}`).join("\n")}`);
    this.name = "EnvValidationError";
  }
}

const pair = (id?: string, secret?: string): OAuthClient | null =>
  id && secret ? { clientId: id, clientSecret: secret } : null;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = schema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      const name = issue.path.join(".") || "(root)";
      const received = source[name];
      const detail = received === undefined || received === "" ? "is required" : issue.message;
      return `${name} ${detail}`;
    });
    throw new EnvValidationError(issues);
  }
  const env = result.data;
  const microsoft = pair(env.MICROSOFT_CLIENT_ID, env.MICROSOFT_CLIENT_SECRET);
  const oidc = pair(env.OIDC_CLIENT_ID, env.OIDC_CLIENT_SECRET);
  const platform = platformOffers(env);
  return {
    ...env,
    oauth: {
      google: pair(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET),
      microsoft: microsoft ? { ...microsoft, tenantId: env.MICROSOFT_TENANT_ID } : null,
      zoom: pair(env.ZOOM_CLIENT_ID, env.ZOOM_CLIENT_SECRET),
    },
    meetingServer:
      env.MEETING_SERVER_URL && env.MEETING_SERVER_SECRET
        ? { url: env.MEETING_SERVER_URL, secret: env.MEETING_SERVER_SECRET, name: env.MEETING_SERVER_NAME }
        : null,
    platform,
    ...hostedConfig(env, platform),
    oidc:
      oidc && env.OIDC_ISSUER
        ? {
            ...oidc,
            issuer: env.OIDC_ISSUER,
            name: env.OIDC_NAME,
            scopes: env.OIDC_SCOPES,
            ...(env.OIDC_CALDAV_URL && { caldavUrl: env.OIDC_CALDAV_URL }),
          }
        : null,
  };
}

function platformOffers(env: RawEnv): PlatformOffers {
  const domains = env.PLATFORM_BASE_DOMAINS ?? {};
  const defaultOffer = env.PLATFORM_DEFAULT_OFFER ?? Object.keys(domains)[0] ?? null;
  const pairs = env.PLATFORM_SENDERS ? parsePairs(env.PLATFORM_SENDERS) : [];
  const senders: Record<string, string> = {};
  // Validated by the schema: each pair is an offer's and holds a sender.
  if (typeof pairs !== "string") for (const [offer, value] of pairs) senders[offer] = senderFrom(value, env.SMTP_FROM) as string;
  return {
    domains,
    defaultOffer,
    defaultBaseDomain: (defaultOffer && domains[defaultOffer]) || env.PLATFORM_BASE_DOMAIN || null,
    senders,
  };
}

let cached: Env | undefined;

/** Lazily parsed, process-wide env. Throws EnvValidationError naming each bad variable. */
export function getEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}

/** Test helper: forget the cached env so the next getEnv() re-reads process.env. */
export function resetEnvCache(): void {
  cached = undefined;
}
