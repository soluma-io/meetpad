import { sso } from "@better-auth/sso";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { type GenericOAuthConfig, genericOAuth } from "better-auth/plugins/generic-oauth";
import { magicLink } from "better-auth/plugins/magic-link";
import { twoFactor } from "better-auth/plugins/two-factor";
import { and, count, eq, gt } from "drizzle-orm";
import type { Database } from "@/db/client";
import { acceptInstanceInvitation, hasOpenInstanceInvitation } from "@/features/admin-users/server/invitations";
import { resolveSignupMode } from "@/features/instance/defaults";
import { loadInstanceSettings } from "@/features/instance/server/service";
import { findSamlProviderForDomain, samlProviderAllowsIdpInitiated, samlProviderDomains } from "@/features/sso/server/lookup";
import * as schema from "@/db/schema";
import type { Env, OidcProvider } from "@/lib/env";

/** The organization's provider (features/sso/server/oidc-provider.ts) or the env one: `requiredOrgClaim` limits it to one organization of the provider. */
export type AuthOidcProvider = OidcProvider & { requiredOrgClaim?: string | null };
import type { EmailRequest } from "@/lib/jobs/queues";
import { errorSummary, logger } from "@/lib/logger";
import { mustSetUpTwoFactor } from "@/features/account/server/two-factor";
import { promoteIfNoAdmin } from "./admin";
import { newUserDefaults } from "./user-defaults";
import { impersonation } from "./impersonation";
import { auditPlugin, recordSignInFailed, recordSignOut } from "./audit";
import { clearFailedLogins, hitAccountLimit, releaseLatestAttempt, reserveSignInAttempt } from "./lockout";
import { isOidcCallback, isOidcIdTokenSignIn, OIDC_PROVIDER_ID, ORG_MISMATCH_CODE, orgClaimMatches, oidcProfileToUser, refusedWhenOidcOnly } from "./oidc";
import { type OidcSignIn, takeOidcTokens, withholdOidcTokens } from "./oidc-tokens";
import { domainCovers, emailDomain, isSamlSignIn, isSsoEndpointRefused, SAML_ACS_PATH, samlAcsProviderId, SSO_SIGN_IN_PATH } from "./saml";
import { isUnsolicitedSamlResponse } from "./saml-response";
import { challengeLinkSignIn, isLinkSignIn } from "./two-factor-challenge";
import { decideSignup } from "./policy";
import { assertSeatAvailable, EntitlementError } from "@/lib/entitlements";
import { isMultiTenant } from "@/lib/tenant/mode";
import { organizationServes } from "@/lib/tenant/status";

export type SendEmail = (request: EmailRequest) => Promise<void>;

export type AuthDeps = {
  db: Database;
  env: Pick<Env, "APP_URL" | "AUTH_SECRET" | "SIGNUP_MODE" | "TRUSTED_PROXIES" | "oauth" | "OIDC_ONLY"> & Partial<Pick<Env, "DEFAULT_LOCALE">> & { oidc: AuthOidcProvider | null };
  sendEmail: SendEmail;
  /**
   * INT-017, with OIDC_CALDAV_URL set: receives each successful OIDC sign-in's tokens, after the
   * sign-in. Must only schedule its work (the response doesn't wait) and is never allowed to
   * fail the sign-in.
   */
  onOidcSignIn?: (signIn: OidcSignIn) => void;
  /**
   * INT-020: an account was created or changed (its address may be new), so its calendars from the
   * organization's delegations may need connecting or removing. Must only schedule its work and
   * is never allowed to fail the request.
   */
  onUserChanged?: (userId: string) => void;
  /**
   * Other origins of the same organization (its other hosts, ADR-0023). `env.APP_URL` is the
   * organization's primary origin; requests from these are accepted as well.
   */
  trustedOrigins?: string[];
  /** Where Google and Microsoft send people back, when not to this organization's own host (ADR-0024). */
  socialCallbackOrigin?: string;
};

const SIGN_IN_EMAIL = "/sign-in/email";
// Per-account limits for endpoints that send email (AUTH-004), in addition to per-IP limits.
const ACCOUNT_LIMITED: Record<string, { windowMs: number; max: number }> = {
  "/sign-in/magic-link": { windowMs: 15 * 60_000, max: 5 },
  "/request-password-reset": { windowMs: 15 * 60_000, max: 5 },
};

const bodyEmail = (body: unknown): string | undefined => {
  const email = (body as { email?: unknown } | undefined)?.email;
  return typeof email === "string" ? email.trim().toLowerCase() : undefined;
};

// Right-most X-Forwarded-For hop: the address appended by our own reverse proxy.
const forwardedFor = (headers?: Headers): string | null =>
  headers?.get("x-forwarded-for")?.split(",").at(-1)?.trim() || null;

/** Endpoints whose user update marks the address verified because its owner opened a link sent to it. */
const ADDRESS_PROOF_PATHS = new Set(["/verify-email", "/magic-link/verify"]);

const SIGNUP_MESSAGES = {
  SIGNUP_DISABLED: "Sign-ups are disabled on this instance.",
  INVITE_REQUIRED: "This instance is invite-only.",
} as const;

const signupRejected = (reason: keyof typeof SIGNUP_MESSAGES) =>
  new APIError("FORBIDDEN", { message: SIGNUP_MESSAGES[reason], code: reason });

/** The organization's plan has no free seat (ADR-0023, Stage 5); only on a hosted server. */
async function assertSeat(db: Database): Promise<void> {
  try {
    await assertSeatAvailable(db);
  } catch (error) {
    if (error instanceof EntitlementError) throw new APIError("FORBIDDEN", { message: error.message, code: "SEAT_LIMIT_REACHED" });
    throw error;
  }
}

const oidcOnlyRejected = () =>
  new APIError("FORBIDDEN", { message: "This instance signs people in through its identity provider only.", code: "OIDC_ONLY" });

/**
 * The single sign-on provider (AUTH-007), registered by Better Auth as a social provider.
 * Endpoints come from discovery; ID tokens are verified against its JWKS (signature, issuer,
 * audience, nonce), and the provider stays unavailable until discovery yields them (retried on
 * the next sign-in). Signing out ends only the local session, as with Google and Microsoft.
 */
function oidcProviderConfig(oidc: AuthOidcProvider): GenericOAuthConfig {
  const requiredOrgClaim = oidc.requiredOrgClaim ?? null;
  return {
    providerId: OIDC_PROVIDER_ID,
    name: oidc.name,
    discoveryUrl: `${oidc.issuer}/.well-known/openid-configuration`,
    requireIdTokenVerification: true,
    clientId: oidc.clientId,
    clientSecret: oidc.clientSecret,
    scopes: oidc.scopes,
    pkce: true,
    disableProviderLogout: true,
    // ADR-0023: one provider app may serve several organizations (Soluma's Zitadel). A person of
    // another of its organizations is refused here, before any account is found or made, even
    // with a valid token of the same issuer. The profile is the verified ID token's claims, or
    // the provider's userinfo answer; `hooks.after` turns the error into the sign-in page's notice.
    mapProfileToUser: (profile) => {
      if (!orgClaimMatches(profile, requiredOrgClaim)) {
        logger.warn("auth.oidc_organization_mismatch", { issuer: oidc.issuer });
        throw new APIError("FORBIDDEN", { message: "This account belongs to another organization.", code: ORG_MISMATCH_CODE });
      }
      return oidcProfileToUser(profile);
    },
    // AUTH-007 (Soluma, Zitadel): the provider owns the name and picture, so each sign-in copies them
    // onto the account. The email is not copied (see `user.update.before` below): the account is found
    // by the provider's `sub`, and its address stays the one it was made with.
    overrideUserInfo: true,
  };
}

const ssoRejected = (status: "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND", code: string, message: string) => new APIError(status, { message, code });

/**
 * "Sign in with SSO" (ADR-0020): the sign-in page sends the work email; the provider is chosen
 * here from the email's domain, never by the client, and only SAML is offered.
 */
async function routeSamlSignIn(db: Database, body: unknown): Promise<{ providerId: string; providerType: "saml" }> {
  const fields = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  if (fields.providerType !== "saml" || fields.providerId !== undefined || fields.domain !== undefined || fields.organizationSlug !== undefined) {
    throw ssoRejected("BAD_REQUEST", "SSO_REQUEST_INVALID", "Sign in with SSO takes a work email only.");
  }
  const domain = typeof fields.email === "string" ? emailDomain(fields.email) : null;
  if (!domain) throw ssoRejected("BAD_REQUEST", "SSO_REQUEST_INVALID", "Enter your work email.");
  const providerId = await findSamlProviderForDomain(db, domain);
  if (!providerId) throw ssoRejected("NOT_FOUND", "SSO_PROVIDER_NOT_FOUND", "Single sign-on isn't set up for this email domain.");
  return { providerId, providerType: "saml" };
}

/**
 * The plugin doesn't check the asserted email against the provider's domains; an identity
 * provider may only create accounts inside the domains an admin assigned to it.
 */
async function assertSamlDomain(db: Database, email: string, providerId: string | null): Promise<void> {
  const domains = providerId ? await samlProviderDomains(db, providerId) : null;
  const domain = emailDomain(email);
  if (!domains || !domain || !domains.some((claimed) => domainCovers(claimed, domain))) {
    throw ssoRejected("FORBIDDEN", "SSO_DOMAIN_MISMATCH", "This identity provider can't sign in this email address.");
  }
}

/**
 * IdP-initiated sign-in is a per-provider choice (ADR-0020): the plugin's switch is on for the
 * instance, and this refuses an unsolicited response (no `InResponseTo`) for every provider whose
 * admin didn't allow it, before the plugin reads it. A solicited one still has to match a request
 * the plugin stored, so adding an `InResponseTo` gets nobody past this.
 */
async function refuseUnsolicitedSamlResponse(db: Database, ctx: { params?: unknown; body?: unknown }, appUrl: string): Promise<string | null> {
  const providerId = (ctx.params as { providerId?: unknown } | undefined)?.providerId;
  const samlResponse = (ctx.body as { SAMLResponse?: unknown } | undefined)?.SAMLResponse;
  if (!isUnsolicitedSamlResponse(samlResponse)) return null;
  if (typeof providerId === "string" && (await samlProviderAllowsIdpInitiated(db, providerId))) return null;
  return `${appUrl}/login?error=unsolicited_response`;
}

/**
 * Where a failed SAML sign-in ends: the plugin sends some failures (e.g. "account not linked") to
 * the success URL with `?error=`. Every failure goes to the sign-in page, which explains the code.
 */
export function samlFailureRedirect(location: string | null | undefined, appUrl: string): string | null {
  if (!location) return null;
  let url: URL;
  try {
    url = new URL(location, appUrl);
  } catch {
    return null;
  }
  const error = url.searchParams.get("error");
  if (!error || url.pathname === "/login") return null;
  return `${appUrl}/login?error=${encodeURIComponent(error)}`;
}

const acceptLanguageOf = (context: { headers?: Headers; request?: Request } | null | undefined): string | null =>
  context?.request?.headers.get("accept-language") ?? context?.headers?.get("accept-language") ?? null;

export function createAuth({ db, env, sendEmail, onOidcSignIn, onUserChanged, trustedOrigins, socialCallbackOrigin }: AuthDeps) {
  const userChanged = (userId: string) => {
    try {
      onUserChanged?.(userId);
    } catch (error) {
      logger.error("auth.user_changed_hook_failed", errorSummary(error));
    }
  };
  const callback = (provider: "google" | "microsoft") => socialCallbackOrigin && { redirectURI: `${socialCallbackOrigin}/api/auth/callback/${provider}` };
  const socialProviders = {
    ...(env.oauth.google && { google: { ...env.oauth.google, prompt: "select_account" as const, ...callback("google") } }),
    ...(env.oauth.microsoft && { microsoft: { ...env.oauth.microsoft, ...callback("microsoft") } }),
  };

  /**
   * Invite-only (AUTH-005, TEAM-002): an address with an open team invitation or instance
   * invitation (Settings > Users) may create its account, but only through
   * a path that proves the address (email sign-in link or OAuth), never with a password: a
   * password sign-up would reveal that an invitation exists and could pre-create the invitee's
   * account with an attacker's password. People from the OIDC provider (AUTH-007) are let in
   * whatever the mode: the identity provider decides who exists.
   */
  const currentSignupDecision = async (email: string | undefined, via: { passwordSignup: boolean; singleSignOn: boolean }) => {
    // Admins can override SIGNUP_MODE in the UI (ADM-009); read uncached, sign-ups are rare.
    const mode = resolveSignupMode(await loadInstanceSettings(db), env.SIGNUP_MODE);
    const [{ value }] = await db.select({ value: count() }).from(schema.user);
    const now = new Date();
    const invited =
      mode === "invite_only" && email && !via.passwordSignup && !via.singleSignOn
        ? (await db.$count(schema.teamInvitation, and(eq(schema.teamInvitation.email, email.toLowerCase()), gt(schema.teamInvitation.expiresAt, now)))) > 0 ||
          (await hasOpenInstanceInvitation(db, email, now))
        : false;
    return decideSignup({ mode, existingUserCount: value, invited, singleSignOn: via.singleSignOn, firstAccountAdmin: !isMultiTenant() });
  };

  /**
   * An instance invitation is used up (its role given) only by an account that has proven it owns
   * the address: made through an email link or Google/Microsoft with a verified address, or
   * verified later through the verification link. Never on an OIDC sign-in: that provider's
   * `email_verified` is no proof (see `accountLinking` below), so its accounts keep "user".
   */
  const acceptInvitationIfProven = async (account: { id: string; email: string; emailVerified: boolean }, context: Parameters<typeof isOidcCallback>[0]) => {
    if (!account.emailVerified || isOidcCallback(context)) return;
    try {
      const role = await acceptInstanceInvitation(db, account, new Date());
      if (role) logger.info("auth.instance_invitation_accepted", { userId: account.id, role });
    } catch (error) {
      // The account exists either way; an admin can still set the role by hand.
      logger.error("auth.instance_invitation_accept_failed", { userId: account.id, ...errorSummary(error) });
    }
  };

  return betterAuth({
    appName: "MeetPad",
    baseURL: env.APP_URL,
    ...(trustedOrigins?.length && { trustedOrigins }),
    secret: env.AUTH_SECRET,
    telemetry: { enabled: false },
    // Failures that can't name their own error page (a replayed or stale OAuth callback whose
    // state is spent) come back to the sign-in page, which explains known codes. Better Auth's
    // default sends them to the landing page in production, with no word of what happened.
    onAPIError: { errorURL: `${env.APP_URL}/login` },
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
        rateLimit: schema.rateLimit,
        twoFactor: schema.twoFactor,
        ssoProvider: schema.ssoProvider,
      },
    }),
    advanced: {
      // With trusted proxies set, the client IP is the right-most untrusted X-Forwarded-For hop,
      // so a client-supplied header can't spoof it (see docs/03-architecture/self-hosting.md).
      ipAddress: { ipAddressHeaders: ["x-forwarded-for"], trustedProxies: env.TRUSTED_PROXIES },
    },
    account: {
      // Sign-in OAuth tokens (Google/Microsoft/OIDC login) are stored encrypted, like
      // integration credentials (NFR-007).
      encryptOAuthTokens: true,
      // A sign-in is joined to an account only by the provider's own key (`sub`, the account row's
      // accountId), never by email (Soluma, Zitadel cutover): an identity provider with several
      // organisations lets each organisation's user managers mark any address verified, so
      // `email_verified` is no proof that this person owns it. A first sign-in whose address
      // belongs to an existing account is refused ("account_not_linked") instead of taking it
      // over; existing accounts get their row from the operator (Soluma's prelink script).
      // No provider is listed in `trustedProviders`.
      accountLinking: { enabled: true, disableImplicitLinking: true, trustedProviders: [] },
    },
    user: {
      // None of these are accepted from sign-up/update-user input; profile changes go through
      // the Zod-validated settings action.
      additionalFields: {
        username: { type: "string", required: false, input: false },
        timeZone: { type: "string", required: false, defaultValue: "UTC", input: false },
        locale: { type: "string", required: false, defaultValue: "en", input: false },
        weekStart: { type: "number", required: false, defaultValue: 1, input: false },
        timeFormat: { type: "number", required: false, defaultValue: 24, input: false },
        role: { type: "string", required: false, defaultValue: "user", input: false },
        disabledAt: { type: "date", required: false, input: false },
        /** ADM-016: changed only through Settings > Security (the consent action). */
        impersonationConsent: { type: "string", required: false, defaultValue: "none", input: false },
      },
    },
    // Sessions end after 7 days without use; each day of use extends them (documented in security.md).
    // An admin signed in as a member (ADM-016) has a session marked with who and whether changes are
    // allowed; only the impersonation plugin sets these.
    session: {
      expiresIn: 7 * 24 * 60 * 60,
      updateAge: 24 * 60 * 60,
      additionalFields: {
        impersonatedBy: { type: "string", required: false, input: false },
        impersonationWrite: { type: "boolean", required: false, defaultValue: false, input: false },
      },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 10,
      resetPasswordTokenExpiresIn: 60 * 60,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) =>
        sendEmail({ to: user.email, template: "reset-password", props: { name: user.name, url } }),
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true, // unverified sign-in attempts get a fresh link (sign-in is rate-limited)
      // OIDC_ONLY: a verification link still verifies the address, but only the provider signs in.
      autoSignInAfterVerification: !env.OIDC_ONLY,
      expiresIn: 24 * 60 * 60,
      sendVerificationEmail: async ({ user, url }) =>
        sendEmail({ to: user.email, template: "verify-email", props: { name: user.name, url } }),
    },
    socialProviders,
    rateLimit: {
      enabled: true,
      storage: "database",
      modelName: "rateLimit",
      window: 60,
      max: 100,
      customRules: {
        [SIGN_IN_EMAIL]: { window: 60, max: 10 },
        "/sign-in/magic-link": { window: 60, max: 5 },
        "/request-password-reset": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 5 },
        "/sign-in/sso": { window: 60, max: 10 }, // only starts a redirect; a typo shouldn't lock someone out
      },
    },
    databaseHooks: {
      user: {
        create: {
          // Covers every creation path (email, magic link, OAuth). Everyone starts as "user".
          before: async (user, context) => {
            // SAML (ADR-0020): only inside the provider's domains; the address is then as proven
            // as the identity provider the admin assigned to that domain, so no verification email.
            const saml = isSamlSignIn(context);
            if (saml) await assertSamlDomain(db, user.email, samlAcsProviderId(context));
            const decision = await currentSignupDecision(user.email, {
              passwordSignup: context?.path === "/sign-up/email",
              singleSignOn: (env.oidc !== null && isOidcCallback(context)) || saml,
            });
            if (!decision.allowed) throw signupRejected(decision.reason);
            await assertSeat(db);
            return {
              data: {
                ...user,
                ...(await newUserDefaults(db, acceptLanguageOf(context), env.DEFAULT_LOCALE)),
                ...(saml && { emailVerified: true }),
                role: "user",
              },
            };
          },
          // First-run bootstrap happens after commit, under a lock: exactly one admin (AUTH-005).
          after: async (user, context) => {
            if (await promoteIfNoAdmin(db, user.id)) logger.info("auth.first_admin_created");
            userChanged(user.id);
            await acceptInvitationIfProven(user, context);
          },
        },
        update: {
          // The OIDC sign-in's profile copy (overrideUserInfo) also writes the provider's email;
          // drop it so the account keeps its own address. Better Auth merges hook data into the
          // update and skips undefined fields, so these two are left out of the write.
          before: async (data, context) => {
            if (isOidcCallback(context) && "email" in data) return { data: { email: undefined, emailVerified: undefined } };
          },
          // An email link proves the address, but not who made the account: anyone can sign up
          // with a password for an invited address before its owner does, and the owner's later
          // link would then hand the invited role to that password's holder. So only an account
          // with no password takes its invitation here; a password account stays Member and an
          // administrator sets its role by hand.
          after: async (user, context) => {
            userChanged(user.id);
            if (!context || !ADDRESS_PROOF_PATHS.has(context.path)) return;
            const passwords = await db.$count(schema.account, and(eq(schema.account.userId, user.id), eq(schema.account.providerId, "credential")));
            if (passwords === 0) await acceptInvitationIfProven(user, context);
          },
        },
      },
      // INT-017: the sign-in's OAuth tokens go to the calendar credential; Better Auth keeps none
      // (see lib/auth/oidc-tokens.ts). Off without OIDC_CALDAV_URL: tokens are stored as before.
      ...(env.oidc?.caldavUrl && {
        account: {
          create: { before: async (account, context) => withholdOidcTokens(account, context) },
          update: { before: async (account, context) => withholdOidcTokens(account, context) },
        },
      }),
      session: {
        create: {
          // Disabled accounts can't obtain a session through any sign-in method.
          before: async (session, context) => {
            const [row] = await db
              .select({ disabledAt: schema.user.disabledAt, email: schema.user.email })
              .from(schema.user)
              .where(eq(schema.user.id, session.userId));
            if (row?.disabledAt) {
              throw new APIError("FORBIDDEN", { message: "This account has been disabled.", code: "ACCOUNT_DISABLED" });
            }
            // A suspended or cancelled organization (ADR-0023, Stage 5): nobody signs in, even while
            // the proxy's cached status still lets the request through.
            if (!(await organizationServes(db))) {
              throw new APIError("FORBIDDEN", { message: "This organization is not available.", code: "ORGANIZATION_SUSPENDED" });
            }
            // SAML (ADR-0020): every sign-in, not only the first, must be inside the provider's
            // domains, so taking a domain away from a provider takes its sign-ins away at once.
            if (row && isSamlSignIn(context)) await assertSamlDomain(db, row.email, samlAcsProviderId(context));
          },
        },
        // ADM-010: signing out (sign-ins are recorded by the audit plugin below).
        delete: { after: async (session, context) => recordSignOut(db, session, context, env.TRUSTED_PROXIES) },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // OIDC_ONLY (AUTH-007): no passwords, email links or other providers; the setting is
        // instance-wide, not secret.
        if (env.OIDC_ONLY && refusedWhenOidcOnly(ctx)) throw oidcOnlyRejected();
        // SAML (ADR-0020): providers are managed through the admin service only.
        if (isSsoEndpointRefused(ctx.path)) throw new APIError("NOT_FOUND");
        if (ctx.path === SSO_SIGN_IN_PATH) return { context: { body: await routeSamlSignIn(db, ctx.body) } };
        if (ctx.path === SAML_ACS_PATH) {
          const refused = await refuseUnsolicitedSamlResponse(db, ctx, env.APP_URL);
          if (refused) throw ctx.redirect(refused);
        }
        if (isOidcIdTokenSignIn(ctx)) {
          throw new APIError("BAD_REQUEST", { message: "Sign in through the provider's sign-in page.", code: "ID_TOKEN_NOT_SUPPORTED" });
        }
        // Better Auth turns 403s from sign-up into a generic success (anti-enumeration), so
        // reject closed sign-ups before the handler runs. The mode is instance-wide, not secret.
        if (ctx.path === "/sign-up/email") {
          const decision = await currentSignupDecision(bodyEmail(ctx.body) ?? undefined, { passwordSignup: true, singleSignOn: false });
          if (!decision.allowed) throw signupRejected(decision.reason);
          await assertSeat(db);
        }
        const email = bodyEmail(ctx.body);
        if (!email) return;
        if (ctx.path === SIGN_IN_EMAIL) {
          const lock = await reserveSignInAttempt(db, email, forwardedFor(ctx.request?.headers));
          if (lock.locked) {
            await recordSignInFailed(db, ctx, "ACCOUNT_LOCKED", env.TRUSTED_PROXIES);
            throw new APIError("TOO_MANY_REQUESTS", {
              message: "Too many failed sign-in attempts. Try again later or use a sign-in link.",
              code: "ACCOUNT_LOCKED",
            });
          }
        }
        const limit = ACCOUNT_LIMITED[ctx.path];
        if (limit && (await hitAccountLimit(db, { key: `acct:${ctx.path}:${email}`, ...limit }))) {
          throw new APIError("TOO_MANY_REQUESTS", { message: "Too many requests for this account. Try again later." });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (isLinkSignIn(ctx.path)) return challengeLinkSignIn(ctx);
        if (isSamlSignIn(ctx)) {
          const redirect = samlFailureRedirect(ctx.context.responseHeaders?.get("location"), env.APP_URL);
          if (redirect) throw ctx.redirect(redirect);
          return;
        }
        if (isOidcCallback(ctx)) {
          const returned = ctx.context.returned;
          if (isAPIError(returned) && returned.body?.code === ORG_MISMATCH_CODE) throw ctx.redirect(`${env.APP_URL}/login?error=organization_mismatch`);
          // Only a completed sign-in has a new session; failed ones drop the withheld tokens.
          const tokens = takeOidcTokens(ctx.context);
          const session = ctx.context.newSession;
          if (!tokens || !session || !onOidcSignIn) return;
          try {
            onOidcSignIn({ userId: session.user.id, tokens });
          } catch (error) {
            logger.error("auth.oidc_sign_in_handoff_failed", errorSummary(error));
          }
          return;
        }
        if (ctx.path !== SIGN_IN_EMAIL) return;
        const email = bodyEmail(ctx.body);
        if (!email) return;
        const returned = ctx.context.returned;
        if (!isAPIError(returned)) return clearFailedLogins(db, email);
        // A wrong password (401) keeps its reserved attempt; the lockout rejection (429) never
        // reserved one; anything else (e.g. unverified email) isn't a password guess.
        if (returned.statusCode !== 401 && returned.statusCode !== 429) await releaseLatestAttempt(db, email);
      }),
    },
    plugins: [
      magicLink({
        expiresIn: 15 * 60,
        storeToken: "hashed",
        sendMagicLink: async ({ email, url }) => sendEmail({ to: email, template: "magic-link", props: { url } }),
      }),
      genericOAuth({ config: env.oidc ? [oidcProviderConfig(env.oidc)] : [] }),
      // Wrong second-factor codes count towards the plugin's own account lockout (10 failures,
      // 15 minutes); lib/auth/lockout.ts keeps counting password guesses only. Members without a
      // password (email link or provider only) set up and turn off two-factor with their session;
      // anyone with a password must give it. Email-link sign-ins get the same challenge
      // (lib/auth/two-factor-challenge.ts).
      twoFactor({ issuer: "MeetPad", allowPasswordless: true }),
      // ADM-016: admins sign in as members who allowed it, and the member is emailed each time;
      // see lib/auth/impersonation.ts.
      impersonation({ db, twoFactorPending: (person) => mustSetUpTwoFactor(db, person, { oidcOnly: env.OIDC_ONLY }), sendEmail, appUrl: env.APP_URL }),
      // SAML 2.0 (AUTH-007, ADR-0020). Providers come from the admin UI; the plugin's own
      // management endpoints are refused above (and `providersLimit: 0` refuses registration too).
      // Responses must be signed (Response or Assertion), carry validity timestamps and use no
      // deprecated algorithm. They must answer a request we sent, unless the provider's admin
      // allowed IdP-initiated sign-in (checked per provider in `hooks.before` above).
      sso({
        providersLimit: 0,
        saml: { requireTimestamps: true, algorithms: { onDeprecated: "reject" }, allowIdpInitiated: true },
        // `organization_id` is the tenant column (ADR-0023); the plugin's own field lives beside it.
        schema: { ssoProvider: { fields: { organizationId: "ssoOrganizationId" } } },
      }),
      // ADM-010: after the two-factor and SSO plugins, so a sign-in still owing a code is not recorded.
      auditPlugin(db, env.TRUSTED_PROXIES),
      nextCookies(), // must stay last
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
