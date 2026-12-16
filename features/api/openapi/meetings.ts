import { z } from "zod";
import { createMeetingInput, MEETING_KINDS, updateMeetingInput } from "@/features/api/server/meetings";
import type { OpenApiFragment } from "@/lib/api/openapi";

/** `/api/v1/meetings/**` (INT-018). Request schemas are the service's own; responses are described here. */

export const meetingResponse = z.object({
  id: z.string().describe("The video service's room id, also the id in API paths"),
  url: z.string(),
  kind: z.enum(MEETING_KINDS).describe("The video service: the own meeting server, the person's Zoom, or Jitsi"),
  label: z.string().describe("The video service by name, as people see it"),
  title: z.string(),
  start: z.iso.datetime(),
  end: z.iso.datetime(),
  createdAt: z.iso.datetime(),
});

const idParams = z.object({ id: z.string() });

export const fragment: OpenApiFragment = {
  tag: "Meetings",
  paths: {
    "/api/v1/meetings": {
      get: { summary: "List meeting rooms", scope: "meetings:write", response: z.array(meetingResponse), errors: ["unauthorized", "forbidden", "rate_limited"] },
      post: {
        summary: "Create a meeting room",
        scope: "meetings:write",
        body: createMeetingInput,
        response: meetingResponse,
        status: 201,
        errors: ["unauthorized", "forbidden", "validation_failed", "not_configured", "integration_error", "rate_limited"],
      },
    },
    "/api/v1/meetings/{id}": {
      get: { summary: "Get a meeting room", scope: "meetings:write", params: idParams, response: meetingResponse, errors: ["unauthorized", "forbidden", "not_found", "rate_limited"] },
      patch: {
        summary: "Update a meeting room",
        scope: "meetings:write",
        params: idParams,
        body: updateMeetingInput,
        response: meetingResponse,
        errors: ["unauthorized", "forbidden", "validation_failed", "not_found", "not_configured", "integration_error", "rate_limited"],
      },
      delete: {
        summary: "Cancel a meeting room",
        scope: "meetings:write",
        params: idParams,
        response: z.object({ cancelled: z.literal(true) }),
        errors: ["unauthorized", "forbidden", "not_found", "not_configured", "integration_error", "rate_limited"],
      },
    },
  },
};
