import { NextResponse } from "next/server";
import { oauthCookie, oauthCookieOptions } from "@/features/signup/server/cookies";
import { isProvider, startProvider } from "@/features/signup/server/oauth";
import { chosenTerms, knownTimeZone } from "@/features/signup/terms";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { requestLocale } from "@/lib/i18n/request";
import { clientIp, overServerLimit } from "@/lib/security/public-limits";
import { frontDoorOf } from "@/lib/tenant/front-door";

export const dynamic = "force-dynamic";

/** GET /api/signup/{google,microsoft} on the sign-up host (ADR-0024): on to the provider. */
export async function GET(request: Request, ctx: RouteContext<"/api/signup/[provider]">) {
  const config = frontDoorOf(request.headers);
  const { provider } = await ctx.params;
  if (!config || !isProvider(provider)) return new Response(null, { status: 404 });
  const back = (error: string) => NextResponse.redirect(`${config.url}/signup?error=${error}`, 303);
  if (await overServerLimit("signupClient", clientIp(request.headers))) return back("limit");
  const env = getEnv();
  const params = new URL(request.url).searchParams;
  const { interval } = chosenTerms({ billing: params.get("billing") });
  const started = await startProvider(
    provider,
    { interval, locale: await requestLocale(), timeZone: knownTimeZone(params.get("tz")) },
    { env, selfServe: config, cipher: cipherFromEnv(env) },
  );
  if (!started) return back("provider");
  const response = NextResponse.redirect(started.url, 303);
  response.headers.set("cache-control", "no-store");
  response.cookies.set(oauthCookie(config), started.cookie, oauthCookieOptions(config));
  return response;
}
