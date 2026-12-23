/**
 * The event type editor's sections (pure): which ones an event type has, in which group, at which
 * address, and where each saved field is shown. The editor takes over the sidebar like Settings
 * does (docs/04-development/ui-shell.md): Back, a search, the sections by group, Help at the foot.
 */

export const EDITOR_GROUPS = ["setup", "booking", "policies", "automation"] as const;
export type EditorGroupId = (typeof EDITOR_GROUPS)[number];

export const SECTION_KEYS = [
  "basics", "hosts", "assignment", "availability",
  "booking-form", "confirmation", "appearance", "payments", "recurring",
  "limits", "reschedule", "privacy",
  "apps", "workflows", "webhooks",
] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

/** Whose event type it is: a person's, or a team's (a managed one is assigned, the others have hosts). */
export type EditorKind = { kind: "personal" } | { kind: "team"; managed: boolean };

const GROUP_OF: Record<SectionKey, EditorGroupId> = {
  basics: "setup", availability: "setup", hosts: "setup", assignment: "setup",
  "booking-form": "booking", confirmation: "booking", appearance: "booking", payments: "booking", recurring: "booking",
  limits: "policies", reschedule: "policies", privacy: "policies",
  apps: "automation", workflows: "automation", webhooks: "automation",
};

/** The sections an event type has, in nav order. Recurring series and workflows are a person's only. */
export function editorSectionKeys(of: EditorKind): SectionKey[] {
  const team = of.kind === "team";
  return SECTION_KEYS.filter((key) => {
    if (key === "hosts") return team && !of.managed;
    if (key === "assignment") return team && of.managed;
    if (key === "recurring" || key === "workflows") return !team;
    return true;
  });
}

/** Where a team event type's people are chosen: Hosts, or Assignment on a managed template (it has no Hosts). */
export const hostsSection = (managed: boolean): SectionKey => (managed ? "assignment" : "hosts");

export type EditorGroup = { id: EditorGroupId; sections: SectionKey[] };

export function editorGroups(of: EditorKind): EditorGroup[] {
  const keys = editorSectionKeys(of);
  return EDITOR_GROUPS.map((id) => ({ id, sections: keys.filter((key) => GROUP_OF[key] === id) })).filter((g) => g.sections.length > 0);
}

/** Where an event type's editor lives; its sections are one level below. */
export function editorBase(of: { kind: "personal"; id: string } | { kind: "team"; teamId: string; id: string }): string {
  return of.kind === "personal" ? `/event-types/${of.id}` : `/teams/${of.teamId}/event-types/${of.id}`;
}

export const sectionHref = (base: string, section: SectionKey) => `${base}/${section}`;

export const isSectionKey = (value: string | undefined): value is SectionKey => (SECTION_KEYS as readonly string[]).includes(value ?? "");

const PERSONAL = /^(\/event-types\/(?!new(?:\/|$))[^/]+)\/([^/]+)$/;
const TEAM = /^(\/teams\/[^/]+\/event-types\/(?!new(?:\/|$))[^/]+)\/([^/]+)$/;

/** The editor at an address: its base and section; null anywhere else. */
export function editorPathAt(pathname: string): { base: string; section: string } | null {
  const hit = PERSONAL.exec(pathname) ?? TEAM.exec(pathname);
  return hit ? { base: hit[1]!, section: hit[2]! } : null;
}

/**
 * Whether going `to` stays in the editor at `here`: its form lives above the sections, so moving
 * between them (or to its own address, which opens Basics) keeps what is typed (lib/leave-guard.ts).
 */
export function sameEditor(to: URL, here: URL): boolean {
  const from = editorPathAt(here.pathname);
  return from !== null && to.origin === here.origin && (to.pathname === from.base || editorPathAt(to.pathname)?.base === from.base);
}

/** Whether the sidebar is the editor's nav: on an event type's section address. */
export const isEditorPath = (pathname: string) => editorPathAt(pathname) !== null;

/** Before 0.25 the editor was one page with `?section=` tabs: where each one's settings are now. */
const LEGACY: Record<string, SectionKey> = {
  basics: "basics", duration: "basics", locations: "basics",
  calendars: "availability", limits: "limits", questions: "booking-form",
  advanced: "privacy", links: "privacy", policies: "reschedule",
  payments: "payments", workflows: "workflows", hosts: "hosts", assignment: "assignment",
};

export function legacySection(value: string | undefined): SectionKey | null {
  if (!value) return null;
  return LEGACY[value] ?? (isSectionKey(value) ? value : null);
}

/** The sections drawn by the editor's one form; the others (hosts, apps, workflows, webhooks) are lists of their own. */
const FORM_SECTIONS: readonly SectionKey[] = [
  "basics", "availability", "booking-form", "confirmation", "appearance", "payments", "recurring", "limits", "reschedule", "privacy",
];
export const hasFormFields = (key: SectionKey) => FORM_SECTIONS.includes(key);

/** What the live preview shows beside a section. */
export type PreviewStage = "page" | "form" | "confirmation";

export function previewStage(section: SectionKey): PreviewStage {
  if (section === "booking-form") return "form";
  if (section === "confirmation" || section === "reschedule") return "confirmation";
  return "page";
}

/** Saved fields (and the first part of an error's path) by the section that shows them. */
const FIELD_SECTION: Record<string, SectionKey> = {
  title: "basics", slug: "basics", description: "basics", durationMinutes: "basics", extraDurations: "basics",
  locations: "basics", destinationCalendarId: "basics",
  scheduleId: "availability", conflictCalendarIds: "availability",
  questions: "booking-form", maxGuests: "booking-form", splitName: "booking-form",
  eventNameTemplate: "confirmation", redirectUrl: "confirmation", redirectForwardParams: "confirmation", replyToEmail: "confirmation",
  lockTimeZone: "appearance", defaultLayout: "appearance", weekStart: "appearance",
  priceAmount: "payments", priceCurrency: "payments", refundPolicy: "payments", seatsPerSlot: "payments", seatsShowAttendees: "payments",
  recurringFrequency: "recurring", recurringMaxCount: "recurring",
  bufferBeforeMinutes: "limits", bufferAfterMinutes: "limits", minNoticeMinutes: "limits", slotIntervalMinutes: "limits",
  horizonType: "limits", horizonDays: "limits", rangeStart: "limits", rangeEnd: "limits",
  bookingLimits: "limits", durationLimits: "limits", maxActiveBookingsPerBooker: "limits", onlyFirstSlot: "limits",
  cancellationReasonRequired: "reschedule", disableCancelling: "reschedule", disableRescheduling: "reschedule", cancelCutoffMinutes: "reschedule", rescheduleCutoffMinutes: "reschedule",
  requiresConfirmation: "privacy", confirmationThresholdMinutes: "privacy", requiresBookerEmailVerification: "privacy",
  emailDomainRule: "privacy", hideOrganizerEmail: "privacy", hideCalendarNotes: "privacy", linkOnly: "privacy",
};

export function sectionOfField(path: string): SectionKey | null {
  return FIELD_SECTION[path.split(".")[0]!] ?? null;
}
