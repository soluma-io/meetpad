/**
 * Offers (ADR-0023, 0.34): one server can sell organizations under more than one name. Each offer
 * has its own base domain, and may have its own sender for mail through the shared SMTP server:
 * hosted MeetPad customers on `{slug}.meetpad.app`, Soluma Cloud businesses on
 * `{slug}.meet.soluma.io`, on the same server. An organization's `offer` (set by the platform API
 * or the CLI) picks them. Hosts are rows of their own (`organization_domain`): an offer names the
 * host a new organization gets, and never moves the hosts an organization has.
 *
 * Configured by PLATFORM_BASE_DOMAINS (`hosted=meetpad.app,soluma=meet.soluma.io`),
 * PLATFORM_DEFAULT_OFFER and PLATFORM_SENDERS; PLATFORM_BASE_DOMAIN alone is one base domain with
 * no offers, as before 0.34.
 */

/** An offer's name: lower-case letters, digits and dashes, starting with a letter, at most 32. */
export const OFFER_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

/** A domain name such as meet.example.com (at least two labels). */
export const DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

const ADDRESS = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

export type PlatformOffers = {
  /** Each offer's base domain, in the order configured. Empty without PLATFORM_BASE_DOMAINS. */
  domains: Record<string, string>;
  /** The offer of an organization created without one; null without PLATFORM_BASE_DOMAINS. */
  defaultOffer: string | null;
  /** The base domain of an organization with no offer (or one no longer configured). */
  defaultBaseDomain: string | null;
  /** Each offer's From header for its organizations' mail through the shared SMTP server. */
  senders: Record<string, string>;
};

export const NO_OFFERS: PlatformOffers = { domains: {}, defaultOffer: null, defaultBaseDomain: null, senders: {} };

/**
 * `a=1,b=2` as pairs, in order; a string says what is wrong. An entry starts at a comma followed
 * by `name=`, so a sender's display name may hold a comma.
 */
export function parsePairs(value: string): [string, string][] | string {
  const entries = value
    .split(/,(?=\s*[a-z][a-z0-9-]*\s*=)/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (entries.length === 0) return "is empty";
  const pairs: [string, string][] = [];
  for (const entry of entries) {
    const at = entry.indexOf("=");
    if (at <= 0) return `"${entry}" is not offer=value`;
    const name = entry.slice(0, at).trim();
    if (!OFFER_PATTERN.test(name)) return `offer "${name}" must be lower-case letters, digits and dashes, starting with a letter`;
    if (pairs.some(([seen]) => seen === name)) return `offer "${name}" is listed twice`;
    pairs.push([name, entry.slice(at + 1).trim()]);
  }
  return pairs;
}

/** `hosted=meetpad.app,soluma=meet.soluma.io` as offer to base domain; a string says what is wrong. */
export function parseBaseDomains(value: string): Record<string, string> | string {
  const pairs = parsePairs(value);
  if (typeof pairs === "string") return pairs;
  const domains: Record<string, string> = {};
  for (const [offer, raw] of pairs) {
    const domain = raw.toLowerCase();
    if (!DOMAIN_PATTERN.test(domain)) return `${offer}: "${raw}" must be a domain name, e.g. meet.example.com`;
    if (Object.values(domains).includes(domain)) return `${domain} is the base domain of two offers`;
    // A slug of one offer would be another's base domain (eu.meetpad.app under meetpad.app).
    const nested = Object.values(domains).find((other) => domain.endsWith(`.${other}`) || other.endsWith(`.${domain}`));
    if (nested) return `${domain} and ${nested} are inside one another: give each offer a domain of its own`;
    domains[offer] = domain;
  }
  return domains;
}

/**
 * A sender as configured: `Name <address>`, a bare address, or a bare name (which takes
 * `smtpFrom`'s address). The From header the offer's organizations start from, or what is wrong.
 */
export function senderFrom(value: string, smtpFrom: string): string | { error: string } {
  const named = /^(.*?)<([^<>]+)>$/.exec(value.trim());
  const name = (named ? named[1] : value.includes("@") ? "" : value).trim().replace(/^"(.*)"$/, "$1").trim();
  const address = named ? named[2].trim() : value.includes("@") ? value.trim() : (/<([^<>]+)>\s*$/.exec(smtpFrom)?.[1] ?? smtpFrom).trim();
  if (!ADDRESS.test(address)) return { error: `"${address}" is not an email address` };
  if (/["\\<>\u0000-\u001f\u007f]/.test(name)) return { error: `"${name}" may not hold quotes, angle brackets or control characters` };
  if (name.length > 64) return { error: `"${name}" is longer than 64 characters` };
  return name ? `"${name}" <${address}>` : address;
}

/** The offer an organization's settings follow: its own when configured, else the default. */
export function effectiveOffer(offers: PlatformOffers, stored: string | null | undefined): string | null {
  return stored && Object.hasOwn(offers.domains, stored) ? stored : offers.defaultOffer;
}

/** The base domain of an organization with `stored` as its offer; null when the server has none. */
export function baseDomainFor(offers: PlatformOffers, stored: string | null | undefined): string | null {
  const offer = effectiveOffer(offers, stored);
  return (offer && Object.hasOwn(offers.domains, offer) ? offers.domains[offer] : null) ?? offers.defaultBaseDomain;
}

/** Every base domain of the server: hosts at or under them are the server's, never custom domains. */
export function baseDomainsOf(offers: PlatformOffers): string[] {
  return [...new Set([...Object.values(offers.domains), ...(offers.defaultBaseDomain ? [offers.defaultBaseDomain] : [])])];
}

/** The From an organization with `stored` as its offer sends with through the shared SMTP server. */
export function senderFor(offers: PlatformOffers, stored: string | null | undefined, smtpFrom: string): string {
  const offer = effectiveOffer(offers, stored);
  return (offer && Object.hasOwn(offers.senders, offer) ? offers.senders[offer] : null) ?? smtpFrom;
}

/**
 * The offer to store for a request: the one asked for (it must be configured), or the default
 * when none is asked for. A string is the reason it is refused.
 */
export function chooseOffer(offers: PlatformOffers, requested: string | null | undefined): { offer: string | null } | { error: string } {
  if (requested === undefined || requested === null) return { offer: offers.defaultOffer };
  const names = Object.keys(offers.domains);
  if (names.length === 0) return { error: "offer: this server has no offers (set PLATFORM_BASE_DOMAINS)" };
  const offer = requested.trim().toLowerCase();
  if (!names.includes(offer)) return { error: `offer: one of ${names.join(", ")}` };
  return { offer };
}
