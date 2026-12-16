import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getOwnerDb } from "@/db/client";
import { beginSignup } from "@/features/signup/server/begin";
import { expired, oauthCookie } from "@/features/signup/server/cookies";
import { finishProvider, isProvider, openFlow, organizationOfState } from "@/features/signup/server/oauth";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { errorSummary, logger } from "@/lib/logger";
import { overServerLimit } from "@/lib/security/public-limits";
import { frontDoorOf } from "@/lib/tenant/front-door";
import { organizationSignInUrl } from "@/lib/tenant/origin";

export const dynamic = "force-dynamic";

/**
 * Where Google and Microsoft send everyone back (ADR-0024): the sign-up host's
 * /api/auth/callback/{provider}. A sign-up this browser started is finished here. Anything else is
 * an organization's sign-in: the browser goes on, query and all, to the sign-in host of the
 * organization that stored the state, and only there is it checked and spent.
 */
export async function GET(request: Request, ctx: RouteContext<"/api/signup/callback/[provider]">) {
  const config = frontDoorOf(request.headers);
  const { provider } = await ctx.params;
  if (!config || !isProvider(provider)) return new Response(null, { status: 404 });
  const url = new URL(request.url);
  const go = (to: string) => NextResponse.redirect(to, { status: 303, headers: { "cache-control": "no-store" } });
  const state = url.searchParams.get("state");
  const env = getEnv();
  const db = getOwnerDb();
  const jar = await cookies();
  const cipher = cipherFromEnv(env);

  const flow = openFlow(jar.get(oauthCookie(config))?.value, provider, state, { cipher });
  if (!flow) {
    const organizationId = await organizationOfState(db, state);
    return go(organizationId ? `${await organizationSignInUrl(organizationId)}/api/auth/callback/${provider}${url.search}` : `${config.url}/login?error=provider`);
  }

  // Once: the same answer again finds no flow.
  jar.set(oauthCookie(config), "", expired(config));
  const back = (error: string) => go(`${config.url}/signup?error=${error}&billing=${flow.interval}`);
  const code = url.searchParams.get("code");
  if (url.searchParams.get("error") || !code) return back("denied");
  let person;
  try {
    person = await finishProvider(flow, code, { env, selfServe: config, cipher });
  } catch (error) {
    logger.warn("signup.provider_failed", { provider, ...errorSummary(error) });
    return back("provider");
  }
  if (!person) return back("address");
  if (!person.emailVerified && (await overServerLimit("signupEmail", person.email))) return back("limit");
  const { proven } = await beginSignup(db, config, {
    email: person.email,
    name: person.name,
    plan: "organization",
    interval: flow.interval,
    locale: flow.locale,
    timeZone: flow.timeZone,
    provider: { id: provider, accountId: person.accountId, emailVerified: person.emailVerified },
  });
  return go(`${config.url}${proven ? "/signup/organization" : "/signup"}`);
}
