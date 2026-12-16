import { z } from "zod";
import { messageInput, noShowInput, reasonInput, reassignInput } from "@/features/api/server/booking-actions";
import { apiCreateInput, apiRescheduleInput } from "@/features/api/server/booking-create";
import { BOOKING_STATUSES, bookingListQuery } from "@/features/api/server/bookings";
import { teamBookingQuery } from "@/features/bookings/server/team-list";
import { PAYMENT_STATUSES } from "@/features/payments/host-view";
import type { OpenApiFragment } from "@/lib/api/openapi";

/** `/api/v1/bookings/**` (API-009, API-011) and the team bookings list. */

const location = z.object({ kind: z.string(), label: z.string(), value: z.string().nullable() }).nullable();
const slotRef = z.object({ uid: z.string(), start: z.iso.datetime(), end: z.iso.datetime() });

/** What `serializeBooking` returns; `bookings.test.ts` parses a real one with it. */
export const apiBookingResponse = z.object({
  uid: z.string(),
  calendarUid: z
    .string()
    .describe("The iCalendar UID of the booking's event in the host's Google and CalDAV calendars and in its .ics files, to match the two (a Microsoft 365 calendar gives the event its own UID). A booking moved to another time keeps it, so the booking it replaced (`rescheduled`, cancelled) has the same one"),
  title: z.string(),
  status: z.enum(BOOKING_STATUSES),
  start: z.iso.datetime(),
  end: z.iso.datetime(),
  timeZone: z.string(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  eventType: z.object({ id: z.string(), title: z.string() }),
  team: z.object({ name: z.string() }).nullable(),
  location,
  joinUrl: z.string().nullable(),
  attendees: z.array(z.object({ name: z.string(), email: z.string(), timeZone: z.string(), isGuest: z.boolean(), noShow: z.boolean() })),
  notes: z.string().nullable(),
  answers: z.array(z.object({ label: z.string(), value: z.string() })),
  rescheduled: z.boolean(),
  rescheduledFrom: slotRef.nullable(),
  rescheduleRequested: z.boolean(),
  rescheduleRequest: z.object({ at: z.iso.datetime(), message: z.string().nullable() }).nullable(),
  hostNoShow: z.boolean(),
  actions: z.object({ confirm: z.boolean(), reject: z.boolean(), cancel: z.boolean(), requestReschedule: z.boolean(), noShow: z.boolean() }),
  cancellation: z.object({ by: z.string().nullable(), reason: z.string().nullable() }).nullable(),
  rejectionReason: z.string().nullable(),
  payment: z
    .object({
      amount: z.number().int().describe("In the currency's minor units (cents)"),
      currency: z.string().describe("ISO 4217 code"),
      status: z.enum(PAYMENT_STATUSES),
      refundedAmount: z.number().int().describe("Refunded or being refunded, in minor units"),
      expectedAmount: z
        .number()
        .int()
        .nullable()
        .describe("The price, when Stripe charged another amount or currency (`amount` and `currency` then hold what was charged); null otherwise"),
      expectedCurrency: z.string().nullable().describe("The price's currency, set with `expectedAmount`"),
      reviewedAt: z.iso.datetime().nullable().describe("When the host or an administrator marked that charge as checked; null until then"),
    })
    .nullable()
    .describe("Paid event types: the booking's payment; null when nothing was charged"),
  links: z.object({ dashboard: z.string(), page: z.string() }),
});

const uidParams = z.object({ uid: z.string() });
const decide = ["unauthorized", "forbidden", "validation_failed", "not_found", "conflict", "rate_limited"] as const;

export const fragment: OpenApiFragment = {
  tag: "Bookings",
  paths: {
    "/api/v1/bookings": {
      get: { summary: "List your bookings", scope: "bookings:read", query: bookingListQuery, response: z.array(apiBookingResponse), list: true, errors: ["unauthorized", "forbidden", "validation_failed", "rate_limited"] },
      post: {
        summary: "Create a booking",
        scope: "bookings:create",
        body: apiCreateInput,
        response: apiBookingResponse,
        status: 201,
        idempotent: "required",
        errors: ["unauthorized", "forbidden", "booking_paused", "validation_failed", "not_found", "slot_unavailable", "idempotency_conflict", "rate_limited"],
      },
    },
    "/api/v1/bookings/{uid}": {
      get: { summary: "Get a booking", scope: "bookings:read", params: uidParams, response: apiBookingResponse, errors: ["unauthorized", "forbidden", "not_found", "rate_limited"] },
    },
    "/api/v1/bookings/{uid}/reschedule": {
      post: {
        summary: "Reschedule a booking",
        scope: "bookings:create",
        params: uidParams,
        body: apiRescheduleInput,
        response: apiBookingResponse,
        status: 201,
        idempotent: "optional",
        errors: ["unauthorized", "forbidden", "booking_paused", "validation_failed", "not_found", "conflict", "slot_unavailable", "idempotency_conflict", "rate_limited"],
      },
    },
    "/api/v1/bookings/{uid}/cancel": {
      post: { summary: "Cancel a booking", scope: "bookings:write", params: uidParams, body: reasonInput, response: apiBookingResponse, errors: [...decide] },
    },
    "/api/v1/bookings/{uid}/confirm": {
      post: { summary: "Confirm a booking request", scope: "bookings:write", params: uidParams, body: reasonInput, response: apiBookingResponse, errors: [...decide] },
    },
    "/api/v1/bookings/{uid}/reject": {
      post: { summary: "Reject a booking request", scope: "bookings:write", params: uidParams, body: reasonInput, response: apiBookingResponse, errors: [...decide] },
    },
    "/api/v1/bookings/{uid}/reschedule-request": {
      post: { summary: "Ask the attendee for a new time", scope: "bookings:write", params: uidParams, body: messageInput, response: apiBookingResponse, errors: [...decide, "booking_paused"] },
    },
    "/api/v1/bookings/{uid}/no-show": {
      post: { summary: "Mark a no-show", scope: "bookings:write", params: uidParams, body: noShowInput, response: apiBookingResponse, errors: [...decide] },
    },
    "/api/v1/bookings/{uid}/reassign": {
      post: { summary: "Reassign a round-robin booking", scope: "bookings:write", params: uidParams, body: reassignInput, response: apiBookingResponse, errors: [...decide] },
    },
    "/api/v1/teams/{id}/bookings": {
      get: {
        summary: "List a team's bookings",
        scope: "teams:read",
        params: z.object({ id: z.string() }),
        query: teamBookingQuery,
        response: z.array(apiBookingResponse),
        list: true,
        errors: ["unauthorized", "forbidden", "validation_failed", "not_found", "rate_limited"],
      },
    },
  },
};
