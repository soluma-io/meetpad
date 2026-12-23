import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { IntegrationError, type IntegrationErrorKind } from "./errors";
import type { FetchLike, OAuthConfig, OAuthCredential, TokenEndpoint } from "./types";

/** OAuth 2.0 authorization code flow with PKCE, shared by Google, Microsoft and Zoom. */

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function buildAuthorizeUrl(
  config: OAuthConfig,
  params: { clientId: string; redirectUri: string; state: string; codeChallenge: string },
): string {
  const url = new URL(config.authorizeUrl);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    scope: config.scopes.join(" "),
    state: params.state,
    code_challenge: params.codeChallenge,
    code_challenge_method: "S256",
    ...config.authorizeParams,
  }).toString();
  return url.toString();
}

const tokenResponse = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().optional(),
  expires_in: z.coerce.number().positive().optional(),
  scope: z.string().optional(),
});

type Client = { clientId: string; clientSecret: string };

/** An OAuth error code as RFC 6749 §5.2 shapes it (letters and underscores); anything else is not kept. */
const oauthErrorCode = (value: unknown) => (typeof value === "string" && /^[a-z_]{1,64}$/i.test(value) ? value : undefined);

/**
 * A description that says the presented refresh token, or the person it belongs to, is no good
 * (not that a parameter is missing). Zitadel, for one, answers invalid_request with an error key:
 * Errors.User.RefreshToken.Invalid for a token it cannot read (another instance's, say),
 * Errors.OIDCSession.RefreshTokenInvalid for one used, revoked or expired, Errors.User.NotActive
 * for a person deactivated, locked or deleted.
 */
const TOKEN_REFUSED =
  /^Errors\.(User|OIDCSession)\.|refresh[\s_.-]?token[\s_.-]*(is[\s_.-]*)?(invalid|expired|revoked|not[\s_.-]?found|unknown)|\b(invalid|expired|revoked|unknown)[\s_.-]*refresh[\s_.-]?token/i;

/**
 * What a token endpoint's refusal means (RFC 6749 §5.2), for the code exchange and the refresh.
 * A refusal of the grant (the code or refresh token is expired, revoked, already used or one the
 * provider cannot read) only the person can cure: "auth", reconnect (INT-012). Some providers
 * answer the last ones with invalid_request and a description naming the token. A refusal of
 * this server's own request or client (a wrong client secret, a grant not allowed, a malformed
 * request) is ours to fix and must not send everyone to reconnect: "invalid".
 */
export function tokenRefusalKind(status: number, error: string | undefined, description: string | undefined): IntegrationErrorKind {
  if (status === 429 || error === "slow_down") return "rate_limited";
  if (status >= 500 || error === "temporarily_unavailable") return "transient";
  if (error === "invalid_grant") return "auth";
  if (error === "invalid_request" && description && TOKEN_REFUSED.test(description)) return "auth";
  return "invalid";
}

async function tokenRequest(fetch: FetchLike, config: TokenEndpoint, client: Client, form: Record<string, string>) {
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
  const body = new URLSearchParams(form);
  if (config.clientAuth === "basic") {
    headers.authorization = `Basic ${Buffer.from(`${client.clientId}:${client.clientSecret}`).toString("base64")}`;
  } else {
    body.set("client_id", client.clientId);
    body.set("client_secret", client.clientSecret);
  }
  const res = await fetch(config.tokenUrl, { method: "POST", headers, body });
  const json = (await res.json().catch(() => ({}))) as { error?: unknown; error_description?: unknown };
  if (!res.ok) {
    const error = oauthErrorCode(json.error);
    const kind = tokenRefusalKind(res.status, error, typeof json.error_description === "string" ? json.error_description : undefined);
    throw new IntegrationError(kind, `Token request failed (${error ?? res.status})`, res.status, error);
  }
  const parsed = tokenResponse.safeParse(json);
  if (!parsed.success) throw new IntegrationError("invalid", "Unexpected token response");
  return parsed.data;
}

export async function exchangeCode(
  fetch: FetchLike,
  config: TokenEndpoint,
  client: Client,
  params: { code: string; codeVerifier: string; redirectUri: string; now: number },
): Promise<OAuthCredential> {
  const t = await tokenRequest(fetch, config, client, {
    grant_type: "authorization_code",
    code: params.code,
    code_verifier: params.codeVerifier,
    redirect_uri: params.redirectUri,
  });
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token,
    expiresAt: params.now + (t.expires_in ?? 3600) * 1000,
    scope: t.scope,
  };
}

export async function refreshAccessToken(
  fetch: FetchLike,
  config: TokenEndpoint,
  client: Client,
  credential: OAuthCredential,
  now: number,
): Promise<OAuthCredential> {
  if (!credential.refreshToken) throw new IntegrationError("auth", "No refresh token; reconnect the account");
  const t = await tokenRequest(fetch, config, client, { grant_type: "refresh_token", refresh_token: credential.refreshToken });
  return {
    accessToken: t.access_token,
    // Providers may rotate refresh tokens; keep the old one if none is returned.
    refreshToken: t.refresh_token ?? credential.refreshToken,
    expiresAt: now + (t.expires_in ?? 3600) * 1000,
    scope: t.scope ?? credential.scope,
  };
}

/** Refresh when the access token expires within this margin. */
export const REFRESH_MARGIN_MS = 60_000;

export const needsRefresh = (credential: OAuthCredential, now: number) => credential.expiresAt - REFRESH_MARGIN_MS <= now;

export const oauthCredentialSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().optional(),
  expiresAt: z.number(),
  scope: z.string().optional(),
});

/** Bearer-authenticated JSON request helper for OAuth providers. */
export function bearer(credential: OAuthCredential, extra: Record<string, string> = {}): Record<string, string> {
  return { authorization: `Bearer ${credential.accessToken}`, accept: "application/json", ...extra };
}
