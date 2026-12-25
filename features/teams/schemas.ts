import { z } from "zod";
import { attributeFilterSchema } from "@/features/attributes/schemas";
import { periodLimitsSchema } from "@/features/settings/schemas";
import { slugSchema } from "@/features/event-types/schemas";
import type { ActionState } from "@/lib/actions";

/** Team forms (TEAM-001…003, TEAM-005…008). Shared by server actions and client editors. */

export const teamFormSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(100),
  slug: slugSchema,
  logoUrl: z
    .string()
    .trim()
    .max(2000)
    .regex(/^https:\/\/\S+$/i, "Enter an https:// address")
    .nullable()
    .or(z.literal("").transform(() => null))
    .default(null),
  brandColor: z
    .string()
    .trim()
    .regex(/^#[0-9a-f]{6}$/i, "Use a hex color like #2563eb")
    .nullable()
    .or(z.literal("").transform(() => null))
    .default(null),
  /** TEAM-017: limits on each host across all of the team's event types. Left alone when absent. */
  bookingLimits: periodLimitsSchema.optional(),
  durationLimits: periodLimitsSchema.optional(),
  /** TEAM-021: only admins see who is in the team. Left alone when absent. */
  isPrivate: z.boolean().optional(),
});
export type TeamForm = z.infer<typeof teamFormSchema>;

export const inviteSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email").max(254),
});

/** TEAM-002: what happens to the member's future team bookings when they are removed. */
export const removeMemberSchema = z.object({
  userId: z.string().min(1).max(64),
  futureBookings: z.enum(["reassign", "cancel"]),
});

export const hostSchema = z.object({
  userId: z.string().min(1).max(64),
  isFixed: z.boolean(),
  weight: z.number().int().min(1).max(1000),
  priority: z.number().int().min(0).max(4),
  /** TEAM-014: index into the `groups` list sent with the hosts; null/absent = the implicit group. */
  groupIndex: z.number().int().min(0).nullable().optional(),
});
export type HostForm = z.infer<typeof hostSchema>;

export const hostGroupSchema = z.object({ id: z.string().optional(), name: z.string().trim().min(1).max(60) });

/**
 * How many people one save names: the Hosts screen of a collective or round-robin event type takes 50 hosts, the
 * Assignment screen of a managed one 200 members. The API's `PUT …/hosts` takes the same for each kind.
 */
export const MAX_HOSTS = 50;
export const MAX_ASSIGNEES = 200;

const hostsSchemaOf = (max: number) =>
  z
    .object({
      hosts: z.array(hostSchema).max(max),
      roundRobinWindowDays: z.number().int().min(1).max(365).default(30),
      /** Every member is a host, including people who join later; `hosts` then only carries settings. */
      assignAll: z.boolean().default(false),
      /** TEAM-012: a round-robin reschedule keeps the current organizer. */
      rescheduleWithSameHost: z.boolean().default(false),
      /** TEAM-018: a collective link may be narrowed with `?hosts=` (collective only). */
      allowSelectiveHosts: z.boolean().default(false),
      /** TEAM-015: distribution options. */
      ordering: z.enum(["weighted_load", "priority_first"]).default("weighted_load"),
      weightsEnabled: z.boolean().default(true),
      reset: z.enum(["rolling", "day", "week", "month"]).default("rolling"),
      basis: z.enum(["start", "created"]).default("start"),
      includeNoShows: z.boolean().default(true),
      adjustNewHosts: z.boolean().default(false),
      maxLead: z.number().int().min(1).max(1000).nullable().default(null),
      /** TEAM-014: round-robin host groups, in position order. */
      groups: z.array(hostGroupSchema).max(10).default([]),
    })
    .refine((v) => new Set(v.hosts.map((h) => h.userId)).size === v.hosts.length, { message: "Each member can only be added once", path: ["hosts"] })
    .refine((v) => v.hosts.every((h) => h.groupIndex == null || h.groupIndex < v.groups.length), { message: "Pick one of the groups", path: ["hosts"] });
export const hostsSchema = hostsSchemaOf(MAX_HOSTS);
/** `PUT …/hosts` on a managed event type: `hosts[].userId` are the members who get a copy, up to `MAX_ASSIGNEES`. */
export const managedHostsSchema = hostsSchemaOf(MAX_ASSIGNEES);
export type HostsInput = z.input<typeof hostsSchema>;

export const SCHEDULING_TYPES = ["collective", "round_robin", "managed"] as const;
export type SchedulingType = (typeof SCHEDULING_TYPES)[number];
export const SCHEDULING_LABELS: Record<SchedulingType, string> = {
  collective: "Collective — everyone attends",
  round_robin: "Round robin — one host per booking",
  managed: "Managed — a copy for each assigned member",
};

/**
 * TEAM-008: fields an admin can lock on a managed template. Each group names the form keys it
 * covers; the slug is always locked (members share the template's URL).
 */
export const LOCKABLE_FIELDS = {
  title: ["title", "description", "eventNameTemplate"],
  durations: ["durationMinutes", "extraDurations", "slotIntervalMinutes"],
  locations: ["locations"],
  questions: ["questions", "splitName", "emailDomainRule", "requiresBookerEmailVerification"],
  timing: ["bufferBeforeMinutes", "bufferAfterMinutes", "minNoticeMinutes", "horizonType", "horizonDays", "rangeStart", "rangeEnd", "onlyFirstSlot"],
  limits: ["bookingLimits", "durationLimits", "maxGuests"],
  confirmation: ["requiresConfirmation", "confirmationThresholdMinutes"],
  policies: [
    "disableCancelling", "disableRescheduling", "cancelCutoffMinutes", "rescheduleCutoffMinutes", "cancellationReasonRequired", "hideOrganizerEmail",
    "hideCalendarNotes", "replyToEmail", "lockTimeZone", "defaultLayout", "weekStart", "redirectUrl", "redirectForwardParams",
  ],
} as const;
export type LockableField = keyof typeof LOCKABLE_FIELDS;

/**
 * A member who already has an event type on a managed template's address, and where a take-over would move it;
 * `newSlug` null: it is their copy of another team's managed event type, which is never taken over.
 */
export type SlugClashItem = { userId: string; slug: string; newSlug: string | null };

/** What the Assignment screen hears back: how many members a filter matched, and each member in the way of the address. */
export type ManagedState = ActionState & { matched?: number; clashes?: SlugClashItem[] };

/**
 * The members whose own event type on the template's address the person agreed to take over, in this one save of
 * the Assignment screen (form fields `takeOverFor`, outside the payload: never stored, never part of its changes).
 */
export const takeOverForSchema = z.array(z.string().min(1).max(64)).max(MAX_ASSIGNEES).transform((v) => [...new Set(v)]);

export const managedSchema = z.object({
  lockedFields: z.array(z.enum(Object.keys(LOCKABLE_FIELDS) as [LockableField, ...LockableField[]])).max(20).transform((v) => [...new Set(v)]),
  assignees: z.array(z.string().min(1).max(64)).max(MAX_ASSIGNEES).transform((v) => [...new Set(v)]),
  // Left out, these stay as stored. The Assignment screen sends assignAll and assigneeFilter; it never sends takeOverSlugs.
  assignAll: z.boolean().optional(),
  takeOverSlugs: z.boolean().optional(),
  assigneeFilter: attributeFilterSchema.nullable().optional(),
}).superRefine((input, ctx) => {
  if (!input.assigneeFilter) return;
  if (input.assignAll !== true) ctx.addIssue({ code: "custom", path: ["assigneeFilter"], message: "A filter needs assigning all team members." });
  // There are no routing answers when a template is saved, so a form-field source can never match.
  if (input.assigneeFilter.conditions.some((c) => c.value.kind === "field")) ctx.addIssue({ code: "custom", path: ["assigneeFilter"], message: "A filter cannot use form fields." });
});
