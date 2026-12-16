import { requireOrganization } from "@/db/tenant";
import { getEnv } from "@/lib/env";
import { domainDirectory, normalizeHost, originForHost } from "./domains";
import { isMultiTenant } from "./mode";

/**
 * The origins an organization answers on (ADR-0023): its primary host first, with APP_URL's
 * scheme and port, and the origin people sign in on (`signIn`: its subdomain, even when a custom
 * domain is primary, Stage 7). On a server with one organization, APP_URL itself. An organization
 * with no host serves on APP_URL as well.
 */
export async function organizationOrigins(organizationId: string, appUrl: string = getEnv().APP_URL): Promise<{ primary: string; signIn: string; others: string[] }> {
  if (!isMultiTenant()) return { primary: appUrl, signIn: appUrl, others: [] };
  const { primary, signIn, hosts } = await domainDirectory().hostsFor(organizationId);
  const origins = hosts.map((host) => originForHost(host, appUrl));
  const main = primary ? originForHost(primary, appUrl) : (origins[0] ?? appUrl);
  return { primary: main, signIn: signIn ? originForHost(signIn, appUrl) : main, others: origins.filter((origin) => origin !== main) };
}

/**
 * Where the current organization's people sign in, and where its identity providers (OIDC, SAML)
 * send them back: its own subdomain, never a custom domain, so registrations at the providers
 * don't change when an administrator adds or picks a custom domain (Stage 7). APP_URL on a server
 * with one organization.
 */
export async function organizationSignInUrl(organizationId?: string, appUrl: string = getEnv().APP_URL): Promise<string> {
  if (!isMultiTenant()) return appUrl;
  return (await organizationOrigins(organizationId ?? (await requireOrganization()), appUrl)).signIn;
}

/**
 * The base of every link MeetPad builds for the current organization (`runAsTenant`'s, or the
 * request's): its primary origin, so an email a job sends, an ICS file or a webhook payload
 * points at the organization's own host. Use this instead of APP_URL for links; APP_URL is the
 * server's own address (and the one organization's, on a server with one). Jobs pass their own
 * `appUrl` (their deps' env) rather than reading the process environment.
 */
export async function organizationAppUrl(organizationId?: string, appUrl: string = getEnv().APP_URL): Promise<string> {
  if (!isMultiTenant()) return appUrl;
  return (await organizationOrigins(organizationId ?? (await requireOrganization()), appUrl)).primary;
}

/** The host `request` came in on, from its Host header as proxy.ts reads it; null when malformed. */
export function requestHost(request: Request): string | null {
  return normalizeHost(request.headers.get("host") ?? new URL(request.url).host);
}

/**
 * The origin `request` came in on, when that host serves `organizationId`; else the
 * organization's primary origin. APP_URL on a server with one organization.
 */
export async function requestOriginFor(request: Request, organizationId: string, appUrl: string = getEnv().APP_URL): Promise<string> {
  if (!isMultiTenant()) return appUrl;
  const host = requestHost(request);
  if (host && (await domainDirectory().organizationFor(host)) === organizationId) return originForHost(host, appUrl);
  return (await organizationOrigins(organizationId, appUrl)).primary;
}
