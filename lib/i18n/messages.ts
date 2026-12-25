import { FALLBACK_LOCALE, type Locale, type Namespace } from "./config";

import enAdmin from "../../messages/en/admin.json";
import enAuth from "../../messages/en/auth.json";
import enAvailability from "../../messages/en/availability.json";
import enBooking from "../../messages/en/booking.json";
import enBookings from "../../messages/en/bookings.json";
import enCommon from "../../messages/en/common.json";
import enDecision from "../../messages/en/decision.json";
import enEmail from "../../messages/en/email.json";
import enEmbed from "../../messages/en/embed.json";
import enEventTypes from "../../messages/en/event-types.json";
import enManage from "../../messages/en/manage.json";
import enRoutingForms from "../../messages/en/routing-forms.json";
import enAutomation from "../../messages/en/automation.json";
import enSettings from "../../messages/en/settings.json";
import enShell from "../../messages/en/shell.json";
import enTeams from "../../messages/en/teams.json";
import enUi from "../../messages/en/ui.json";
import enTwoFactor from "../../messages/en/two-factor.json";
import enAdminTeams from "../../messages/en/admin-teams.json";
import enIntegrations from "../../messages/en/integrations.json";
import enApps from "../../messages/en/apps.json";
import enTeamMembers from "../../messages/en/team-members.json";
import enTeamSchedules from "../../messages/en/team-schedules.json";
import enAttributes from "../../messages/en/attributes.json";
import enBlocklist from "../../messages/en/blocklist.json";
import enImpersonation from "../../messages/en/impersonation.json";
import enSso from "../../messages/en/sso.json";
import enAudit from "../../messages/en/audit.json";
import enBilling from "../../messages/en/billing.json";
import enNotice from "../../messages/en/notice.json";
import enPayments from "../../messages/en/payments.json";
import enDomains from "../../messages/en/domains.json";
import enSignup from "../../messages/en/signup.json";
import enWelcome from "../../messages/en/welcome.json";

import deAdmin from "../../messages/de/admin.json";
import deAuth from "../../messages/de/auth.json";
import deAvailability from "../../messages/de/availability.json";
import deBooking from "../../messages/de/booking.json";
import deBookings from "../../messages/de/bookings.json";
import deCommon from "../../messages/de/common.json";
import deDecision from "../../messages/de/decision.json";
import deEmail from "../../messages/de/email.json";
import deEmbed from "../../messages/de/embed.json";
import deEventTypes from "../../messages/de/event-types.json";
import deManage from "../../messages/de/manage.json";
import deRoutingForms from "../../messages/de/routing-forms.json";
import deAutomation from "../../messages/de/automation.json";
import deSettings from "../../messages/de/settings.json";
import deShell from "../../messages/de/shell.json";
import deTeams from "../../messages/de/teams.json";
import deUi from "../../messages/de/ui.json";
import deTwoFactor from "../../messages/de/two-factor.json";
import deAdminTeams from "../../messages/de/admin-teams.json";
import deIntegrations from "../../messages/de/integrations.json";
import deApps from "../../messages/de/apps.json";
import deTeamMembers from "../../messages/de/team-members.json";
import deTeamSchedules from "../../messages/de/team-schedules.json";
import deAttributes from "../../messages/de/attributes.json";
import deBlocklist from "../../messages/de/blocklist.json";
import deImpersonation from "../../messages/de/impersonation.json";
import deSso from "../../messages/de/sso.json";
import deAudit from "../../messages/de/audit.json";
import deBilling from "../../messages/de/billing.json";
import deNotice from "../../messages/de/notice.json";
import dePayments from "../../messages/de/payments.json";
import deDomains from "../../messages/de/domains.json";
import deSignup from "../../messages/de/signup.json";
import deWelcome from "../../messages/de/welcome.json";

const EN = {
  common: enCommon,
  ui: enUi,
  shell: enShell,
  auth: enAuth,
  eventTypes: enEventTypes,
  availability: enAvailability,
  bookings: enBookings,
  teams: enTeams,
  routingForms: enRoutingForms,
  automation: enAutomation,
  booking: enBooking,
  manage: enManage,
  decision: enDecision,
  settings: enSettings,
  admin: enAdmin,
  embed: enEmbed,
  email: enEmail,
  twoFactor: enTwoFactor,
  adminTeams: enAdminTeams,
  integrations: enIntegrations,
  apps: enApps,
  teamMembers: enTeamMembers,
  teamSchedules: enTeamSchedules,
  attributes: enAttributes,
  blocklist: enBlocklist,
  impersonation: enImpersonation,
  sso: enSso,
  audit: enAudit,
  payments: enPayments,
  billing: enBilling,
  notice: enNotice,
  domains: enDomains,
  signup: enSignup,
  welcome: enWelcome,
};

const DE: Record<Namespace, unknown> = {
  common: deCommon,
  ui: deUi,
  shell: deShell,
  auth: deAuth,
  eventTypes: deEventTypes,
  availability: deAvailability,
  bookings: deBookings,
  teams: deTeams,
  routingForms: deRoutingForms,
  automation: deAutomation,
  booking: deBooking,
  manage: deManage,
  decision: deDecision,
  settings: deSettings,
  admin: deAdmin,
  embed: deEmbed,
  email: deEmail,
  twoFactor: deTwoFactor,
  adminTeams: deAdminTeams,
  integrations: deIntegrations,
  apps: deApps,
  teamMembers: deTeamMembers,
  teamSchedules: deTeamSchedules,
  attributes: deAttributes,
  blocklist: deBlocklist,
  impersonation: deImpersonation,
  sso: deSso,
  audit: deAudit,
  payments: dePayments,
  billing: deBilling,
  notice: deNotice,
  domains: deDomains,
  signup: deSignup,
  welcome: deWelcome,
};

export type Messages = typeof EN;

/** The two sources as written: `en` is the type source, `de` may have gaps (the parity test fails on them). */
export const SOURCE: { en: Messages; de: Record<Namespace, unknown> } = { en: EN, de: DE };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Returns `base` with every leaf of `over` laid on top; neither input is changed. */
function deepMerge(base: unknown, over: unknown): unknown {
  if (over === undefined) return base;
  if (!isRecord(base) || !isRecord(over)) return over;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(over)) out[key] = deepMerge(base[key], value);
  return out;
}

export const MESSAGES: Record<Locale, Messages> = {
  en: EN,
  de: deepMerge(EN, DE) as Messages,
};

export function pickMessages(locale: Locale, namespaces: readonly Namespace[]): Partial<Messages> {
  const source = MESSAGES[locale] ?? MESSAGES[FALLBACK_LOCALE];
  const out: Partial<Messages> = {};
  for (const ns of namespaces) Object.assign(out, { [ns]: source[ns] });
  return out;
}
