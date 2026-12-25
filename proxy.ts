import { getSessionCookie } from "better-auth/cookies";
import { type NextRequest, NextResponse } from "next/server";
import { REQUEST_PATH_HEADER } from "@/features/account/two-factor-policy";
import { REQUEST_METHOD_HEADER } from "@/lib/auth/impersonation-policy";
import { isProtectedPath, isSignInHostPath } from "@/lib/auth/protected-paths";
import { LANG_HEADER, LANG_PARAM } from "@/lib/i18n/config";
import { matchLocale } from "@/lib/i18n/resolve";
import { buildCsp, createNonce, formTargetsFor, frameAncestorsFor, usesEmbedAllowList } from "@/lib/security/csp";
import { domainDirectory, normalizeHost, originForHost } from "@/lib/tenant/domains";
import { embedAllowedOrigins } from "@/lib/tenant/embed-origins";
import { FRONT_DOOR_HEADER, frontDoorFormTargets, frontDoorTarget, selfServe } from "@/lib/tenant/front-door";
import { isMultiTenant, ORGANIZATION_HEADER, UNAVAILABLE_HEADER, UNAVAILABLE_PATH } from "@/lib/tenant/mode";

/**
 * Next.js 16 Proxy (formerly middleware). Runs on the Node.js runtime.
 * 1. Per-request CSP nonce (NFR-006). frame-ancestors is 'none' except for public booking pages
 *    requested with ?embed=1, which get the organization's embed allow-list (EMB-005), else
 *    EMBED_ALLOWED_ORIGINS from process.env (validated at startup by lib/env.ts; invalid fails
 *    closed). Only those requests read the list (lib/tenant/embed-origins.ts, cached briefly).
 * 2. Server Action POSTs without Origin/Sec-Fetch-Site are refused (CSRF backstop).
 * 3. Optimistic auth redirect for dashboard routes: only checks that a session cookie exists;
 *    every page and action still validates the session server-side (requireUser).
 * 0. Before all of that, the organization (ADR-0023): on a server with several organizations
 *    (MULTI_TENANT) the request's host names it, and an unknown host gets a 404. The organization
 *    travels to the app in ORGANIZATION_HEADER, which db/tenant.ts reads for every query; a copy
 *    sent by the client is always dropped. It runs for every path but static build files, so no
 *    request reaches a page, action or route handler without it. An organization that is not
 *    active (suspended or cancelled by the platform) gets 403 on its API and actions and a notice
 *    in place of every page. A verified custom domain (Stage 7) serves its organization's booking
 *    pages; its sign-in and app pages redirect to the organization's sign-in host.
 *    The front door (SELF_SERVE_URL, ADR-0024), where people sign an organization up, belongs to
 *    no organization: it has the few paths of lib/tenant/front-door.ts and nothing else.
 */

/**
 * Server-wide endpoints that answer on any host and belong to no organization: the platform's
 * probes and metrics, and inbound SMS (a STOP covers the server's sender number, `sms_opt_out`).
 * The Stripe webhook per organization answers on any host too: its path names the organization,
 * and the handler runs as that one (the old path without it is `default`'s and keeps its host).
 * So does the webhook of MeetPad's own billing (ADR-0024): its events name the organization.
 */
const SERVER_WIDE_PATHS = /^\/api\/(health(\/|$)|metrics$|sms\/inbound\/|payments\/stripe\/webhook\/[^/]+$|billing\/stripe\/webhook$)/;

/**
 * The calendar providers' OAuth callback answers on any host too: the providers know one redirect
 * URI, on APP_URL, whose host may be no organization's. The handler finds the organization in the
 * OAuth state and sends the browser on to that organization's host, where it runs as it.
 */
const ANY_HOST_PATHS = /^\/api\/integrations\/[^/]+\/callback$/;

/** The one organization of a server without MULTI_TENANT (db/schema/organization.ts). */
const DEFAULT_ORGANIZATION = "default";

/**
 * The platform API (ADR-0023, Stage 5) belongs to no organization and answers only on a host that
 * serves none (the server's own name inside the hosting network, say): on an organization's host it
 * does not exist.
 */
const PLATFORM_PATHS = /^\/api\/platform(\/|$)/;

type RequestOrganization = { organizationId: string | null; custom: boolean };

/** The organization for this request, null for an unknown host (or the platform API on a known one), "" when none applies. */
async function organizationFor(request: NextRequest): Promise<RequestOrganization> {
  const { pathname } = request.nextUrl;
  const none = { organizationId: "", custom: false };
  if (!isMultiTenant() || SERVER_WIDE_PATHS.test(pathname)) return none;
  const host = normalizeHost(request.headers.get("host"));
  if (PLATFORM_PATHS.test(pathname)) return host && (await domainDirectory().organizationFor(host)) ? { organizationId: null, custom: false } : none;
  const entry = host ? await domainDirectory().hostEntry(host) : null;
  if (entry === null) return ANY_HOST_PATHS.test(pathname) ? none : { organizationId: null, custom: false };
  return entry;
}

/** The same address on the organization's sign-in host (its subdomain), for a page asked for on a custom domain. */
async function onSignInHost(request: NextRequest, organizationId: string): Promise<URL | null> {
  const appUrl = process.env.APP_URL;
  if (!appUrl) return null;
  const { signIn } = await domainDirectory().hostsFor(organizationId);
  // No sign-in host apart from this one (an organization with only custom domains): stay.
  if (!signIn || signIn === normalizeHost(request.headers.get("host") ?? "")) return null;
  const { pathname, search } = request.nextUrl;
  return new URL(`${pathname}${search}`, originForHost(signIn, appUrl));
}

/** Self-serve's configuration when the request is for its host. */
function frontDoorFor(request: NextRequest) {
  const config = selfServe();
  return config && normalizeHost(request.headers.get("host")) === config.host ? config : null;
}

/**
 * A request this server makes to itself in another host's name. When a Server Action redirects,
 * Next.js fetches the next page from its own address (localhost) to send it along, and that request
 * loses its Host. Where localhost is an organization's host too (development, CI) its page would be
 * shown in the other one's place. Refused, so Next.js has the browser ask for the page itself.
 * The forwarded host only ever refuses a request; it never chooses an organization.
 */
function isOwnRequestForAnotherHost(request: NextRequest): boolean {
  const host = normalizeHost(request.headers.get("host"));
  if (host !== "localhost" && host !== "127.0.0.1") return false;
  const forwarded = normalizeHost(request.headers.get("x-forwarded-host")?.split(",")[0]);
  return forwarded !== null && forwarded !== host;
}

/**
 * Where the front door sends an address it does not have: one no page of the app answers, so Next.js's own
 * not-found route answers it, with 404, the root layout and app/not-found.tsx, whole in the first answer.
 * (A page's own notFound() cannot: Next.js then sends an empty document that its script fills in.)
 */
const FRONT_DOOR_NOWHERE = "/front_door/nowhere/at-all";

const nothingHere = () =>
  new NextResponse("There is nothing at this address.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

/** On to the app, from another path when the front door serves it there (the address and its query stay). */
function passOn(request: NextRequest, headers: Headers, target: string | null): NextResponse {
  const { pathname, search } = request.nextUrl;
  if (!target || target === pathname) return NextResponse.next({ request: { headers } });
  return NextResponse.rewrite(new URL(`${target}${search}`, request.url), { request: { headers } });
}

function isPrefetch(request: NextRequest): boolean {
  return request.headers.has("next-router-prefetch") || request.headers.get("purpose") === "prefetch";
}

export async function proxy(request: NextRequest) {
  const { pathname, search, searchParams } = request.nextUrl;

  if (isMultiTenant() && !SERVER_WIDE_PATHS.test(pathname) && !PLATFORM_PATHS.test(pathname) && isOwnRequestForAnotherHost(request)) return nothingHere();
  // Asked first: no organization's host can take the front door's place.
  const front = SERVER_WIDE_PATHS.test(pathname) ? null : frontDoorFor(request);
  if (front && (pathname === "/" || pathname === "/signup")) return NextResponse.redirect(`${front.url}${search}`, 307);
  // An address the front door does not have gets the app's own "not found" page (404), as on any host.
  const target = front && (frontDoorTarget(pathname) ?? FRONT_DOOR_NOWHERE);
  const { organizationId, custom } = front ? { organizationId: "", custom: false } : await organizationFor(request);
  if (organizationId === null) return nothingHere();
  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete(ORGANIZATION_HEADER);
  requestHeaders.delete(UNAVAILABLE_HEADER);
  requestHeaders.delete(FRONT_DOOR_HEADER);
  if (front) requestHeaders.set(FRONT_DOOR_HEADER, "1");
  if (organizationId) requestHeaders.set(ORGANIZATION_HEADER, organizationId);
  // A suspended or cancelled organization (ADR-0023, Stage 5) serves nobody: its API answers 403,
  // its pages show that it is not available, and nobody signs in. Its data is kept. Only asked on a
  // server with several organizations (`organizationId` is "" otherwise), cached briefly.
  const unavailable = organizationId !== "" && !(await domainDirectory().isServing(organizationId));
  const served = target ?? pathname;
  const isApi = served.startsWith("/api/") || served === "/api";
  if (unavailable && (isApi || (request.method === "POST" && request.headers.has("next-action")))) {
    return NextResponse.json(
      { error: "This organization is not available.", code: "ORGANIZATION_SUSPENDED" },
      { status: 403, headers: { "cache-control": "no-store" } },
    );
  }
  // A custom domain serves booking pages; sign-in and the app are on the organization's sign-in host.
  if (custom && organizationId && !unavailable && !isApi && isSignInHostPath(pathname)) {
    const target = await onSignInHost(request, organizationId);
    if (target) return NextResponse.redirect(target, 307);
  }
  // API routes and prefetches only need the organization (they never got the page headers below).
  if (!unavailable && (isApi || isPrefetch(request))) return passOn(request, requestHeaders, target);

  if (!front && !unavailable && isProtectedPath(pathname) && !getSessionCookie(request)) {
    const login = new URL("/login", request.url);
    login.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(login);
  }

  // CSRF backstop: Next.js rejects a Server Action whose Origin doesn't match the host, but lets
  // one without any Origin through. Browsers always send Origin (or Sec-Fetch-Site) on POST, so
  // a state-changing action request carrying neither is refused.
  if (request.method === "POST" && request.headers.has("next-action") && !request.headers.has("origin") && request.headers.get("sec-fetch-site") !== "same-origin") {
    return new NextResponse("Forbidden", { status: 403 });
  }

  const nonce = createNonce();
  // On a server with one organization, that is `default`.
  const allowedOrigins = usesEmbedAllowList(pathname, searchParams) ? await embedAllowedOrigins(organizationId || DEFAULT_ORGANIZATION) : undefined;
  const csp = buildCsp(nonce, {
    dev: process.env.NODE_ENV === "development",
    frameAncestors: frameAncestorsFor(pathname, searchParams, allowedOrigins),
    formTargets: front ? frontDoorFormTargets(front) : formTargetsFor(pathname),
  });
  requestHeaders.set("x-nonce", nonce);
  // ?lang forces the language (I18N-003). A client-sent copy of the header is never trusted.
  requestHeaders.delete(LANG_HEADER);
  const lang = matchLocale(searchParams.get(LANG_PARAM));
  if (lang) requestHeaders.set(LANG_HEADER, lang);
  // NFR-010: a correlation id per request (a valid one from the reverse proxy is kept).
  const incoming = request.headers.get("x-request-id");
  const requestId = incoming && /^[A-Za-z0-9._-]{8,128}$/.test(incoming) ? incoming : crypto.randomUUID();
  requestHeaders.set("x-request-id", requestId);
  // Lets the root layout drop page chrome (the source footer) inside the compact embed view.
  requestHeaders.set("x-meetpad-embed", searchParams.get("embed") === "1" ? "1" : "0");
  requestHeaders.set("Content-Security-Policy", csp);
  // The page being opened, so the two-factor requirement can send the member back to it after setup.
  requestHeaders.set(REQUEST_PATH_HEADER, `${pathname}${search}`);
  // Whether a form body is a posted Server Action or an action's redirect being rendered (ADM-016).
  requestHeaders.set(REQUEST_METHOD_HEADER, request.method);

  // Any page of an unavailable organization shows the notice in its place (the address stays), with 403 as
  // its API answers: the platform refuses the organization, the server itself is fine. The status is set
  // here, where the decision is made, so the page renders the notice whole in the first answer.
  if (unavailable) requestHeaders.set(UNAVAILABLE_HEADER, "1");
  const response = unavailable
    ? NextResponse.rewrite(new URL(UNAVAILABLE_PATH, request.url), { status: 403, request: { headers: requestHeaders } })
    : passOn(request, requestHeaders, target);
  if (unavailable) response.headers.set("X-Robots-Tag", "noindex");
  response.headers.set("Content-Security-Policy", csp);
  response.headers.set("X-Request-Id", requestId);
  // HSTS only for an https deployment (APP_URL is runtime config; next.config headers are not).
  if (process.env.APP_URL?.startsWith("https://")) response.headers.set("Strict-Transport-Security", "max-age=63072000");
  return response;
}

export const config = {
  // Everything but the build's static files (also under assetPrefix, next.config.ts): each request
  // needs its organization (above).
  matcher: ["/((?!_next/static|_next/image|start/_next/static).*)"],
};
