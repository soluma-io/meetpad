/**
 * SAML 2.0 single sign-on through `@better-auth/sso` (AUTH-007, ADR-0020). Pure helpers shared by
 * the Better Auth setup (lib/auth/auth.ts), the admin service (features/sso) and the sign-in page;
 * no I/O.
 */

/** Where the identity provider posts its response; the only place a SAML sign-in creates a user or session. */
export const SAML_ACS_PATH = "/sso/saml2/sp/acs/:providerId";
/** Starts a SAML sign-in for a work email (the plugin's endpoint). */
export const SSO_SIGN_IN_PATH = "/sign-in/sso";
/** The plugin's Service Provider metadata, public so an identity provider can read it. */
export const SAML_METADATA_PATH = "/sso/saml2/sp/metadata";

/**
 * Where a sign-in started at the identity provider lands: the provider's `idpInitiatedCallbackUrl`,
 * set only on providers whose admin allowed it. The sign-in hook refuses unsolicited responses for
 * the others (the plugin's own switch, `allowIdpInitiated`, is instance-wide).
 */
export const IDP_INITIATED_LANDING = "/home";

/** Whether a provider's SAML configuration accepts responses nobody asked for. */
export const allowsIdpInitiated = (config: { idpInitiatedCallbackUrl?: string | null } | null | undefined): boolean => Boolean(config?.idpInitiatedCallbackUrl);

/** The plugin's endpoints MeetPad uses; every other `/sso/...` one is refused (see `isSsoEndpointRefused`). */
const ALLOWED_SSO_PATHS = new Set([SAML_ACS_PATH, SAML_METADATA_PATH]);

type EndpointContext = { path?: string; params?: unknown } | null | undefined;

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/**
 * True inside the assertion consumer service. The audit log records sign-ins made here with the
 * method `sso`; the session's provider is `samlAcsProviderId(ctx)`.
 */
export function isSamlSignIn(ctx: EndpointContext): boolean {
  return ctx?.path === SAML_ACS_PATH;
}

/** The provider whose response is being consumed, inside the assertion consumer service. */
export function samlAcsProviderId(ctx: EndpointContext): string | null {
  if (!isSamlSignIn(ctx)) return null;
  const id = field(ctx?.params, "providerId");
  return typeof id === "string" && id ? id : null;
}

/**
 * The plugin also lets any signed-in person register, list, change and delete providers, runs
 * OIDC providers per domain and SAML single logout. Providers are managed only through the admin
 * service, and only SAML sign-in is offered, so those endpoints answer 404.
 */
export function isSsoEndpointRefused(path: string | undefined): boolean {
  return !!path && path.startsWith("/sso/") && !ALLOWED_SSO_PATHS.has(path);
}

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/** A lower-case email domain (`example.com`), or null when the input is not a plain host name with a dot. */
export function normalizeDomain(input: string): string | null {
  const value = input.trim().toLowerCase().replace(/^@/, "");
  if (!value || value.length > 253) return null;
  const labels = value.split(".");
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) return null;
  const tld = labels[labels.length - 1];
  return tld.length >= 2 && !/^\d+$/.test(tld) ? value : null;
}

/** Domains typed by an admin: separated by commas, spaces or lines; duplicates dropped. */
export function parseDomainList(input: string): { ok: true; domains: string[] } | { ok: false; invalid: string } {
  const domains: string[] = [];
  for (const entry of input.split(/[\s,]+/).filter(Boolean)) {
    const domain = normalizeDomain(entry);
    if (!domain) return { ok: false, invalid: entry };
    if (!domains.includes(domain)) domains.push(domain);
  }
  return { ok: true, domains };
}

/**
 * Whether a provider's domain signs in addresses at `domain`: the domain itself and its
 * subdomains, as the plugin routes a sign-in.
 */
export function domainCovers(providerDomain: string, domain: string): boolean {
  return domain === providerDomain || domain.endsWith(`.${providerDomain}`);
}

/** Two claims that would both match some address: the same domain, or one inside the other. */
export function domainsOverlap(a: string, b: string): boolean {
  return domainCovers(a, b) || domainCovers(b, a);
}

/** The lower-case domain of an address, or null. */
export function emailDomain(email: string): string | null {
  const parts = email.trim().toLowerCase().split("@");
  return parts.length === 2 && parts[0] && parts[1] ? parts[1] : null;
}

/**
 * What the identity provider's admin enters for MeetPad: the entity ID (the metadata URL, unique
 * per provider), the assertion consumer service URL, and the metadata URL.
 */
export function serviceProviderValues(appUrl: string, providerId: string): { entityId: string; acsUrl: string; metadataUrl: string } {
  const base = `${appUrl.replace(/\/+$/, "")}/api/auth`;
  const metadataUrl = `${base}${SAML_METADATA_PATH}?providerId=${encodeURIComponent(providerId)}`;
  return { entityId: metadataUrl, acsUrl: `${base}/sso/saml2/sp/acs/${encodeURIComponent(providerId)}`, metadataUrl };
}
