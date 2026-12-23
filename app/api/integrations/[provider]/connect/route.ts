import { NextResponse } from "next/server";
import { requireOrganization } from "@/db/tenant";
import { TWO_FACTOR_SETUP_PATH } from "@/features/account/two-factor-policy";
import { refusalHref } from "@/lib/auth/impersonation-policy";
import { CALENDARS_PATH } from "@/features/calendars/components/display";
import { calendarsReturn } from "@/features/calendars/return";
import { getSession, impersonationRefusal, twoFactorSetupPending } from "@/lib/auth/session";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { randomToken } from "@/lib/ids";
import { buildAuthorizeUrl, createPkce } from "@/lib/integrations/oauth";
import { OAUTH_COOKIE, OAUTH_STATE_TTL_MS, sealOAuthState, sealReturnState } from "@/lib/integrations/oauth-state";
import { getProvider, isProviderConfigured, isProviderId, resolveOAuthUrls } from "@/lib/integrations/registry";
import { requestOriginFor } from "@/lib/tenant/origin";

export const dynamic = "force-dynamic";

/**
 * Starts the OAuth flow for a calendar/video provider (INT-002/003/009), on the organization's
 * host. The provider returns to the one redirect URI registered for APP_URL; the `state` names the
 * organization and the origin to come back to (lib/integrations/oauth-state.ts), and the callback
 * sends the browser on to that origin, where the session and the state cookie are.
 */
export async function GET(request: Request, ctx: RouteContext<"/api/integrations/[provider]/connect">) {
  const env = getEnv();
  const organizationId = await requireOrganization();
  const origin = await requestOriginFor(request, organizationId, env.APP_URL);
  const from = new URL(request.url).searchParams.get("from") === "welcome" ? ("welcome" as const) : undefined;
  const back = (error: string) => NextResponse.redirect(`${origin}${calendarsReturn(from, `error=${error}`)}`);
  const session = await getSession();
  if (!session) return NextResponse.redirect(`${origin}/login?next=${encodeURIComponent(CALENDARS_PATH)}`);
  // The instance requires two-factor and they have none: setup first, as on every page.
  if (await twoFactorSetupPending(session.user)) return NextResponse.redirect(`${origin}${TWO_FACTOR_SETUP_PATH}`);
  // An administrator viewing as the member (ADM-016) connects nothing.
  const refusal = await impersonationRefusal(session, "/api/integrations/connect");
  if (refusal) return NextResponse.redirect(`${origin}${refusalHref(CALENDARS_PATH, refusal)}`);
  const { provider: id } = await ctx.params;
  if (!isProviderId(id)) return back("unknown_provider");
  const provider = getProvider(id);
  const oauth = resolveOAuthUrls(provider, env);
  const client = provider.client?.(env);
  if (!oauth || !client || !isProviderConfigured(provider, env)) return back("not_configured");

  const { verifier, challenge } = createPkce();
  const cipher = cipherFromEnv(env).forOrganization(organizationId);
  const expiresAt = Date.now() + OAUTH_STATE_TTL_MS;
  const state = sealReturnState(cipher, organizationId, { nonce: randomToken(24), origin, provider: id, exp: expiresAt, from });
  const url = buildAuthorizeUrl(oauth, {
    clientId: client.clientId,
    redirectUri: `${env.APP_URL}/api/integrations/${id}/callback`,
    state,
    codeChallenge: challenge,
  });
  const response = NextResponse.redirect(url);
  // The cookie holds the whole state: the callback accepts only the state this browser was given.
  response.cookies.set(
    OAUTH_COOKIE,
    sealOAuthState(cipher, { state, verifier, provider: id, userId: session.user.id, expiresAt }),
    { httpOnly: true, secure: env.APP_URL.startsWith("https://"), sameSite: "lax", path: "/api/integrations", maxAge: OAUTH_STATE_TTL_MS / 1000 },
  );
  return response;
}
