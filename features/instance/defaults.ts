import type { InstanceTheme } from "@/db/schema";
import type { SignupMode } from "@/lib/auth/policy";
import type { Locale } from "@/lib/i18n/config";
import { NO_FRAMING, parseEmbedAllowedOrigins } from "@/lib/security/csp";

export const ASSET_KINDS = ["logo", "logo_dark", "favicon", "apple_icon"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export const RADII = ["0rem", "0.375rem", "0.625rem", "1rem"] as const;
export type Radius = (typeof RADII)[number];

export type ThemeChoice = "system" | "light" | "dark";
export type AssetRef = { sha256: string; mimeType: string };
export const CAPTCHA_MODES = ["off", "altcha"] as const;
export type CaptchaMode = (typeof CAPTCHA_MODES)[number];

/** Instance settings with every default applied; consumers never see null for display values. */
export type ResolvedSettings = {
  appName: string;
  description: string;
  hidePoweredBy: boolean;
  hideSourceLink: boolean;
  theme: InstanceTheme;
  radius: Radius | null;
  defaultTheme: ThemeChoice;
  emailFooterText: string | null;
  emailButtonColor: string;
  /** null: the SIGNUP_MODE environment variable decides. */
  signupMode: SignupMode | null;
  /** The check on public booking (ADM-007); null: the CAPTCHA environment variable decides. */
  captcha: CaptchaMode | null;
  /** Who may embed booking pages (EMB-005), as EMBED_ALLOWED_ORIGINS reads it; null: that variable decides. */
  embedAllowedOrigins: string | null;
  /** Sign-in only through the server's identity provider (AUTH-007); null: OIDC_ONLY decides. */
  oidcOnly: boolean | null;
  landingHeadline: string;
  landingBody: string;
  loginMessage: string | null;
  oauthGoogleHidden: boolean;
  oauthMicrosoftHidden: boolean;
  defaultTimeZone: string | null;
  defaultWeekStart: number | null;
  defaultTimeFormat: number | null;
  /** null: the DEFAULT_LOCALE environment variable, then English, decides. */
  defaultLocale: Locale | null;
  /** Every member must set up two-factor sign-in (Users, Security tab). */
  requireTwoFactor: boolean;
  assets: Partial<Record<AssetKind, AssetRef>>;
};

/** Today's built-in branding: an uncustomized instance is branded MeetPad. */
export const DEFAULT_SETTINGS: ResolvedSettings = {
  appName: "MeetPad",
  description: "Open-source scheduling you can host yourself.",
  hidePoweredBy: false,
  hideSourceLink: false,
  theme: {},
  radius: null,
  defaultTheme: "system",
  emailFooterText: null,
  emailButtonColor: "#111827",
  signupMode: null,
  captcha: null,
  embedAllowedOrigins: null,
  oidcOnly: null,
  landingHeadline: "Scheduling you can host yourself",
  landingBody:
    "MeetPad is open-source scheduling with everything Cal.com does for scheduling, with no team or paid restrictions. Share a link, let people book time with you, and keep your data on your own server.",
  loginMessage: null,
  oauthGoogleHidden: false,
  oauthMicrosoftHidden: false,
  defaultTimeZone: null,
  defaultWeekStart: null,
  defaultTimeFormat: null,
  defaultLocale: null,
  requireTwoFactor: false,
  assets: {},
};

/** The DB value wins; otherwise the SIGNUP_MODE environment variable (ADR-0007). */
export function resolveSignupMode(settings: Pick<ResolvedSettings, "signupMode">, envMode: SignupMode): SignupMode {
  return settings.signupMode ?? envMode;
}

/**
 * The settings an organization may choose that were server-wide environment variables before
 * (ADR-0023, Stage 3): the variable is the default of every organization that has not chosen.
 */
export type OrganizationEnvChoices = Pick<ResolvedSettings, "signupMode" | "captcha" | "embedAllowedOrigins" | "oidcOnly">;

/** The variables those settings fall back to, as lib/env.ts parses them (a test may leave some out). */
export type OrganizationEnvDefaults = {
  SIGNUP_MODE?: SignupMode;
  CAPTCHA?: CaptchaMode;
  EMBED_ALLOWED_ORIGINS?: readonly string[];
  OIDC_ONLY?: boolean;
  /** `locked`: the operator requires sign-in through this provider only (`oidc_provider.oidc_only`). */
  oidc?: object | null;
};

export function resolveCaptcha(settings: Pick<ResolvedSettings, "captcha">, envCaptcha: CaptchaMode | undefined): CaptchaMode {
  return settings.captcha ?? envCaptcha ?? "off";
}

/**
 * OIDC-only needs the organization's identity provider: without it nobody could sign in, so the
 * organization's choice (or the variable) only counts while it has one. The operator's lock on
 * the provider wins over the organization's choice.
 */
export function resolveOidcOnly(settings: Pick<ResolvedSettings, "oidcOnly">, env: Pick<OrganizationEnvDefaults, "OIDC_ONLY" | "oidc">): boolean {
  if (!env.oidc) return false;
  if ("locked" in env.oidc && env.oidc.locked === true) return true;
  return settings.oidcOnly ?? env.OIDC_ONLY ?? false;
}

/**
 * Why a choice for OIDC-only cannot be saved, or null: on without a provider nobody could sign in,
 * and off does not count while the operator has fixed it (the page draws that control off).
 */
export function refuseOidcOnly(choice: boolean | null | undefined, provider: { locked?: boolean } | null): string | null {
  if (choice === true && !provider) return "This server has no identity provider to sign in through.";
  if (choice === false && provider?.locked === true) return "Set for this server by its operator.";
  return null;
}

/** The organization's embed allow-list, parsed; a stored list that no longer parses allows no framing. */
export function resolveEmbedAllowedOrigins(settings: Pick<ResolvedSettings, "embedAllowedOrigins">, envOrigins: readonly string[] | undefined): readonly string[] {
  if (settings.embedAllowedOrigins === null) return envOrigins ?? parseEmbedAllowedOrigins(undefined);
  try {
    return parseEmbedAllowedOrigins(settings.embedAllowedOrigins);
  } catch {
    return NO_FRAMING;
  }
}

/**
 * `env` with the organization's choices in place of SIGNUP_MODE, CAPTCHA, EMBED_ALLOWED_ORIGINS
 * and OIDC_ONLY, for code that reads those from the environment.
 */
export function withOrganizationChoices<E extends OrganizationEnvDefaults>(
  env: E,
  settings: OrganizationEnvChoices,
): E & { SIGNUP_MODE: SignupMode; CAPTCHA: CaptchaMode; EMBED_ALLOWED_ORIGINS: readonly string[]; OIDC_ONLY: boolean } {
  return {
    ...env,
    SIGNUP_MODE: resolveSignupMode(settings, env.SIGNUP_MODE ?? "open"),
    CAPTCHA: resolveCaptcha(settings, env.CAPTCHA),
    EMBED_ALLOWED_ORIGINS: resolveEmbedAllowedOrigins(settings, env.EMBED_ALLOWED_ORIGINS),
    OIDC_ONLY: resolveOidcOnly(settings, env),
  };
}

/** Cache-busted public URL of an uploaded asset, or of the built-in default when none is uploaded. */
export function assetUrl(settings: Pick<ResolvedSettings, "assets">, kind: AssetKind): string {
  const ref = settings.assets[kind];
  return ref ? `/api/branding/${kind}?v=${ref.sha256.slice(0, 16)}` : `/api/branding/${kind}`;
}
