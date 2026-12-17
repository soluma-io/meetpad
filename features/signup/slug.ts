/**
 * The name in a new organization's address, `{slug}.{base domain}` (ADR-0024). Used by the form
 * while typing and by the server, which decides.
 */

export const SLUG_MIN = 3;
export const SLUG_MAX = 40;

/** Names of the service itself, or ones a visitor would take for it. */
const RESERVED = new Set([
  "about", "account", "accounts", "admin", "administrator", "api", "app", "apps", "assets", "auth", "autoconfig", "autodiscover",
  "billing", "blog", "book", "booking", "calendar", "careers", "cdn", "contact", "dashboard", "default", "demo", "dev", "docs",
  "download", "email", "embed", "example", "files", "ftp", "help", "home", "imap", "info", "legal", "localhost", "login", "mail",
  "meet", "meeting", "mobile", "news", "noreply", "office", "organization", "partners", "pay", "payments", "pop", "postmaster",
  "pricing", "privacy", "register", "root", "sales", "security", "server", "settings", "shop", "signin", "signup", "smtp", "sso",
  "staging", "static", "status", "store", "support", "system", "team", "terms", "test", "trial", "webhook", "webmaster", "www",
]);

export type SlugProblem = "short" | "invalid" | "reserved";

export function slugProblem(slug: string): SlugProblem | null {
  if (slug.length < SLUG_MIN) return "short";
  // A host name's label; "ab--" at the start is how encoded foreign names begin (xn--).
  if (slug.length > SLUG_MAX || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])$/.test(slug) || /^..--/.test(slug)) return "invalid";
  return RESERVED.has(slug) || slug.startsWith("meetpad") ? "reserved" : null;
}

const GERMAN: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" };

/** An address made from the organization's name; "" when nothing of it can be used. */
export function suggestSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[äöüß]/g, (letter) => GERMAN[letter])
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, SLUG_MAX)
    .replace(/-+$/, "");
}
