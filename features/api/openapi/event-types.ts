import { z } from "zod";
import { oneTimeLinkInput } from "@/features/api/server/event-types";
import { attributeFilterSchema } from "@/features/attributes/schemas";
import { eventTypeFormSchema } from "@/features/event-types/schemas";
import { managedHostsSchema, MAX_ASSIGNEES, MAX_HOSTS, SCHEDULING_TYPES } from "@/features/teams/schemas";
import type { OpenApiFragment } from "@/lib/api/openapi";
import { CURRENCY_CODES, type Currency } from "@/lib/payments/money";

/**
 * `/api/v1/event-types/**` and `/api/v1/teams/{id}/event-types/**` (API-009). The bodies are the
 * dashboard editor's own schema, so the API accepts exactly what the editor accepts.
 */

// The editor's fields (a ZodObject under its transform). PATCH may send any of them. The price is
// one object here (`price`), not the editor's two fields (features/api/server/event-types.ts).
const { priceAmount: _amount, priceCurrency: _currency, ...editorFields } = (eventTypeFormSchema.in as z.ZodObject).shape;
const price = z
  .object({
    amount: z.number().int().min(1).describe("In the currency's minor units (cents); at least the currency's smallest charge"),
    currency: z.enum(CURRENCY_CODES as [Currency, ...Currency[]]).describe("ISO 4217 code"),
  })
  .nullable()
  .describe("What a booker pays when they book (Stripe Checkout); null for free. Needs a connected payment account to be charged");
const formFields = { ...editorFields, price } as typeof editorFields;

const enabledField = { enabled: z.boolean().optional().describe("Turn the event type on or off") };

/** `title` and `slug` are required; everything else starts from the editor's defaults. */
export const createEventTypeBody = z.object(formFields).partial().required({ title: true, slug: true }).extend(enabledField);
export const patchEventTypeBody = z.object(formFields).partial().extend(enabledField).describe("Only the fields sent change; questions and locations are replaced as a whole when sent");
export const createTeamEventTypeBody = createEventTypeBody.extend({ schedulingType: z.enum(SCHEDULING_TYPES) });

const location = z.object({ kind: z.string(), label: z.string() });

export const eventTypeListItem = z.object({
  id: z.string(),
  title: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  durations: z.array(z.number().int()),
  enabled: z.boolean(),
  hidden: z.boolean(),
  linkOnly: z.boolean(),
  requiresConfirmation: z.boolean(),
  locations: z.array(location),
  team: z.object({ name: z.string() }).nullable(),
  url: z.string().nullable(),
  canMakeOneTimeLinks: z.boolean(),
});

/** One event type with every option; the fields are the editor's. */
export const eventTypeResponse = z.object({
  id: z.string(),
  enabled: z.boolean(),
  parentId: z.string().nullable().describe("The managed template this is a copy of"),
  lockedFields: z.array(z.string()),
  url: z.string().nullable(),
  ...formFields,
});

const hostView = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  isFixed: z.boolean(),
  weight: z.number().int(),
  priority: z.number().int(),
  scheduleId: z.string().nullable(),
  groupId: z.string().nullable(),
});

export const teamEventTypeResponse = eventTypeResponse.extend({
  teamId: z.string().nullable(),
  schedulingType: z.enum(SCHEDULING_TYPES).nullable(),
  assignAllTeamMembers: z.boolean().describe("Every team member is a host (managed: has a copy), including people who join later"),
  assigneeFilter: attributeFilterSchema
    .nullable()
    .describe("Managed: the member attributes that narrow every team member to those who get a copy; null when none, for the other kinds, and unless you manage the team"),
  rescheduleWithSameHost: z.boolean(),
  allowSelectiveHosts: z.boolean(),
  roundRobinWindowDays: z.number().int(),
  roundRobinOrdering: z.string(),
  roundRobinWeightsEnabled: z.boolean(),
  roundRobinReset: z.string(),
  roundRobinBasis: z.string(),
  roundRobinIncludeNoShows: z.boolean(),
  roundRobinAdjustNewHosts: z.boolean(),
  roundRobinMaxLead: z.number().int().nullable(),
  hosts: z.array(hostView),
  otherHostCount: z.number().int().optional().describe("In a private team, how many hosts a member does not see"),
});

export const oneTimeLinkResponse = z.object({ url: z.string(), expiresAt: z.iso.datetime().nullable() });

const idParams = z.object({ id: z.string() });
const teamParams = z.object({ id: z.string().describe("The team id"), eventTypeId: z.string() });
const readErrors = ["unauthorized", "forbidden", "not_found", "rate_limited"] as const;
const writeErrors = ["unauthorized", "forbidden", "not_found", "validation_failed", "conflict", "rate_limited"] as const;

export const fragment: OpenApiFragment = {
  tag: "Event types",
  paths: {
    "/api/v1/event-types": {
      get: { summary: "List event types", scope: "event_types:read", response: z.array(eventTypeListItem), errors: ["unauthorized", "forbidden", "rate_limited"] },
      post: { summary: "Create an event type", scope: "event_types:write", body: createEventTypeBody, response: eventTypeResponse, status: 201, errors: [...writeErrors] },
    },
    "/api/v1/event-types/{id}": {
      get: { summary: "Get an event type", scope: "event_types:read", params: idParams, response: eventTypeResponse, errors: [...readErrors] },
      patch: { summary: "Change an event type", scope: "event_types:write", params: idParams, body: patchEventTypeBody, response: eventTypeResponse, errors: [...writeErrors] },
      delete: { summary: "Delete an event type", scope: "event_types:write", params: idParams, response: z.null(), errors: [...writeErrors] },
    },
    "/api/v1/event-types/{id}/one-time-links": {
      post: {
        summary: "Create a one-time booking link",
        scope: "links:write",
        params: idParams,
        body: oneTimeLinkInput,
        response: oneTimeLinkResponse,
        status: 201,
        errors: ["unauthorized", "forbidden", "not_found", "validation_failed", "rate_limited"],
      },
    },
    "/api/v1/teams/{id}/event-types": {
      get: { summary: "List a team's event types", scope: "teams:members:read", params: z.object({ id: z.string() }), response: z.array(teamEventTypeResponse), errors: [...readErrors] },
      post: { summary: "Create a team event type", scope: "event_types:write", params: z.object({ id: z.string() }), body: createTeamEventTypeBody, response: teamEventTypeResponse, status: 201, errors: [...writeErrors] },
    },
    "/api/v1/teams/{id}/event-types/{eventTypeId}": {
      get: { summary: "Get a team event type", scope: "teams:members:read", params: teamParams, response: teamEventTypeResponse, errors: [...readErrors] },
      patch: { summary: "Change a team event type", scope: "event_types:write", params: teamParams, body: patchEventTypeBody, response: teamEventTypeResponse, errors: [...writeErrors] },
      delete: { summary: "Delete a team event type", scope: "event_types:write", params: teamParams, response: z.null(), errors: [...writeErrors] },
    },
    "/api/v1/teams/{id}/event-types/{eventTypeId}/hosts": {
      put: {
        summary: "Set a team event type's hosts",
        scope: "event_types:write",
        note: `For the team's managers. At most ${MAX_HOSTS} hosts on a collective or round-robin event type and ${MAX_ASSIGNEES} on a managed one. On a managed event type the hosts are the members who get a copy (only \`userId\` counts) and \`assignAll\` gives one to every member; a member who already has an event type at its address is a conflict, each named in \`details\`, and with \`assignAll\` is left out instead.`,
        params: teamParams,
        body: managedHostsSchema,
        response: teamEventTypeResponse,
        errors: [...writeErrors],
      },
    },
  },
};
