import { z } from "zod";
import { bookingLimitsBody } from "@/features/api/server/schedules";
import { OOO_REASONS } from "@/features/out-of-office/schemas";
import { scheduleFormSchema } from "@/features/schedules/schemas";
import type { OpenApiFragment } from "@/lib/api/openapi";

/** `/api/v1/schedules/**`, `/api/v1/ooo/**` and `/api/v1/me/booking-limits` (API-009). */

const formFields = scheduleFormSchema.shape;

export const createScheduleBody = z.object(formFields);
export const patchScheduleBody = z
  .object(formFields)
  .partial()
  .extend({ isDefault: z.literal(true).optional().describe("Make this the default schedule; the default can't be unset, make another one the default instead") })
  .strict()
  .describe("Only the keys sent change; rules and overrides are replaced as a whole when sent");

export const scheduleSummary = z.object({ id: z.string(), name: z.string(), timeZone: z.string(), isDefault: z.boolean() });
export const scheduleResponse = scheduleSummary.extend({ rules: formFields.rules, overrides: formFields.overrides });

const date = z.string().describe("YYYY-MM-DD, in the subject's profile time zone");

/** The entry's dates are inclusive local dates; `startAt` and `endAt` are the stored instants. */
export const oooResponse = z.object({
  id: z.string(),
  userId: z.string(),
  startDate: date,
  endDate: date,
  startAt: z.iso.datetime(),
  endAt: z.iso.datetime(),
  reason: z.enum(OOO_REASONS),
  notes: z.string().nullable(),
  forwardToUserId: z.string().nullable(),
  forwardToName: z.string().nullable(),
  createdByName: z.string().nullable().describe("Set when a manager of a team the subject is in created the entry for the subject"),
});

export const createOooBody = z.object({
  startDate: date.describe("YYYY-MM-DD, in the subject's profile time zone; may be a day already over (an absence recorded late)"),
  endDate: date.describe("YYYY-MM-DD, in the subject's profile time zone; today or later, else validation_failed"),
  reason: z.enum(OOO_REASONS).optional(),
  notes: z.string().max(280).nullable().optional(),
  forwardToUserId: z
    .string()
    .nullable()
    .optional()
    .describe("A teammate of the subject who can still be booked (for someone acting for them: from a team they run), else conflict"),
  subjectId: z.string().optional().describe("Create the entry for this person; needs to manage a team you share. Defaults to you"),
});
export const patchOooBody = createOooBody
  .omit({ subjectId: true })
  .partial()
  .extend({
    startDate: date.describe("YYYY-MM-DD, in the subject's profile time zone; may be a day already over (a late-recorded start corrected)").optional(),
    endDate: date.describe("YYYY-MM-DD, in the subject's profile time zone; today or later, or the entry's own last day unchanged, else validation_failed").optional(),
    forwardToUserId: z
      .string()
      .nullable()
      .optional()
      .describe("A teammate of the subject who can still be booked (for someone acting for them: from a team they run), else conflict. Left out, the stored one stays as it is"),
  });
export const oooQuery = z.object({
  subjectId: z.string().optional().describe("List this person's entries; needs to manage a team you share"),
  from: date.optional().describe("Keep entries that end on or after this date"),
  to: date.optional().describe("Keep entries that start on or before this date"),
});

const idParams = z.object({ id: z.string() });
const readErrors = ["unauthorized", "forbidden", "not_found", "rate_limited"] as const;
const writeErrors = ["unauthorized", "forbidden", "not_found", "validation_failed", "conflict", "rate_limited"] as const;

export const fragment: OpenApiFragment = {
  tag: "Schedules",
  paths: {
    "/api/v1/schedules": {
      get: { summary: "List schedules", scope: "schedules:read", response: z.array(scheduleSummary), errors: ["unauthorized", "forbidden", "rate_limited"] },
      post: { summary: "Create a schedule", scope: "schedules:write", body: createScheduleBody, response: scheduleResponse, status: 201, errors: [...writeErrors] },
    },
    "/api/v1/schedules/{id}": {
      get: { summary: "Get a schedule", scope: "schedules:read", params: idParams, response: scheduleResponse, errors: [...readErrors] },
      patch: { summary: "Change a schedule", scope: "schedules:write", params: idParams, body: patchScheduleBody, response: scheduleResponse, errors: [...writeErrors] },
      delete: { summary: "Delete a schedule", scope: "schedules:write", params: idParams, response: z.null(), errors: [...writeErrors] },
    },
    "/api/v1/ooo": {
      get: { summary: "List out-of-office entries", scope: "schedules:read", query: oooQuery, response: z.array(oooResponse), errors: [...readErrors, "validation_failed"] },
      post: { summary: "Create an out-of-office entry", scope: "schedules:write", body: createOooBody, response: oooResponse, status: 201, errors: [...writeErrors] },
    },
    "/api/v1/ooo/{id}": {
      patch: { summary: "Change an out-of-office entry", scope: "schedules:write", params: idParams, body: patchOooBody, response: oooResponse, errors: [...writeErrors] },
      delete: { summary: "Delete an out-of-office entry", scope: "schedules:write", params: idParams, response: z.null(), errors: [...writeErrors] },
    },
    "/api/v1/me/booking-limits": {
      get: { summary: "Get your booking limits", scope: "schedules:read", response: bookingLimitsBody, errors: ["unauthorized", "forbidden", "rate_limited"] },
      put: { summary: "Set your booking limits", scope: "schedules:write", body: bookingLimitsBody, response: bookingLimitsBody, errors: ["unauthorized", "forbidden", "validation_failed", "rate_limited"] },
    },
  },
};
