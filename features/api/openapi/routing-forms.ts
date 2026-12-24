import { z } from "zod";
import type { OpenApiFragment } from "@/lib/api/openapi";

/** `/api/v1/routing-forms/**` and `/api/v1/workflows` (API-009). */

const instant = z.iso.datetime();
const cursorQuery = { limit: z.coerce.number().int().min(1).max(100).default(50), cursor: z.string().optional().describe("`meta.nextCursor` of the previous page") };

export const routingFormSummary = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  teamId: z.string().nullable(),
  teamName: z.string().nullable(),
  disabled: z.boolean(),
  createdAt: instant,
});
export const routingFormResponse = routingFormSummary.extend({
  fields: z.array(z.record(z.string(), z.unknown())),
  rules: z.array(z.record(z.string(), z.unknown())).describe("Each rule has its conditions, its action and, on team forms, a host filter"),
  fallback: z.record(z.string(), z.unknown()),
});

export const formResponseRow = z.object({
  id: z.string(),
  createdAt: instant,
  answers: z.record(z.string(), z.unknown()),
  trace: z.array(z.record(z.string(), z.unknown())),
  action: z.record(z.string(), z.unknown()),
  matchedRuleId: z.string().nullable().describe("null when the fallback applied"),
  routedHosts: z.array(z.object({ userId: z.string(), weight: z.number().nullable() })).nullable(),
  usedHostFallback: z.boolean(),
  bookingUid: z.string().nullable().describe("The booking this response led to, when there is one"),
  timeZone: z.string().nullable().describe("The submitter's IANA time zone as their page (or the headless URL's optional `timeZone`) sent it; null when none or an invalid one was sent, and on older responses"),
  locale: z.string().nullable().describe("The submitter's language tag (BCP 47), sent like `timeZone` (the headless URL's optional `locale`); null when none or an invalid one was sent, and on older responses"),
});
export const responsesQuery = z.object({
  from: instant.optional().describe("Responses at or after this time"),
  to: instant.optional().describe("Responses before this time"),
  ...cursorQuery,
});

export const workflowsQuery = z
  .object({ eventTypeId: z.string(), teamId: z.string(), routingFormId: z.string() })
  .partial()
  .describe("Send exactly one of the three");
const workflowStep = z.object({
  id: z.string(),
  position: z.number().int(),
  kind: z.enum(["email", "sms", "webhook", "delay", "filter"]),
  config: z.record(z.string(), z.unknown()).describe("A webhook step shows its url only, never its signing secret"),
});
export const workflowResponse = z.object({
  id: z.string(),
  name: z.string(),
  trigger: z.string(),
  offsetMinutes: z.number().int(),
  enabled: z.boolean(),
  isDefault: z.boolean(),
  eventTypeId: z.string().nullable(),
  teamId: z.string().nullable(),
  routingFormId: z.string().nullable(),
  createdAt: instant,
  steps: z.array(workflowStep),
});

const idParams = z.object({ id: z.string() });
const readErrors = ["unauthorized", "forbidden", "not_found", "rate_limited"] as const;

export const fragment: OpenApiFragment = {
  tag: "Routing forms and workflows",
  paths: {
    "/api/v1/routing-forms": {
      get: { summary: "List the routing forms you manage", scope: "routing_forms:read", response: z.array(routingFormSummary), errors: ["unauthorized", "forbidden", "rate_limited"] },
    },
    "/api/v1/routing-forms/{id}": {
      get: { summary: "Get a routing form", scope: "routing_forms:read", params: idParams, response: routingFormResponse, errors: [...readErrors] },
    },
    "/api/v1/routing-forms/{id}/responses": {
      get: { summary: "List a routing form's responses, newest first", scope: "routing_forms:read", params: idParams, query: responsesQuery, response: z.array(formResponseRow), errors: [...readErrors, "validation_failed"] },
    },
    "/api/v1/workflows": {
      get: { summary: "List the workflows of an event type, a team or a routing form", scope: "workflows:read", query: workflowsQuery, response: z.array(workflowResponse), errors: [...readErrors, "validation_failed"] },
    },
  },
};
