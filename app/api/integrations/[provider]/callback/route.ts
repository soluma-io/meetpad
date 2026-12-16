import { NextResponse } from "next/server";
import { DEFAULT_ORGANIZATION_ID } from "@/db/schema/organization";
import { isMultiTenant, runAsTenant } from "@/db/tenant";
import { calendarsReturn } from "@/features/calendars/return";
import { connectAccount } from "@/features/calendars/server/connections";
import { getIntegrationDeps } from "@/features/calendars/server/runtime";
import { TWO_FACTOR_SETUP_PATH } from "@/features/account/two-factor-policy";
import { IMPERSONATION_PARAM } from "@/lib/auth/impersonation-policy";
import { getSession, impersonationRefusal, twoFactorSetupPending } from "@/lib/auth/session";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { type Env, getEnv } from "@/lib/env";
import { IntegrationError } from "@/lib/integrations/errors";
import { exchangeCode } from "@/lib/integrations/oauth";
import { checkOAuthState, OAUTH_COOKIE, oauthCookieFrom, type OpenedReturn, openReturnState } from "@/lib/integrations/oauth-state";
import { getProvider, isProviderId, resolveOAuthUrls } from "@/lib/integrations/registry";
import { createProviderFetch } from "@/lib/integrations/safe-fetch";
import { domainDirectory, normalizeHost, originForHost } from "@/lib/tenant/domains";
import { requestHost } from "@/lib/tenant/origin";
import { errorSummary, logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

/** A malformed cookie is treated like a missing one (state check fails), never a 500. */
function safeDecode(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

/** The redirect back to `origin`'s calendars page (or the welcome steps), dropping the state cookie. */
function finish(origin: string, query: string, from?: OpenedReturn["from"]): NextResponse {
  const response = NextResponse.redirect(`${origin}${calendarsReturn(from, query)}`);
  response.cookies.set(OAUTH_COOKIE, "", { path: "/api/integrations", maxAge: 0 });
  return response;
}

/**
 * The host of a sealed `origin`, when it is in the form the connect route writes (APP_URL's scheme
 * and port, nothing else) and the host serves `organizationId`; else null.
 */
async function organizationHostOf(opened: OpenedReturn, appUrl: string): Promise<string | null> {
  let host: string | null;
  try {
    host = normalizeHost(new URL(opened.origin).host);
  } catch {
    return null;
  }
  if (!host || originForHost(host, appUrl) !== opened.origin) return null;
  return (await domainDirectory().organizationFor(host)) === opened.organizationId ? host : null;
}

/**
 * OAuth redirect target, the one URI registered with the providers: APP_URL's (ADR-0023). On a
 * server with several organizations it answers on any host (proxy.ts) and reads the organization
 * from the `state`, opened with that organization's key: on another host it sends the browser,
 * query and all, to the organization's host the flow started on, and only there, where the
 * session and the state cookie are, does it verify them, exchange the code and store the
 * credential, as that organization.
 */
export async function GET(request: Request, ctx: RouteContext<"/api/integrations/[provider]/callback">) {
  const env = getEnv();
  const { provider: id } = await ctx.params;
  const url = new URL(request.url);
  if (!isMultiTenant()) return complete(request, id, env, DEFAULT_ORGANIZATION_ID, env.APP_URL);

  const here = requestHost(request);
  const fail = () => finish(here ? originForHost(here, env.APP_URL) : env.APP_URL, "error=state");
  const opened = openReturnState(cipherFromEnv(env), url.searchParams.get("state"), Date.now());
  if (!opened || opened.provider !== id) return fail();
  const host = await organizationHostOf(opened, env.APP_URL);
  if (!host) return fail();
  // Another host (APP_URL's, usually): on to the one the flow started on, the query unchanged.
  if (host !== here) return NextResponse.redirect(`${opened.origin}/api/integrations/${opened.provider}/callback${url.search}`, 302);
  return runAsTenant(opened.organizationId, () => complete(request, id, env, opened.organizationId, opened.origin));
}

/** The callback on the organization's own host (APP_URL with one organization). */
async function complete(request: Request, id: string, env: Env, organizationId: string, origin: string): Promise<NextResponse> {
  const params = new URL(request.url).searchParams;
  const state = params.get("state");
  const cipher = cipherFromEnv(env).forOrganization(organizationId);
  const now = Date.now();
  const opened = openReturnState(cipher, state, now);
  const done = (query: string) => finish(origin, query, opened?.from);
  if (!isProviderId(id)) return done("error=unknown_provider");
  if (params.get("error")) return done("error=denied"); // the user declined consent

  const session = await getSession();
  // The instance requires two-factor and they have none: nothing is connected until they set it up.
  if (session && (await twoFactorSetupPending(session.user))) {
    const response = done("");
    response.headers.set("location", `${origin}${TWO_FACTOR_SETUP_PATH}`);
    return response;
  }
  const cookie = oauthCookieFrom(request.headers.get("cookie"));
  const check = checkOAuthState(cipher, cookie ? safeDecode(cookie) : undefined, { state, provider: id, userId: session?.user.id, now });
  const code = params.get("code");
  if (!check.ok || opened?.organizationId !== organizationId || !code || !session) return done("error=state");
  // An administrator viewing as the member (ADM-016) connects nothing.
  if (await impersonationRefusal(session, "/api/integrations/callback")) return done(`${IMPERSONATION_PARAM}=read-only`);

  const provider = getProvider(id);
  const oauth = resolveOAuthUrls(provider, env);
  const client = provider.client?.(env);
  if (!oauth || !client) return done("error=not_configured");
  try {
    const fetch = createProviderFetch();
    const credential = await exchangeCode(fetch, oauth, client, {
      code,
      codeVerifier: check.state.verifier,
      redirectUri: `${env.APP_URL}/api/integrations/${id}/callback`,
      now,
    });
    const label = await oauth.accountLabel(fetch, credential.accessToken);
    await connectAccount(getIntegrationDeps(), { userId: session.user.id, provider, label, payload: credential });
    return done(`connected=${id}`);
  } catch (error) {
    logger.warn("integration.connect_failed", { provider: id, ...errorSummary(error) });
    return done(`error=${error instanceof IntegrationError && error.kind === "auth" ? "denied" : "connect_failed"}`);
  }
}
