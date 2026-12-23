import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { buildAuthorizeUrl, createPkce, exchangeCode, needsRefresh, refreshAccessToken } from "./oauth";
import type { OAuthConfig } from "./types";

const config: OAuthConfig = {
  authorizeUrl: "https://auth.example.com/authorize",
  tokenUrl: "https://auth.example.com/token",
  scopes: ["a", "b"],
  authorizeParams: { access_type: "offline" },
  clientAuth: "body",
  accountLabel: async () => "x",
};
const client = { clientId: "cid", clientSecret: "secret" };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("oauth", () => {
  it("creates a valid S256 PKCE pair", () => {
    const { verifier, challenge } = createPkce();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
  });

  it("builds the authorize URL with state, PKCE and extra params", () => {
    const url = new URL(buildAuthorizeUrl(config, { clientId: "cid", redirectUri: "https://app/cb", state: "st", codeChallenge: "ch" }));
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "cid",
      redirect_uri: "https://app/cb",
      scope: "a b",
      state: "st",
      code_challenge: "ch",
      code_challenge_method: "S256",
      access_type: "offline",
    });
  });

  it("exchanges a code with client credentials in the body", async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = new URLSearchParams(String(init?.body));
      expect(Object.fromEntries(body)).toMatchObject({ grant_type: "authorization_code", code: "c", code_verifier: "v", client_id: "cid", client_secret: "secret" });
      return json({ access_token: "at", refresh_token: "rt", expires_in: 3600 });
    });
    const cred = await exchangeCode(fetch, config, client, { code: "c", codeVerifier: "v", redirectUri: "https://app/cb", now: 1000 });
    expect(cred).toEqual({ accessToken: "at", refreshToken: "rt", expiresAt: 1000 + 3_600_000, scope: undefined });
  });

  it("uses HTTP Basic client auth when configured (Zoom)", async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from("cid:secret").toString("base64")}`);
      expect(String(init?.body)).not.toContain("client_secret");
      return json({ access_token: "at", expires_in: 60 });
    });
    await exchangeCode(fetch, { ...config, clientAuth: "basic" }, client, { code: "c", codeVerifier: "v", redirectUri: "r", now: 0 });
  });

  it("refreshes, keeping the old refresh token when none is rotated", async () => {
    const fetch = vi.fn(async () => json({ access_token: "new", expires_in: 100 }));
    const next = await refreshAccessToken(fetch, config, client, { accessToken: "old", refreshToken: "rt", expiresAt: 0 }, 5000);
    expect(next).toMatchObject({ accessToken: "new", refreshToken: "rt", expiresAt: 5000 + 100_000 });
  });

  it("maps invalid_grant to an auth error (reconnect needed)", async () => {
    const fetch = vi.fn(async () => json({ error: "invalid_grant" }, 400));
    await expect(refreshAccessToken(fetch, config, client, { accessToken: "a", refreshToken: "r", expiresAt: 0 }, 0)).rejects.toMatchObject({ kind: "auth" });
    await expect(refreshAccessToken(fetch, config, client, { accessToken: "a", expiresAt: 0 }, 0)).rejects.toMatchObject({ kind: "auth" });
  });

  it("asks to reconnect only when the provider refuses the token itself, whatever it calls it", async () => {
    const refusal = async (status: number, body: Record<string, string>) => {
      const fetch = vi.fn(async () => json(body, status));
      return refreshAccessToken(fetch, config, client, { accessToken: "a", refreshToken: "r", expiresAt: 0 }, 0).catch((e: unknown) => e);
    };
    // The person must reconnect: the grant is gone, or the provider cannot read the token.
    await expect(refusal(400, { error: "invalid_grant", error_description: "refresh token expired" })).resolves.toMatchObject({ kind: "auth", status: 400, providerError: "invalid_grant" });
    // Zitadel's answers (v4): a token it cannot read, one used, revoked or expired, a person deactivated.
    for (const description of ["Errors.User.RefreshToken.Invalid", "Errors.OIDCSession.RefreshTokenInvalid", "Errors.User.NotActive"]) {
      await expect(refusal(400, { error: "invalid_request", error_description: description })).resolves.toMatchObject({ kind: "auth", providerError: "invalid_request" });
    }
    await expect(refusal(400, { error: "interaction_required" })).resolves.toMatchObject({ kind: "auth" });
    // An invalid_request the provider does not name as one of those may be a request of ours built wrong: it keeps blocking.
    await expect(refusal(400, { error: "invalid_request", error_description: "refresh_token invalid or missing" })).resolves.toMatchObject({ kind: "invalid" });
    await expect(refusal(400, { error: "invalid_request", error_description: "Errors.Invalid.Argument" })).resolves.toMatchObject({ kind: "invalid" });
    // Ours to fix: never every person told to reconnect.
    await expect(refusal(401, { error: "invalid_client" })).resolves.toMatchObject({ kind: "invalid", status: 401, providerError: "invalid_client" });
    for (const description of ["invalid secret", "no active client not found", "empty client secret", "client_id does not correspond to the client_id in the refresh token"]) {
      await expect(refusal(400, { error: "invalid_client", error_description: description })).resolves.toMatchObject({ kind: "invalid" });
    }
    await expect(refusal(400, { error: "unauthorized_client", error_description: 'grant_type "refresh_token" not allowed' })).resolves.toMatchObject({ kind: "invalid" });
    await expect(refusal(400, { error: "unsupported_grant_type", error_description: "refreshtoken not supported" })).resolves.toMatchObject({ kind: "invalid" });
    await expect(refusal(400, { error: "invalid_scope" })).resolves.toMatchObject({ kind: "invalid" });
    for (const description of ["refresh_token missing", "grant_type missing", "client_id or client_assertion must be provided"]) {
      await expect(refusal(400, { error: "invalid_request", error_description: description })).resolves.toMatchObject({ kind: "invalid" });
    }
    await expect(refusal(401, {})).resolves.toMatchObject({ kind: "invalid", status: 401 });
    // Retried later.
    await expect(refusal(503, {})).resolves.toMatchObject({ kind: "transient" });
    await expect(refusal(400, { error: "temporarily_unavailable" })).resolves.toMatchObject({ kind: "transient" });
    await expect(refusal(429, {})).resolves.toMatchObject({ kind: "rate_limited" });
    // A code that is not one is not kept (it ends up in logs).
    await expect(refusal(400, { error: "<b>x</b> rt=abc" })).resolves.toMatchObject({ kind: "invalid", providerError: undefined });
  });

  it("knows when a token needs refreshing", () => {
    expect(needsRefresh({ accessToken: "a", expiresAt: 100_000 }, 30_000)).toBe(false);
    expect(needsRefresh({ accessToken: "a", expiresAt: 100_000 }, 50_000)).toBe(true);
  });
});
