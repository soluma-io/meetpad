import { z } from "zod";
import { reserveInput, slotsQuery } from "@/features/api/server/slots";
import type { OpenApiFragment } from "@/lib/api/openapi";

/** `/api/v1/slots/**` (API-009). */

const slotsResponse = z.object({
  slots: z.array(z.object({ start: z.iso.datetime(), end: z.iso.datetime(), seats: z.number().int().optional() })),
  excluded: z
    .array(
      z.object({
        start: z.iso.datetime(),
        reason: z.enum(["min_notice", "beyond_horizon", "outside_working_hours", "date_override", "ooo", "booking_conflict", "external_calendar_busy", "buffer", "slot_held", "limit_reached", "seats_full", "not_first_slot"]),
      }),
    )
    .optional(),
});

const reservationResponse = z.object({ reservationUid: z.string(), expiresAt: z.iso.datetime() });

export const fragment: OpenApiFragment = {
  tag: "Slots",
  paths: {
    "/api/v1/slots": {
      get: {
        summary: "List the open times of an event type you can book",
        scope: "slots:read",
        query: slotsQuery,
        response: slotsResponse,
        errors: ["unauthorized", "forbidden", "booking_paused", "validation_failed", "not_found", "rate_limited"],
      },
    },
    "/api/v1/slots/reservations": {
      post: {
        summary: "Hold a slot of a personal event type for five minutes",
        scope: "bookings:create",
        body: reserveInput,
        response: reservationResponse,
        status: 201,
        errors: ["unauthorized", "forbidden", "booking_paused", "validation_failed", "not_found", "slot_unavailable", "rate_limited"],
      },
    },
    "/api/v1/slots/reservations/{uid}": {
      delete: {
        summary: "Release a held slot",
        scope: "bookings:create",
        params: z.object({ uid: z.string() }),
        response: z.null(),
        errors: ["unauthorized", "forbidden", "not_found", "rate_limited"],
      },
    },
  },
};
