import { formatDateTimeRange, prefers12Hour } from "@/lib/format";
import { buildIcs, buildIcsCalendar, type IcsEvent } from "@/lib/ics";
import type { EmailRequest } from "@/lib/jobs/queues";
import { serverIcalUidDomain } from "@/lib/tenant/ical-uid";
import { hostBookingUrl } from "../booking-link";
import { paidMoney } from "../payment-view";
import type { AttendeeRow, BookingDetails, BookingRow } from "./service";

/**
 * Booking emails (NTF-002/003/004): one per participant, each in the recipient's own time zone,
 * locale and clock (I18N-001). Only the booker gets the tokenized manage link; guests get the
 * read-only page (BKG-011); the host is pointed at the dashboard.
 */
export type BookingEmailEvent =
  | {
      kind: "scheduled";
      details: BookingDetails;
      token: string;
      rescheduled: boolean;
      accepted?: boolean;
      /** A new host took over (TEAM-002). */
      reassigned?: boolean;
      /** Seated events: only this seat (and the host) is emailed (EVT-012). */
      seat?: AttendeeRow;
      /** Recurring series (EVT-013); `details` is the first occurrence. */
      series?: readonly BookingRow[];
      /**
       * The organizer's own destination calendar already holds this booking (the sync wrote it), so
       * their mail carries no invitation: Exchange would add a second, tentative copy.
       */
      hostCalendarSynced?: boolean;
    }
  | {
      kind: "requested";
      details: BookingDetails;
      token: string;
      decision?: { acceptUrl: string; rejectUrl: string };
      series?: readonly BookingRow[];
    }
  | { kind: "rejected"; details: BookingDetails; rebookUrl?: string }
  /**
   * The location or the guest list changed, time and uid kept (BKG-016). Guests just added get the
   * normal confirmation; everyone else an update carrying a REQUEST at the new sequence.
   */
  | { kind: "updated"; details: BookingDetails; change: "location" | "guests"; addedAttendeeIds: string[]; hostCalendarSynced: boolean }
  /** The previous host of a reassigned booking: told it was handed over, and its invitation withdrawn (TEAM-011). */
  | {
      kind: "reassigned_away";
      details: BookingDetails;
      previousHost: { name: string; email: string; timeZone: string; locale: string; timeFormat: number };
    }
  | {
      kind: "cancelled";
      details: BookingDetails;
      rebookUrl?: string;
      skipHost?: boolean;
      seat?: AttendeeRow;
      /**
       * Why `seat` gave up their seat (EVT-012). The booking goes on and keeps no reason of its
       * own, so it travels here; otherwise the booking's cancellation reason is used.
       */
      reason?: string;
      /** As for `scheduled`: the sync deletes the organizer's calendar event, so no CANCEL is mailed. */
      hostCalendarSynced?: boolean;
    };

export const bookingLocation = (b: BookingDetails["booking"]) => b.locationValue ?? undefined;

export function manageUrl(appUrl: string, uid: string, token?: string): string {
  return `${appUrl}/booking/${encodeURIComponent(uid)}${token ? `?token=${encodeURIComponent(token)}` : ""}`;
}

/**
 * Notes a viewer may read: never for guests; on seated events only the viewer's own seat notes
 * (the shared booking row has none). The host (no viewer) sees the booking's notes.
 */
function privateNotes(details: BookingDetails, row: BookingRow, viewer?: AttendeeRow): string | null {
  if (viewer?.isGuest) return null;
  if (details.eventType.seatsPerSlot !== null) return viewer?.notes ?? null;
  return row.notes;
}

/**
 * The event type's mail and calendar settings: where the booker's replies go, whether the
 * organizer's address is hidden (EVT-023), and whether calendar events leave out the booker's
 * notes. All optional, so details loaded without them keep the defaults.
 */
export type EventTypeMailSettings = { hideOrganizerEmail?: boolean; replyToEmail?: string | null; hideCalendarNotes?: boolean };

export const mailSettings = (details: Pick<BookingDetails, "eventType">): EventTypeMailSettings => details.eventType;

/** Attendees a given viewer may see: seated events hide other seats unless allowed (EVT-012). */
function visibleAttendees(details: BookingDetails, viewer?: AttendeeRow): AttendeeRow[] {
  const seated = details.eventType.seatsPerSlot !== null;
  if (!seated || details.eventType.seatsShowAttendees || !viewer) return details.attendees;
  return details.attendees.filter((a) => a.id === viewer.id);
}

/**
 * `appUrl` is the base of the event's link: the organization's origin (ADR-0023). The UID keeps
 * the server's domain whatever the organization's host (`serverIcalUidDomain`).
 */
function icsEvent(details: BookingDetails, row: BookingRow, appUrl: string, now: number, options: { anonymous?: boolean; viewer?: AttendeeRow } = {}): IcsEvent {
  const hostname = new URL(appUrl).hostname;
  return {
    uid: `${row.icalUid}@${serverIcalUidDomain(appUrl)}`,
    sequence: row.sequence,
    start: row.startAt.getTime(),
    end: row.endAt.getTime(),
    stamp: now,
    summary: row.title,
    // The booker's notes stay in the emails and the booking page, not in calendars, when the event type says so.
    description: (mailSettings(details).hideCalendarNotes ? null : privateNotes(details, row, options.viewer)) ?? undefined,
    location: bookingLocation(row),
    url: manageUrl(appUrl, row.uid),
    organizer: { name: details.host.name, email: options.anonymous ? `no-reply@${hostname}` : details.host.email },
    attendees: [
      ...visibleAttendees(details, options.viewer).map((a) => ({ name: a.name, email: a.email })),
      // Collective co-hosts attend too (TEAM-004); hidden from anonymous downloads.
      ...(options.anonymous ? [] : coHosts(details).map((h) => ({ name: h.name, email: h.email }))),
    ],
  };
}

/** Hosts besides the organizer (collective bookings, TEAM-004). */
export const coHosts = (details: BookingDetails) => (details.hosts ?? []).filter((h) => h.id !== details.host.id);

/**
 * iCalendar for a booking. `anonymous` hides the host's email (tokenless downloads, BKG-011):
 * the organizer becomes a no-reply address on this instance's domain.
 */
export function bookingIcs(
  details: BookingDetails,
  method: "REQUEST" | "CANCEL",
  appUrl: string,
  now: number,
  options: { anonymous?: boolean; viewer?: AttendeeRow } = {},
): string {
  return buildIcs({ ...icsEvent(details, details.booking, appUrl, now, options), method });
}

/** Answers as label/value pairs, in question order (EVT-009). */
export function answerList(details: BookingDetails, responses?: BookingRow["responses"] | null): { label: string; value: string }[] {
  const values = responses ?? details.booking.responses;
  return details.eventType.questions
    .filter((q) => values[q.key] !== undefined && values[q.key] !== "")
    .map((q) => {
      const v = values[q.key];
      return { label: q.label, value: Array.isArray(v) ? v.join(", ") : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v) };
    });
}

type Recipient = { to: string; guest: boolean; audience: "attendee" | "host"; organizer?: boolean; timeZone: string; locale: string; hour12: boolean; link: string; viewer?: AttendeeRow };

/**
 * Reply-To for a booking email (Soluma): mail goes out from a no-reply sender, so a reply goes to
 * the other party: the host for the invitee and their guests, the booker for every host. Not set
 * when it would point back at the recipient.
 *
 * An event type's own reply-to address replaces the host's on attendee mail. It is the owner's
 * chosen address, so it applies even when the organizer's address is hidden (EVT-023): hiding is
 * about the host's own address. Mail to the hosts still replies to the booker.
 */
export function replyToFor(
  audience: "attendee" | "host",
  to: string,
  host: { email: string },
  booker?: { email: string },
  settings: EventTypeMailSettings = {},
): { replyTo?: string } {
  // EVT-023: attendees never learn the organizer's address from a reply path.
  const forAttendee = settings.replyToEmail || (settings.hideOrganizerEmail ? undefined : host.email);
  const other = audience === "attendee" ? forAttendee : booker?.email;
  return other && other.toLowerCase() !== to.toLowerCase() ? { replyTo: other } : {};
}

/** Plain-text body of an update, in the recipient's own zone and clock. */
function updateBody(event: Extract<BookingEmailEvent, { kind: "updated" }>, r: Recipient): string {
  const b = event.details.booking;
  const when = formatDateTimeRange(b.startAt.getTime(), b.endAt.getTime(), { locale: r.locale, timeZone: r.timeZone, hour12: r.hour12 });
  const what = event.change === "location" ? "The location of this booking changed." : "Guests were added to this booking.";
  return [what, "", b.title, when, `Where: ${bookingLocation(b) ?? "to be announced"}`, "", "The attached invitation replaces the earlier one."].join("\n");
}

function recipients(event: BookingEmailEvent, appUrl: string): Recipient[] {
  const { attendees, host, booking: b } = event.details;
  if (event.kind === "reassigned_away") {
    const h = event.previousHost;
    return [{ to: h.email, guest: false, audience: "host", organizer: true, timeZone: h.timeZone, locale: h.locale, hour12: h.timeFormat === 12, link: hostBookingUrl(appUrl, b.uid) }];
  }
  const only = "seat" in event && event.seat ? [event.seat] : attendees;
  const token = event.kind === "scheduled" || event.kind === "requested" ? event.token : undefined;
  const people = only.map(
    (a): Recipient => ({
      to: a.email,
      guest: a.isGuest,
      audience: "attendee",
      timeZone: a.timeZone,
      locale: a.locale,
      hour12: prefers12Hour(a.locale),
      link: manageUrl(appUrl, b.uid, a.isGuest ? undefined : token),
      viewer: a,
    }),
  );
  if (event.kind === "rejected" || (event.kind === "cancelled" && event.skipHost)) return people;
  // Every host is told, each in their own settings: the organizer and collective co-hosts.
  return [
    ...people,
    ...[host, ...coHosts(event.details)].map(
      (h): Recipient => ({ to: h.email, guest: false, audience: "host", organizer: h.id === host.id, timeZone: h.timeZone, locale: h.locale, hour12: h.timeFormat === 12, link: hostBookingUrl(appUrl, b.uid) }),
    ),
  ];
}

export function buildBookingEmails(event: BookingEmailEvent, appUrl: string, now: number): EmailRequest[] {
  const { booking: b, attendees } = event.details;
  const booker = ("seat" in event && event.seat) || attendees.find((a) => !a.isGuest) || attendees[0];
  const series = "series" in event ? event.series : undefined;
  const common = {
    title: b.title,
    start: b.startAt.getTime(),
    end: b.endAt.getTime(),
    hostName: event.details.host.name,
    attendeeName: booker.name,
    attendeeEmail: booker.email,
    bookingUid: b.uid,
    ...(bookingLocation(b) && { location: bookingLocation(b) }),
    ...(series && { occurrences: series.map((o) => ({ start: o.startAt.getTime(), end: o.endAt.getTime() })) }),
  };
  const answers = answerList(event.details, "seat" in event && event.seat ? event.seat.responses : undefined);
  /** Seat cancellation while the booking itself goes on (EVT-012). */
  const seatOnly = event.kind === "cancelled" && Boolean(event.seat) && b.status !== "cancelled";
  /** PAY-004/005: money that came in; for a cancellation the refund is already decided on it. */
  const money = paidMoney(event.details.payment);

  return recipients(event, appUrl).map((r): EmailRequest => {
    const view = { ...common, audience: r.audience, timeZone: r.timeZone, locale: r.locale, hour12: r.hour12 };
    const hide = Boolean(event.details.eventType.hideOrganizerEmail);
    const reply = replyToFor(r.audience, r.to, event.details.host, booker, mailSettings(event.details));
    const viewer = r.audience === "attendee" ? r.viewer : undefined;
    // EVT-023: the attendee's invitation names this instance's no-reply organizer.
    const anonymous = hide && r.audience === "attendee";
    // The booker's notes and answers go to the host and the booker only, never to guests.
    const notes = privateNotes(event.details, b, viewer ?? ("seat" in event ? event.seat : undefined));
    const privateBits = r.guest ? {} : { ...(notes && { notes }), ...(answers.length && { answers }) };
    // The booker and the hosts see what was paid and what goes back; guests paid nothing.
    const paidBits = money && !r.guest ? { payment: { amount: money.amount, currency: money.currency } } : {};
    // Only the organizer's calendar is written by the sync; co-hosts still need the invitation.
    const inHostCalendar = Boolean(r.organizer && "hostCalendarSynced" in event && event.hostCalendarSynced);
    switch (event.kind) {
      case "scheduled": {
        const ics = series
          ? { method: "PUBLISH" as const, content: buildIcsCalendar(series.map((o) => icsEvent(event.details, o, appUrl, now, { viewer, anonymous })), "PUBLISH") }
          : { method: "REQUEST" as const, content: bookingIcs(event.details, "REQUEST", appUrl, now, { viewer, anonymous }) };
        return {
          to: r.to,
          ...reply,
          template: "booking-scheduled",
          props: {
            ...view,
            ...(!inHostCalendar && { ics }),
            rescheduled: event.rescheduled,
            ...(event.accepted && { accepted: true }),
            ...(event.reassigned && { reassigned: true }),
            manageUrl: r.link,
            ...privateBits,
            ...paidBits,
          },
        };
      }
      case "updated": {
        const invitation = { method: "REQUEST" as const, content: bookingIcs(event.details, "REQUEST", appUrl, now, { viewer, anonymous }) };
        // A guest added by this change is new to the booking: the normal confirmation (BKG-016).
        if (viewer && event.addedAttendeeIds.includes(viewer.id)) {
          return { to: r.to, ...reply, template: "booking-scheduled", props: { ...view, ics: invitation, rescheduled: false, manageUrl: r.link, ...privateBits } };
        }
        // The update has no template of its own (templates are not ours to edit): the plain-text `workflow` one carries it.
        return {
          to: r.to,
          ...reply,
          template: "workflow",
          props: { subject: `Updated: ${b.title}`.slice(0, 200), body: updateBody(event, r), bookingUrl: r.link, ...(!inHostCalendar && { ics: invitation }) },
        };
      }
      case "requested":
        return {
          to: r.to,
          ...reply,
          template: "booking-requested",
          props: { ...view, manageUrl: r.link, ...privateBits, ...paidBits, ...(r.audience === "host" && event.decision) },
        };
      case "rejected":
        return {
          to: r.to,
          ...reply,
          template: "booking-rejected",
          props: {
            ...view,
            ...(b.rejectionReason && { reason: b.rejectionReason }),
            ...(event.rebookUrl && { rebookUrl: event.rebookUrl }),
            ...(money && !r.guest && { refund: money }),
          },
        };
      case "reassigned_away":
        return {
          to: r.to,
          ...reply,
          template: "booking-cancelled",
          props: {
            ...view,
            ics: { method: "CANCEL" as const, content: bookingIcs(event.details, "CANCEL", appUrl, now) },
            cancelledBy: "system" as const,
            handedOverTo: event.details.host.name,
            // English fallback for readers that predate handedOverTo; the template prefers handedOverTo.
            reason: `Handed over to ${event.details.host.name}.`,
          },
        };
      case "cancelled":
        return {
          to: r.to,
          ...reply,
          template: "booking-cancelled",
          props: {
            ...view,
            // A single seat leaving must not cancel the host's (still running) event.
            ...(!(seatOnly && r.audience === "host") && !inHostCalendar && { ics: { method: "CANCEL" as const, content: bookingIcs(event.details, "CANCEL", appUrl, now, { viewer, anonymous }) } }),
            cancelledBy: b.cancelledBy ?? (event.seat ? "attendee" : "system"),
            ...((event.reason || b.cancellationReason) && { reason: event.reason || b.cancellationReason! }),
            ...(r.audience === "attendee" && event.rebookUrl && { rebookUrl: event.rebookUrl }),
            // A seat leaving a booking that goes on refunds nothing of the booking's payment.
            ...(money && !r.guest && !seatOnly && { refund: money }),
          },
        };
    }
  });
}
