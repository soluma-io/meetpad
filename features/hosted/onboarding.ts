import type { LocationKind } from "@/features/event-types/schemas";

/** The first steps in a new self-serve organization (ADR-0024). Each can be skipped, and opened again. */
export const WELCOME_PATH = "/settings/welcome";
export const WELCOME_STEPS = ["calendar", "event", "invite"] as const;
export type WelcomeStep = (typeof WELCOME_STEPS)[number];
export const welcomeHref = (step: WelcomeStep): string => `${WELCOME_PATH}?step=${step}`;
export const welcomeStepOf = (value: unknown): WelcomeStep => WELCOME_STEPS.find((s) => s === value) ?? "calendar";

/** What a first event type can start from. `team` is shared: whoever is free takes the meeting. */
export const TEMPLATES = [
  { id: "intro", minutes: 30 },
  { id: "demo", minutes: 45 },
  { id: "consultation", minutes: 60 },
  { id: "team", minutes: 30 },
] as const;
export type TemplateId = (typeof TEMPLATES)[number]["id"];

/** The setup steps of an organization, beside each person's own, on an administrator's Home. */
export const ORGANIZATION_STEPS = ["hours", "share", "invite", "sso", "domain"] as const;
export type OrganizationStep = (typeof ORGANIZATION_STEPS)[number];
/** `eventType` is recorded for a shared first event type, which a person's own list doesn't show. */
export type RecordedStep = OrganizationStep | "eventType";

/** Where a first event type takes place: the calendar's own video calls, else the server's meeting server. */
export function firstLocation(providers: readonly string[], meetingServer: boolean): { kind: LocationKind; value: null }[] {
  if (meetingServer) return [{ kind: "meeting_server", value: null }];
  if (providers.includes("google")) return [{ kind: "google_meet", value: null }];
  if (providers.includes("microsoft")) return [{ kind: "ms_teams", value: null }];
  return [];
}
