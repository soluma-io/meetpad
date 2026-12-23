const PROTECTED_PREFIXES = ["/admin", "/settings", "/event-types", "/availability", "/bookings", "/teams", "/routing-forms"];

/**
 * App pages with nothing below them. Only the page itself is protected: before 0.13 `home` and
 * `calendars` were free usernames, and such a person's event pages (`/home/<slug>`) stay public.
 * `/calendars` is an old address now (lib/navigation/moved-paths.ts); it stays the app's own.
 */
const PROTECTED_PAGES = ["/home", "/calendars"];

/** Whether a dashboard route needs a session cookie (the proxy's optimistic check). */
export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PAGES.includes(pathname) || PROTECTED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** Signing in and up, password resets, two-factor and invitations: pages of the sign-in host. */
const SIGN_IN_PAGES = /^\/(login|signup|forgot-password|reset-password|two-factor|check-email|join)(\/|$)/;

/**
 * Pages that live on an organization's sign-in host, not on its custom domains (ADR-0023, Stage 7):
 * signing in and up, and every page behind sign-in. Session cookies are per host and identity
 * providers know the sign-in host only, so a custom domain serves booking pages and the proxy sends
 * people to the sign-in host for the rest.
 */
export function isSignInHostPath(pathname: string): boolean {
  return SIGN_IN_PAGES.test(pathname) || isProtectedPath(pathname);
}
