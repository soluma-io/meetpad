import { bookingUpdateText, type BookingUpdate } from "@/lib/email/booking-update";
import { prefers12Hour } from "@/lib/format";
import { translator, yesNo } from "@/lib/i18n/translator";
import { buildIcs, buildIcsCalendar, type IcsEvent } from "@/lib/ics";
import type { EmailRequest } from "@/lib/jobs/queues";
import { serverIcalUidDomain } from "@/lib/tenant/ical-uid";
import { hostBookingUrl } from "../booking-link";
import { paidMoney } from "../payment-view";
import type { AttendeeRow, BookingDetails, BookingRow } from "./service";
import { mailWording, reasonFor, titleFor } from "./wording";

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
 * the server's domain whatever the organization's host (`serverIcalUidDomain`). `locale`: the
 * reader's, for the app's own title; without it the stored one.
 */
type IcsOptions = { anonymous?: boolean; viewer?: AttendeeRow; locale?: string };

function icsEvent(details: BookingDetails, row: BookingRow, appUrl: string, now: number, options: IcsOptions = {}): IcsEvent {
  const hostname = new URL(appUrl).hostname;
  return {
    uid: `${row.icalUid}@${serverIcalUidDomain(appUrl)}`,
    sequence: row.sequence,
    start: row.startAt.getTime(),
    end: row.endAt.getTime(),
    stamp: now,
    summary: options.locale === undefined ? row.title : titleFor(row, options.locale),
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
  options: IcsOptions = {},
): string {
  return buildIcs({ ...icsEvent(details, details.booking, appUrl, now, options), method });
}

/**
 * Answers as label/value pairs, in question order (EVT-009). A yes/no answer is `checked`, for the
 * reader's language; its `value` is the English word, for a mail worker older than 0.54.6.
 */
export function answerList(details: BookingDetails, responses?: BookingRow["responses"] | null): { label: string; value: string; checked?: boolean }[] {
  const values = responses ?? details.booking.responses;
  return details.eventType.questions
    .filter((q) => values[q.key] !== undefined && values[q.key] !== "")
    .map((q) => {
      const v = values[q.key];
      if (typeof v === "boolean") return { label: q.label, value: yesNo("en", v), checked: v };
      return { label: q.label, value: Array.isArray(v) ? v.join(", ") : String(v) };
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

/** What a booking-changed mail says, for the worker to word in the reader's language (BKG-016). */
function bookingUpdate(event: Extract<BookingEmailEvent, { kind: "updated" }>, r: Recipient): BookingUpdate {
  const b = event.details.booking;
  const where = bookingLocation(b);
  const wording = mailWording(b);
  return {
    change: event.change,
    title: titleFor(b, r.locale),
    start: b.startAt.getTime(),
    end: b.endAt.getTime(),
    timeZone: r.timeZone,
    hour12: r.hour12,
    ...(where && { location: where }),
    ...(wording && { wording }),
  };
}

/** English words for a worker older than 0.54.6, which can't word a mail itself (it drops new props). */
const english = () => translator("en", "email");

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

  /** A seat's own reason (EVT-012) is theirs, as typed; otherwise the booking's, which may be the app's own. */
  const ownReason = event.kind === "cancelled" && !event.reason;
  const wording = mailWording(b, { reason: ownReason });

  return recipients(event, appUrl).map((r): EmailRequest => {
    // The app's own words in the reader's language; `wording` lets the worker word them in the language it writes in.
    const view = { ...common, title: titleFor(b, r.locale), audience: r.audience, timeZone: r.timeZone, locale: r.locale, hour12: r.hour12, ...(wording && { wording }) };
    const hide = Boolean(event.details.eventType.hideOrganizerEmail);
    const reply = replyToFor(r.audience, r.to, event.details.host, booker, mailSettings(event.details));
    const viewer = r.audience === "attendee" ? r.viewer : undefined;
    // Each invitation is the reader's own: their view of the booking, its title in their language.
    const reader = { viewer, locale: r.locale };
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
          ? { method: "PUBLISH" as const, content: buildIcsCalendar(series.map((o) => icsEvent(event.details, o, appUrl, now, { ...reader, anonymous })), "PUBLISH") }
          : { method: "REQUEST" as const, content: bookingIcs(event.details, "REQUEST", appUrl, now, { ...reader, anonymous }) };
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
        const invitation = { method: "REQUEST" as const, content: bookingIcs(event.details, "REQUEST", appUrl, now, { ...reader, anonymous }) };
        // A guest added by this change is new to the booking: the normal confirmation (BKG-016).
        if (viewer && event.addedAttendeeIds.includes(viewer.id)) {
          return { to: r.to, ...reply, template: "booking-scheduled", props: { ...view, ics: invitation, rescheduled: false, manageUrl: r.link, ...privateBits } };
        }
        // The plain-text `workflow` template carries the update; the worker words `update` in the reader's
        // language, and an older worker sends `subject` and `body`, the same words in English.
        const update = bookingUpdate(event, r);
        return {
          to: r.to,
          ...reply,
          template: "workflow",
          props: {
            // The stored English title with the English words.
            ...bookingUpdateText(english(), { ...update, title: b.title }, { locale: r.locale, invitation: !inHostCalendar }),
            bookingUrl: r.link,
            ...(!inHostCalendar && { ics: invitation }),
            locale: r.locale,
            update,
          },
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
            ics: { method: "CANCEL" as const, content: bookingIcs(event.details, "CANCEL", appUrl, now, { locale: r.locale }) },
            cancelledBy: "system" as const,
            handedOverTo: event.details.host.name,
            // English fallback for readers that predate handedOverTo; the template prefers handedOverTo.
            reason: english()("reassigned.handedOverTo", { name: event.details.host.name }),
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
            ...(!(seatOnly && r.audience === "host") && !inHostCalendar && { ics: { method: "CANCEL" as const, content: bookingIcs(event.details, "CANCEL", appUrl, now, { ...reader, anonymous }) } }),
            cancelledBy: b.cancelledBy ?? (event.seat ? "attendee" : "system"),
            ...((event.reason || b.cancellationReason) && { reason: event.reason || reasonFor(b, r.locale)! }),
            ...(r.audience === "attendee" && event.rebookUrl && { rebookUrl: event.rebookUrl }),
            // A seat leaving a booking that goes on refunds nothing of the booking's payment.
            ...(money && !r.guest && !seatOnly && { refund: money }),
          },
        };
    }
  });
}
