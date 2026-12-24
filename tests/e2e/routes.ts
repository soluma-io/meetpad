import type { Persona, World } from "./world";

/**
 * Every page of the app, for each role it differs for, on the organization world.ts seeds. The
 * contact sheets (screens.spec.ts, COMPARE_SET=all) take each one; the layout check
 * (layout-rules.spec.ts) holds every signed-in page to the shell's rules.
 *
 * `kind` is the page's width (docs/04-development/ui-shell.md): `list` pages (tables, lists, the
 * calendar views) span the main view; `form` pages (configuration) are one column of at most 760 px.
 * The event type editor is kind `editor`: its own sidebar, a settings column of 600 px with the live
 * preview beside it from 1120 px of main view, and below that the settings column alone (a form's
 * width) with a Settings / Preview switch. All start at the same left edge. Signed-out pages have no
 * kind: they are not in the app shell.
 */
export type PageKind = "list" | "form" | "editor";
export type AppRoute = {
  name: string;
  as: Persona;
  path: (w: World) => string;
  kind?: PageKind;
  /**
   * The sidebar row this page lights up (its name), when it is not the page's own title. In the
   * editor it is the section's row; the title stays the place (Event types, Teams).
   */
  place?: string;
  /** Screenshot with the sidebar drawer open below 1024 px. */
  menu?: boolean;
  /** A sheet (a booking's, a new record's) is open over the page: on a phone it covers the page, so the 390 walk skips it. */
  sheet?: boolean;
};

/** The editor's section rows, by address. */
const SECTION_ROWS = {
  basics: "Basics",
  hosts: "Hosts",
  assignment: "Assignment",
  availability: "Availability",
  "booking-form": "Booking form",
  confirmation: "Confirmation",
  appearance: "Appearance",
  payments: "Payments & seats",
  recurring: "Recurring",
  limits: "Limits & buffers",
  reschedule: "Reschedule & cancel",
  privacy: "Privacy & security",
  apps: "Apps",
  workflows: "Workflows",
  webhooks: "Webhooks",
} as const;
type Section = keyof typeof SECTION_ROWS;
const PERSONAL_SECTIONS: Section[] = ["basics", "availability", "booking-form", "confirmation", "appearance", "payments", "recurring", "limits", "reschedule", "privacy", "apps", "workflows", "webhooks"];
const TEAM_SECTIONS: Section[] = ["basics", "hosts", "availability", "booking-form", "confirmation", "appearance", "payments", "limits", "reschedule", "privacy", "apps", "webhooks"];

/** One editor page per section, for a role and an event type (a team's has no seats: "Payments"). */
const editor = (prefix: string, as: Persona, base: (w: World) => string, sections: Section[], team = false): AppRoute[] =>
  sections.map((s) => ({ name: `${prefix}-${s}`, as, path: (w) => `${base(w)}/${s}`, kind: "editor", place: team && s === "payments" ? "Payments" : SECTION_ROWS[s] }));

export const APP_ROUTES: AppRoute[] = [
  // Signed out: what a booker sees, and the way in.
  { name: "booker-landing", as: "booker", path: () => "/" },
  { name: "booker-login", as: "booker", path: () => "/login" },
  { name: "booker-signup", as: "booker", path: () => "/signup" },
  { name: "booker-forgot-password", as: "booker", path: () => "/forgot-password" },
  { name: "booker-profile", as: "booker", path: (w) => `/${w.usernames.manager}` },
  { name: "booker-event", as: "booker", path: (w) => `/${w.usernames.manager}/intro` },
  { name: "booker-team", as: "booker", path: (w) => `/team/${w.teamSlug}` },
  { name: "booker-team-event", as: "booker", path: (w) => `/team/${w.teamSlug}/onboarding` },
  // Member.
  { name: "member-home", as: "member", path: () => "/home", kind: "list" },
  { name: "member-menu", as: "member", path: () => "/home", kind: "list", menu: true },
  { name: "member-join", as: "member", path: (w) => w.joinPath },
  { name: "member-bookings", as: "member", path: () => "/bookings", kind: "list" },
  { name: "member-bookings-report", as: "member", path: () => "/bookings?report=1", kind: "list", sheet: true },
  { name: "member-bookings-new", as: "member", path: () => "/bookings?sheet=new", kind: "list", sheet: true },
  { name: "member-bookings-select", as: "member", path: () => "/bookings?select=1", kind: "list" },
  { name: "member-event-types", as: "member", path: () => "/event-types", kind: "list" },
  { name: "member-event-type-new", as: "member", path: () => "/event-types/new", kind: "form", place: "Event types" },
  ...editor("member-event-type", "member", (w) => `/event-types/${w.memberType}`, PERSONAL_SECTIONS),
  { name: "member-event-type-menu", as: "member", path: (w) => `/event-types/${w.memberType}/basics`, kind: "editor", place: "Basics", menu: true },
  { name: "member-routing-forms", as: "member", path: () => "/routing-forms", kind: "list" },
  { name: "member-routing-form-new", as: "member", path: () => "/routing-forms/new", kind: "form", place: "Routing forms" },
  { name: "member-availability", as: "member", path: () => "/availability", kind: "list" },
  { name: "member-schedule", as: "member", path: (w) => `/availability/${w.memberSchedule}`, kind: "form", place: "Availability" },
  { name: "member-troubleshooter", as: "member", path: () => "/availability/troubleshoot", kind: "list", place: "Availability" },
  { name: "member-calendars", as: "member", path: () => "/availability/calendars", kind: "list", place: "Availability" },
  { name: "member-time-off", as: "member", path: () => "/availability/time-off", kind: "form", place: "Availability" },
  { name: "member-time-off-new", as: "member", path: () => "/availability/time-off?sheet=new", kind: "form", place: "Availability", sheet: true },
  { name: "member-limits", as: "member", path: () => "/availability/limits", kind: "form", place: "Availability" },
  // A team they are in without managing it (TEAM-022): read only, no tabs.
  { name: "member-teams", as: "member", path: () => "/teams", kind: "list" },
  { name: "member-team", as: "member", path: (w) => `/teams/${w.team}`, kind: "list", place: "Teams" },
  { name: "member-settings", as: "member", path: () => "/settings", kind: "form" },
  { name: "member-settings-menu", as: "member", path: () => "/settings", kind: "form", menu: true },
  { name: "member-settings-preferences", as: "member", path: () => "/settings/preferences", kind: "form" },
  { name: "member-settings-security", as: "member", path: () => "/settings/security", kind: "form" },
  { name: "member-settings-integrations", as: "member", path: () => "/settings/integrations", kind: "form" },
  { name: "member-settings-help", as: "member", path: () => "/settings/help", kind: "form" },
  // Manager: a member who runs a team.
  { name: "manager-home", as: "manager", path: () => "/home", kind: "list" },
  { name: "manager-menu", as: "manager", path: () => "/home", kind: "list", menu: true },
  { name: "manager-bookings", as: "manager", path: () => "/bookings", kind: "list" },
  { name: "manager-bookings-new", as: "manager", path: () => "/bookings?sheet=new", kind: "list", sheet: true },
  { name: "manager-event-types", as: "manager", path: () => "/event-types", kind: "list" },
  ...editor("manager-event-type", "manager", (w) => `/event-types/${w.intro}`, PERSONAL_SECTIONS),
  ...editor("manager-managed-copy", "manager", (w) => `/event-types/${w.managedCopy}`, ["basics", "limits"]),
  { name: "manager-routing-forms", as: "manager", path: () => "/routing-forms", kind: "list" },
  { name: "manager-routing-form", as: "manager", path: (w) => `/routing-forms/${w.personalForm}`, kind: "form", place: "Routing forms" },
  { name: "manager-routing-form-rules", as: "manager", path: (w) => `/routing-forms/${w.personalForm}?tab=rules`, kind: "form", place: "Routing forms" },
  { name: "manager-routing-form-responses", as: "manager", path: (w) => `/routing-forms/${w.personalForm}?tab=responses`, kind: "list", place: "Routing forms" },
  { name: "manager-teams", as: "manager", path: () => "/teams", kind: "list" },
  { name: "manager-team", as: "manager", path: (w) => `/teams/${w.team}`, kind: "list", place: "Teams" },
  { name: "manager-team-bookings-select", as: "manager", path: (w) => `/bookings?team=${w.team}&select=1`, kind: "list" },
  { name: "manager-team-report", as: "manager", path: (w) => `/teams/${w.team}?report=1`, kind: "list", place: "Teams", sheet: true },
  { name: "manager-team-forms", as: "manager", path: (w) => `/teams/${w.team}?tab=routing-forms`, kind: "list", place: "Teams" },
  { name: "manager-team-members", as: "manager", path: (w) => `/teams/${w.team}?tab=members`, kind: "list", place: "Teams" },
  { name: "manager-team-availability", as: "manager", path: (w) => `/teams/${w.team}?tab=availability`, kind: "list", place: "Teams" },
  { name: "manager-team-settings", as: "manager", path: (w) => `/teams/${w.team}?tab=settings`, kind: "form", place: "Teams" },
  { name: "manager-team-attribute-new", as: "manager", path: (w) => `/teams/${w.team}?tab=settings&attributes=new`, kind: "form", place: "Teams", sheet: true },
  ...editor("manager-team-event-type", "manager", (w) => `/teams/${w.team}/event-types/${w.teamType}`, TEAM_SECTIONS, true),
  { name: "manager-team-event-type-new", as: "manager", path: (w) => `/teams/${w.team}/event-types/new?type=round_robin`, kind: "form", place: "Teams" },
  { name: "manager-team-schedule", as: "manager", path: (w) => `/teams/${w.team}/schedules/${w.teamSchedule}`, kind: "form", place: "Teams" },
  { name: "manager-team-form", as: "manager", path: (w) => `/teams/${w.team}/routing-forms/${w.form}`, kind: "form", place: "Teams" },
  { name: "manager-team-form-new", as: "manager", path: (w) => `/teams/${w.team}/routing-forms/new`, kind: "form", place: "Teams" },
  { name: "manager-team-attribute", as: "manager", path: (w) => `/teams/${w.team}/attributes/${w.attribute}`, kind: "form", place: "Teams" },
  // Admin: the whole organization and its Settings.
  { name: "admin-home", as: "admin", path: () => "/home", kind: "list" },
  { name: "admin-menu", as: "admin", path: () => "/home", kind: "list", menu: true },
  { name: "admin-teams", as: "admin", path: () => "/teams", kind: "list" },
  { name: "admin-team", as: "admin", path: (w) => `/teams/${w.team}`, kind: "list", place: "Teams" },
  { name: "admin-team-settings", as: "admin", path: (w) => `/teams/${w.team}?tab=settings`, kind: "form", place: "Teams" },
  ...editor("admin-team-event-type", "admin", (w) => `/teams/${w.team}/event-types/${w.teamType}`, ["basics", "hosts", "webhooks"]),
  ...editor("admin-managed-event-type", "admin", (w) => `/teams/${w.team}/event-types/${w.managedType}`, ["basics", "assignment", "availability", "webhooks"]),
  { name: "admin-calendars", as: "admin", path: () => "/availability/calendars", kind: "list", place: "Availability" },
  { name: "admin-settings", as: "admin", path: () => "/settings", kind: "form" },
  { name: "admin-settings-menu", as: "admin", path: () => "/settings/users", kind: "list", menu: true },
  { name: "admin-general", as: "admin", path: () => "/settings/general", kind: "form" },
  { name: "admin-users", as: "admin", path: () => "/settings/users", kind: "list" },
  { name: "admin-user", as: "admin", path: (w) => `/settings/users/${w.ids.manager}`, kind: "form", place: "Users" },
  { name: "admin-access", as: "admin", path: () => "/settings/access", kind: "form" },
  { name: "admin-branding", as: "admin", path: () => "/settings/branding", kind: "form" },
  { name: "admin-payments", as: "admin", path: () => "/settings/payments", kind: "form" },
  // Its "Open booking": a booking someone else hosts, read-only in the sheet beside the admin's own list.
  { name: "admin-payment-booking", as: "admin", path: (w) => `/bookings?booking=${w.paymentToReview}`, kind: "list", sheet: true },
  { name: "admin-audit-log", as: "admin", path: () => "/settings/audit-log", kind: "list" },
  { name: "admin-integrations", as: "admin", path: () => "/settings/integrations", kind: "list" },
  { name: "admin-integrations-apps", as: "admin", path: () => "/settings/integrations?tab=apps", kind: "list", place: "Integrations" },
  { name: "admin-integrations-calendars", as: "admin", path: () => "/settings/integrations?tab=calendars", kind: "list", place: "Integrations" },
  { name: "admin-webhook", as: "admin", path: (w) => `/settings/integrations/webhooks/${w.webhook}`, kind: "form", place: "Integrations" },
  { name: "admin-webhook-new", as: "admin", path: () => "/settings/integrations/webhooks/new", kind: "form", place: "Integrations" },
  { name: "admin-app", as: "admin", path: (w) => `/settings/integrations/apps/${w.app}`, kind: "form", place: "Integrations" },
  { name: "admin-app-new", as: "admin", path: () => "/settings/integrations/apps/new", kind: "form", place: "Integrations" },
];
