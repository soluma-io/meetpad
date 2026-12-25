export const SUPPORTED_LOCALES = ["en", "de"] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];
export const FALLBACK_LOCALE: Locale = "en";
/** Endonyms: each language is named in itself, never translated. */
export const LOCALE_LABELS: Record<Locale, string> = { en: "English", de: "Deutsch" };

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

export const LANG_PARAM = "lang";
export const LANG_HEADER = "x-meetpad-lang";

export const NAMESPACES = [
  "common",
  "ui",
  "shell",
  "auth",
  "eventTypes",
  "availability",
  "bookings",
  "teams",
  "routingForms",
  "automation",
  "booking",
  "manage",
  "decision",
  "settings",
  "admin",
  "embed",
  "email",
  "twoFactor",
  "adminTeams",
  "integrations",
  "apps",
  "teamMembers",
  "teamSchedules",
  "attributes",
  "blocklist",
  "impersonation",
  "sso",
  "audit",
  "payments",
  "domains",
  "signup",
  "welcome",
  "billing",
  "notice",
] as const;
export type Namespace = (typeof NAMESPACES)[number];

export const NAMESPACE_FILES: Record<Namespace, string> = {
  common: "common",
  ui: "ui",
  shell: "shell",
  auth: "auth",
  eventTypes: "event-types",
  availability: "availability",
  bookings: "bookings",
  teams: "teams",
  routingForms: "routing-forms",
  automation: "automation",
  booking: "booking",
  manage: "manage",
  decision: "decision",
  settings: "settings",
  admin: "admin",
  embed: "embed",
  email: "email",
  twoFactor: "two-factor",
  adminTeams: "admin-teams",
  integrations: "integrations",
  apps: "apps",
  teamMembers: "team-members",
  teamSchedules: "team-schedules",
  attributes: "attributes",
  blocklist: "blocklist",
  impersonation: "impersonation",
  sso: "sso",
  audit: "audit",
  payments: "payments",
  domains: "domains",
  signup: "signup",
  welcome: "welcome",
  billing: "billing",
  notice: "notice",
};

/** Around every page (app/layout.tsx): what app/error.tsx says. The groups' own providers replace it. */
export const ROOT_NAMESPACES: readonly Namespace[] = ["notice"];
export const AUTH_NAMESPACES: readonly Namespace[] = ["common", "ui", "auth", "twoFactor", "signup", "notice"];
export const SITE_NAMESPACES: readonly Namespace[] = ["common", "ui", "booking", "manage", "decision", "notice"];
export const DASHBOARD_NAMESPACES: readonly Namespace[] = NAMESPACES.filter((ns) => ns !== "auth" && ns !== "email" && ns !== "signup" && ns !== "welcome");
