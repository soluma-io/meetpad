import type { Database } from "@/db/client";
import { apiBookingTarget } from "@/features/api/server/booking-create";
import { externalBusyFor } from "@/features/calendars/server/runtime";
import { HOST_PAUSED } from "@/features/hosted/server/pause";
import type { Cipher } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import type { enqueue } from "@/lib/jobs/enqueue";
import { LocationChoiceError, resolveLocation } from "../location";
import { answersSchema } from "../responses";
import { queueCreatedEffects } from "./after-create";
import { BookingFailure } from "./core";
import { type BookerInput, createBooking } from "./create";
import { sessionActor } from "@/features/teams/server/actor";

export type HostBookingInput = {
  eventTypeId: string;
  start: number;
  durationMin: number;
  attendee: BookerInput;
  guests: string[];
  notes?: string;
  locationIndex?: number;
  phone?: string;
  responses: Record<string, unknown>;
  anyTime: boolean;
};

export type HostBookingResult = { ok: true; uid: string } | { ok: false; message: string; fieldErrors?: Record<string, string> };

const NOT_FOUND = "No such event type of yours.";

const BLOCKED_GUEST = "A guest's email address can't be used to book here.";

const MESSAGES: Partial<Record<BookingFailure["code"], string>> = {
  SLOT_UNAVAILABLE: "That time is not available.",
  BOOKER_LIMIT: "This attendee already holds the most upcoming bookings this event type allows.",
  EMAIL_DOMAIN: "Bookings from this email address are not accepted for this event.",
  // ADM-015: the server's blocklist applies to hosts too; the wording does not name it.
  BLOCKED: "This email address can't be used to book here.",
  INVALID_DURATION: "That duration isn't offered by this event type.",
  TOO_MANY_GUESTS: "Too many guests for this event type.",
  NO_SCHEDULE: "The host has no availability set up.",
  DUPLICATE: "This booking was already submitted.",
  NOT_FOUND,
  PAUSED: HOST_PAUSED,
};

/**
 * A host books a meeting for an attendee from the dashboard (BKG-017): their own event type, or a
 * team type they host or administer. With `anyTime` the booking may fall outside their availability.
 * The attendee gets the usual confirmation and manage link.
 */
export async function hostCreateBooking(
  db: Database,
  actor: { id: string; role?: string | null },
  input: HostBookingInput,
  deps: { cipher: Cipher; enqueue: typeof enqueue; now: number },
): Promise<HostBookingResult> {
  const target = await apiBookingTarget(db, sessionActor(actor), input.eventTypeId);
  if (!target) return { ok: false, message: NOT_FOUND };
  const { eventType: et, host, hosts } = target;
  const answers = answersSchema(et.questions).safeParse(input.responses);
  if (!answers.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of answers.error.issues) fieldErrors[`responses.${issue.path.join(".")}`] ??= issue.message;
    return { ok: false, message: "Please check the form.", fieldErrors };
  }
  let booker = input.attendee;
  if (et.splitName) {
    if (!booker.firstName || !booker.lastName) return { ok: false, message: "Please check the form.", fieldErrors: { attendee: "First and last name are required" } };
    booker = { ...booker, name: `${booker.firstName} ${booker.lastName}` };
  }
  let location;
  try {
    location = resolveLocation(et.locations, { index: input.locationIndex, phone: input.phone }, { jitsiBaseUrl: getEnv().JITSI_BASE_URL, eventSlug: et.slug });
  } catch (error) {
    if (!(error instanceof LocationChoiceError)) throw error;
    return { ok: false, message: error.field === "phone" ? "A phone number is required for this location." : "Please choose a location." };
  }
  try {
    const created = await createBooking(db, {
      host,
      eventType: et,
      start: input.start,
      durationMin: input.durationMin,
      booker: { ...booker, phone: location?.kind === "phone_attendee" ? input.phone : undefined },
      guests: input.guests.filter((g) => g !== booker.email),
      notes: input.notes,
      location,
      now: deps.now,
      externalBusy: externalBusyFor(host, et.id),
      ...(hosts && {
        hosts,
        hostsLabel: target.displayName,
        externalBusyFor: (hostId: string) => externalBusyFor(hosts.find((h) => h.host.id === hostId)!.host, et.id),
      }),
      responses: answers.data,
      source: "web",
      actor: { userId: actor.id },
      ...(input.anyTime && { anyTime: { actor: sessionActor(actor) } }),
      onCommit: (tx, result) => queueCreatedEffects(tx, result, { cipher: deps.cipher, enqueue: deps.enqueue }),
    });
    return { ok: true, uid: created.booking.uid };
  } catch (error) {
    if (!(error instanceof BookingFailure)) throw error;
    const message = error.code === "BLOCKED" && error.detail === "guest" ? BLOCKED_GUEST : MESSAGES[error.code];
    return { ok: false, message: message ?? "This booking could not be created." };
  }
}
