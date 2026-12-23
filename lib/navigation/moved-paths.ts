/**
 * Old addresses (nothing that was bookmarked breaks); next.config.ts serves them as temporary
 * redirects, query string carried over. The first match wins, and each names where the page is today,
 * so an old address takes one step.
 * A tab that moved inside a team's page is not here: the page answers it itself, after its access
 * check (`MOVED_TABS` in features/teams/components/team-tabs.tsx).
 *
 * After 0.41 Calendars became a view of Availability (it was a place of its own, /calendars; the
 * pages below that address belong to a person who has that username).
 *
 * 0.15 moved Administration into Settings' Organization group (Users, Access, Branding,
 * Integrations), split Settings' tabs into pages (Profile, Preferences, Security, Integrations) and
 * gave admins every team on /teams. Before that: Theme and Emails became Branding tabs and
 * Platform became Sign-ups (0.12); Home was /dashboard, Settings was /settings/profile and Calendars
 * sat under Settings (before 0.13); webhooks, API keys and their connect flow were personal
 * settings (before 0.11); the audit log, blocklist and single sign-on sat under Administration >
 * Security before they had a Settings home. Any other /admin address opens Settings, so an old link
 * never ends on "Not found"; a member who follows one lands on their own Settings, or on Home where
 * the Settings page is for admins.
 */

type QueryCondition = { type: "query"; key: string; value: string };
export type MovedPath = { source: string; destination: string; permanent: false; has?: QueryCondition[] };

const tab = (value: string): QueryCondition[] => [{ type: "query", key: "tab", value }];
const moved = (source: string, destination: string, has?: QueryCondition[]): MovedPath => ({ source, destination, permanent: false, ...(has && { has }) });

export const MOVED_PATHS: MovedPath[] = [
  moved("/dashboard", "/home"),
  moved("/settings/profile", "/settings"),
  moved("/calendars", "/availability/calendars"),
  moved("/settings/calendars", "/availability/calendars"),
  moved("/settings/apps", "/settings/integrations"),
  moved("/settings/webhooks", "/settings/integrations"),
  moved("/settings/connect/:path*", "/settings/integrations"),
  moved("/settings", "/settings/preferences", tab("(region|appearance)")),
  moved("/settings", "/settings/security", tab("security")),
  moved("/settings", "/settings/integrations", tab("(integrations|apps)")),
  moved("/admin/users", "/settings/access", tab("(signups|security)")),
  moved("/admin", "/settings/users"),
  moved("/admin/users", "/settings/users"),
  moved("/admin/users/:id", "/settings/users/:id"),
  moved("/admin/platform", "/settings/access"),
  moved("/admin/signups", "/settings/access"),
  moved("/admin/access", "/settings/access"),
  moved("/admin/settings", "/settings/general"),
  moved("/admin/general", "/settings/general"),
  moved("/admin/teams", "/teams"),
  moved("/admin/teams/:id", "/teams/:id"),
  moved("/admin/theme", "/settings/branding?tab=theme"),
  moved("/admin/emails", "/settings/branding?tab=emails"),
  moved("/admin/branding", "/settings/branding"),
  moved("/admin/integrations", "/settings/integrations"),
  moved("/admin/integrations/:path*", "/settings/integrations/:path*"),
  moved("/admin/payments", "/settings/payments"),
  moved("/admin/security", "/settings/access", tab("(blocklist|sso)")),
  moved("/admin/security", "/settings/audit-log"),
  moved("/admin/audit-log", "/settings/audit-log"),
  moved("/admin/:path+", "/settings"),
];
