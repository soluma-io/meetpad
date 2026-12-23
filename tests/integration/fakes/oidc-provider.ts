import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** Claims the fake provider asserts for the person who "logs in". */
/** Any other claim (an organization claim, say) goes in both the ID token and userinfo. */
export type IdpPerson = { sub: string; email?: string; email_verified?: boolean | string; name?: string; preferred_username?: string; [claim: string]: unknown };

type Grant = { person: IdpPerson; nonce: string | null; challenge: string; redirectUri: string; emailInIdToken: boolean; scope: string };

/**
 * What one authorization code grants, as long as it lives: the current access and refresh token.
 * Like Stalwart, every refresh issues a new pair, and presenting a superseded refresh token
 * deletes the whole grant (`invalid_grant`).
 */
type TokenGrant = { person: IdpPerson; scope: string; accessToken: string; refreshToken: string | null; superseded: Set<string> };

const b64url = (data: Buffer | string) => Buffer.from(data).toString("base64url");

/**
 * A minimal OpenID Connect provider on 127.0.0.1 for integration tests (AUTH-007): discovery,
 * authorization codes (granted by `login()`, standing in for the browser and the login form),
 * a token endpoint that checks the client secret and PKCE (S256), ES256-signed ID tokens, JWKS
 * and userinfo. With `offline_access` requested it also issues refresh tokens, rotated on every
 * refresh (INT-017); `isActive` tells a resource server (the CalDAV fake) whether a token is good.
 */
export async function startFakeOidcProvider(client: { clientId: string; clientSecret: string }) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const kid = "test-key";
  const grants = new Map<string, Grant>();
  const tokenGrants = new Set<TokenGrant>();
  const stats = { token: 0, userinfo: 0, refresh: 0 };
  /**
   * Access token lifetime in seconds (expires_in), and the answer to a refresh token the provider
   * does not know (some answer invalid_request, not invalid_grant, e.g. for a token it cannot read).
   */
  const settings: { expiresIn: number; unknownRefresh: { status: number; body: Record<string, string> } } = {
    expiresIn: 3600,
    unknownRefresh: { status: 400, body: { error: "invalid_grant" } },
  };
  let issuer = "";

  const newToken = () => randomBytes(16).toString("hex");
  const grantOfAccess = (token: string) => [...tokenGrants].find((g) => g.accessToken === token);

  const signIdToken = (claims: Record<string, unknown>) => {
    const signingInput = `${b64url(JSON.stringify({ alg: "ES256", typ: "JWT", kid }))}.${b64url(JSON.stringify(claims))}`;
    return `${signingInput}.${b64url(sign("sha256", Buffer.from(signingInput), { key: privateKey, dsaEncoding: "ieee-p1363" }))}`;
  };

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };

  const readForm = async (req: IncomingMessage) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    return new URLSearchParams(raw);
  };

  const clientAuthenticated = (req: IncomingMessage, form: URLSearchParams) => {
    const basic = req.headers.authorization?.startsWith("Basic ") ? Buffer.from(req.headers.authorization.slice(6), "base64").toString() : null;
    const [id, secret] = basic ? basic.split(":").map(decodeURIComponent) : [form.get("client_id"), form.get("client_secret")];
    return id === client.clientId && secret === client.clientSecret;
  };

  const tokenResponse = (grant: TokenGrant, extra: Record<string, unknown> = {}) => ({
    access_token: grant.accessToken,
    token_type: "Bearer",
    expires_in: settings.expiresIn,
    scope: grant.scope,
    ...(grant.refreshToken && { refresh_token: grant.refreshToken }),
    ...extra,
  });

  const refresh = (res: ServerResponse, presented: string) => {
    stats.refresh++;
    const grant = [...tokenGrants].find((g) => g.refreshToken === presented || g.superseded.has(presented));
    if (!grant) return send(res, settings.unknownRefresh.status, settings.unknownRefresh.body);
    if (grant.refreshToken !== presented) {
      tokenGrants.delete(grant); // reuse of a superseded token: the whole grant goes
      return send(res, 400, { error: "invalid_grant" });
    }
    grant.superseded.add(presented);
    grant.accessToken = newToken();
    grant.refreshToken = newToken();
    send(res, 200, tokenResponse(grant));
  };

  const token = async (req: IncomingMessage, res: ServerResponse) => {
    stats.token++;
    const form = await readForm(req);
    if (!clientAuthenticated(req, form)) return send(res, 401, { error: "invalid_client" });
    if (form.get("grant_type") === "refresh_token") return refresh(res, form.get("refresh_token") ?? "");
    const grant = grants.get(form.get("code") ?? "");
    grants.delete(form.get("code") ?? "");
    const verifier = form.get("code_verifier") ?? "";
    if (form.get("grant_type") !== "authorization_code" || !grant || form.get("redirect_uri") !== grant.redirectUri) {
      return send(res, 400, { error: "invalid_grant" });
    }
    if (b64url(createHash("sha256").update(verifier).digest()) !== grant.challenge) return send(res, 400, { error: "invalid_grant", error_description: "PKCE" });
    const offline = grant.scope.split(" ").includes("offline_access");
    const issued: TokenGrant = { person: grant.person, scope: grant.scope, accessToken: newToken(), refreshToken: offline ? newToken() : null, superseded: new Set() };
    tokenGrants.add(issued);
    const now = Math.floor(Date.now() / 1000);
    const { sub, ...profile } = grant.person;
    const idToken = signIdToken({
      iss: issuer,
      aud: client.clientId,
      sub,
      iat: now,
      exp: now + 300,
      ...(grant.nonce && { nonce: grant.nonce }),
      ...(grant.emailInIdToken && profile),
    });
    send(res, 200, tokenResponse(issued, { id_token: idToken }));
  };

  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", issuer).pathname;
    if (req.method === "GET" && path === "/.well-known/openid-configuration") {
      return send(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        userinfo_endpoint: `${issuer}/userinfo`,
        jwks_uri: `${issuer}/jwks.json`,
        end_session_endpoint: `${issuer}/logout`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["ES256"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        scopes_supported: ["openid", "email", "profile", "offline_access", "calendars"],
        claims_supported: ["sub", "name", "preferred_username", "email", "email_verified"],
      });
    }
    if (req.method === "GET" && path === "/jwks.json") {
      return send(res, 200, { keys: [{ ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "ES256" }] });
    }
    if (req.method === "GET" && path === "/userinfo") {
      stats.userinfo++;
      const person = grantOfAccess(req.headers.authorization?.replace(/^Bearer /, "") ?? "")?.person;
      return person ? send(res, 200, person) : send(res, 401, { error: "invalid_token" });
    }
    if (req.method === "POST" && path === "/token") {
      token(req, res).catch(() => send(res, 500, { error: "server_error" }));
      return;
    }
    send(res, 404, { error: "not_found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  /**
   * The person signs in at the provider: checks the authorization request the app built and
   * returns the callback URL the provider redirects the browser to. With `emailInIdToken: false`
   * the ID token carries only `sub`, so the app must read the rest from userinfo.
   */
  function login(authorizationUrl: string, person: IdpPerson, options: { emailInIdToken?: boolean } = {}): string {
    const url = new URL(authorizationUrl);
    const q = url.searchParams;
    if (`${url.origin}${url.pathname}` !== `${issuer}/authorize`) throw new Error(`Unexpected authorization endpoint ${url.origin}${url.pathname}`);
    if (q.get("client_id") !== client.clientId || q.get("response_type") !== "code") throw new Error("Bad authorization request");
    if (q.get("code_challenge_method") !== "S256" || !q.get("code_challenge")) throw new Error("PKCE (S256) missing");
    const redirectUri = q.get("redirect_uri") ?? "";
    const code = randomBytes(16).toString("hex");
    grants.set(code, {
      person,
      nonce: q.get("nonce"),
      challenge: q.get("code_challenge") ?? "",
      redirectUri,
      emailInIdToken: options.emailInIdToken ?? true,
      scope: q.get("scope") ?? "",
    });
    const callback = new URL(redirectUri);
    callback.searchParams.set("code", code);
    callback.searchParams.set("state", q.get("state") ?? "");
    return callback.toString();
  }

  return {
    issuer,
    login,
    stats,
    settings,
    /** Whether an access token is current (a resource server's check), and the scope it carries. */
    isActive: (accessToken: string, scope?: string) => {
      const grant = grantOfAccess(accessToken);
      return Boolean(grant) && (!scope || grant!.scope.split(" ").includes(scope));
    },
    /** The person revokes every grant at the provider. */
    revokeAll: () => tokenGrants.clear(),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
