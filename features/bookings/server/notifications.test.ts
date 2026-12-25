import { describe, expect, it, vi } from "vitest";
import { renderEmail } from "@/lib/email/templates";
import { formatDateTimeRange } from "@/lib/format";
import { emailContent } from "@/lib/jobs/queues";
import { bookingIcs, buildBookingEmails } from "./notifications";
import type { BookingDetails } from "./service";

const details = (patch: Partial<BookingDetails["booking"]> = {}): BookingDetails => ({
  payment: null,
  booking: {
    id: "b1",
    organizationId: "default",
    uid: "UID123",
    manageTokenHash: "x",
    icalUid: "ICAL1",
    sequence: 0,
    eventTypeId: "et1",
    organizerId: "h1",
    status: "accepted",
    title: "Intro between Ada and Grace",
    wording: null,
    startAt: new Date("2026-10-05T09:00:00Z"),
    endAt: new Date("2026-10-05T09:30:00Z"),
    bufferBeforeMinutes: 0,
    bufferAfterMinutes: 0,
    timeZone: "America/New_York",
    locationKind: "link",
    locationValue: "https://meet.example.com/x",
    notes: "Agenda",
    rescheduledFromId: null,
    assignmentReason: null,
    manageTokenSealed: null,
    routingFormResponseId: null,
    rescheduled: false,
    rescheduleRequestedAt: null,
    rescheduleRequestMessage: null,
    cancellationReason: null,
    cancelledBy: null,
    cancelledAt: null,
    idempotencyKey: null,
    source: "web",
    responses: {},
    utm: null,
    recurringSeriesId: null,
    hostNoShow: false,
    decidedAt: null,
    rejectionReason: null,
    pendingTokenSealed: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...patch,
  },
  attendees: [
    { id: "a1", organizationId: "default", bookingId: "b1", name: "Grace", email: "grace@x.test", timeZone: "America/New_York", locale: "en-US", firstName: null, lastName: null, phone: null, isGuest: false, seatTokenHash: null, responses: null, notes: null, noShow: false, createdAt: new Date() },
    { id: "a2", organizationId: "default", bookingId: "b1", name: "guest@x.test", email: "guest@x.test", timeZone: "America/New_York", locale: "en-US", firstName: null, lastName: null, phone: null, isGuest: true, seatTokenHash: null, responses: null, notes: null, noShow: false, createdAt: new Date() },
  ],
  eventType: {
    id: "et1",
    title: "Intro",
    slug: "intro",
    seatsPerSlot: null,
    seatsShowAttendees: false,
    disableCancelling: false,
    disableRescheduling: false,
    cancelCutoffMinutes: null,
    hideOrganizerEmail: false,
    questions: [{ key: "company", label: "Company" }],
  },
  host: { id: "h1", name: "Ada", email: "ada@x.test", username: "ada", timeZone: "Europe/Istanbul", locale: "tr", timeFormat: 24, image: null },
  hosts: [{ id: "h1", name: "Ada", email: "ada@x.test", username: "ada", timeZone: "Europe/Istanbul", locale: "tr", timeFormat: 24, image: null }],
});

const APP = "https://cal.example.com";
const NOW = Date.parse("2026-10-01T00:00:00Z");

describe("buildBookingEmails (NTF-002, NTF-003)", () => {
  it("links to the organization's origin, while the calendar UID keeps the server's domain", () => {
    vi.stubEnv("APP_URL", "https://cal.example.com");
    const [attendee] = buildBookingEmails({ kind: "scheduled", details: details(), token: "T", rescheduled: false }, "https://acme.example.org", NOW);
    const props = attendee.template === "booking-scheduled" ? attendee.props : null;
    expect(props?.manageUrl).toBe("https://acme.example.org/booking/UID123?token=T");
    expect(props?.ics?.content).toContain("URL:https://acme.example.org/booking/UID123");
    expect(props?.ics?.content).toContain("UID:ICAL1@cal.example.com");
    vi.stubEnv("ICAL_UID_DOMAIN", "uid.example.net");
    expect(bookingIcs(details(), "REQUEST", "https://acme.example.org", NOW)).toContain("UID:ICAL1@uid.example.net");
    vi.unstubAllEnvs();
  });

  it("emails the attendee, guests and host, each in their own zone and clock", () => {
    const emails = buildBookingEmails({ kind: "scheduled", details: details(), token: "SECRET", rescheduled: false }, APP, NOW);
    expect(emails.map((e) => e.to)).toEqual(["grace@x.test", "guest@x.test", "ada@x.test"]);
    for (const e of emails) expect(emailContent.safeParse(e).success).toBe(true);
    const [attendee, guest, host] = emails.map((e) => (e.template === "booking-scheduled" ? e.props : null)!);
    expect(attendee).toMatchObject({ audience: "attendee", timeZone: "America/New_York", hour12: true });
    expect(host).toMatchObject({ audience: "host", timeZone: "Europe/Istanbul", hour12: false, manageUrl: `${APP}/bookings?booking=UID123` });
    expect(attendee.manageUrl).toBe(`${APP}/booking/UID123?token=SECRET`);
    expect(guest.manageUrl).toBe(`${APP}/booking/UID123`); // guests can't cancel
    expect(attendee.notes).toBe("Agenda");
    expect(host.notes).toBe("Agenda");
    expect(guest.notes).toBeUndefined(); // booker-supplied text is not relayed to guests
    expect(attendee.ics?.method).toBe("REQUEST");
    expect(attendee.ics!.content).toContain("UID:ICAL1@cal.example.com");
  });

  it("sends CANCEL invitations with the bumped sequence and the reason", () => {
    const d = details({ status: "cancelled", sequence: 1, cancelledBy: "host", cancellationReason: "Conflict" });
    const emails = buildBookingEmails({ kind: "cancelled", details: d, rebookUrl: `${APP}/ada/intro` }, APP, NOW);
    const [attendee, , host] = emails.map((e) => (e.template === "booking-cancelled" ? e.props : null)!);
    expect(attendee).toMatchObject({ cancelledBy: "host", reason: "Conflict", rebookUrl: `${APP}/ada/intro` });
    expect(host.rebookUrl).toBeUndefined();
    expect(attendee.ics!.content).toContain("METHOD:CANCEL");
    expect(attendee.ics!.content).toContain("SEQUENCE:1");
  });

  it("can leave the host out (account deletion)", () => {
    const d = details({ status: "cancelled", sequence: 1, cancelledBy: "system" });
    const emails = buildBookingEmails({ kind: "cancelled", details: d, skipHost: true }, APP, NOW);
    expect(emails.map((e) => e.to)).toEqual(["grace@x.test", "guest@x.test"]);
  });
});

describe("bookingIcs", () => {
  it("hides the host's email in anonymous (tokenless) downloads", () => {
    expect(bookingIcs(details(), "REQUEST", APP, NOW)).toContain("mailto:ada@x.test");
    const anon = bookingIcs(details(), "REQUEST", APP, NOW, { anonymous: true });
    expect(anon).not.toContain("ada@x.test");
    expect(anon).toContain("mailto:no-reply@cal.example.com");
  });
});

describe("M3 booking emails (NTF-004, EVT-012, EVT-013)", () => {
  it("booking requests: the host gets accept/reject links, the booker a waiting notice without an invitation", () => {
    const d = details({ status: "pending", responses: { company: "ACME" } });
    const emails = buildBookingEmails({ kind: "requested", details: d, token: "T", decision: { acceptUrl: `${APP}/a`, rejectUrl: `${APP}/r` } }, APP, NOW);
    const [booker, guest, host] = emails.map((e) => (e.template === "booking-requested" ? e.props : null)!);
    expect(host).toMatchObject({ audience: "host", acceptUrl: `${APP}/a`, rejectUrl: `${APP}/r`, answers: [{ label: "Company", value: "ACME" }] });
    expect(booker.acceptUrl).toBeUndefined();
    expect(booker.manageUrl).toBe(`${APP}/booking/UID123?token=T`);
    expect(guest.answers).toBeUndefined();
    for (const e of emails) expect(emailContent.safeParse(e).success).toBe(true);
  });

  it("rejections go to the attendees only, with the reason", () => {
    const d = details({ status: "rejected", rejectionReason: "Fully booked" });
    const emails = buildBookingEmails({ kind: "rejected", details: d, rebookUrl: `${APP}/ada/intro` }, APP, NOW);
    expect(emails.map((e) => e.to)).toEqual(["grace@x.test", "guest@x.test"]);
    expect(emails[0]).toMatchObject({ template: "booking-rejected", props: { reason: "Fully booked", rebookUrl: `${APP}/ada/intro` } });
  });

  it("seats: only the new seat and the host are emailed, and other seats stay hidden", () => {
    const base = details();
    const seat = { ...base.attendees[0], id: "s2", email: "seat2@x.test", name: "Seat Two", isGuest: false, seatTokenHash: "h" };
    const d: typeof base = {
      ...base,
      attendees: [{ ...base.attendees[0], seatTokenHash: "h1" }, seat],
      eventType: { ...base.eventType, seatsPerSlot: 5, seatsShowAttendees: false },
    };
    const emails = buildBookingEmails({ kind: "scheduled", details: d, token: "SEAT", rescheduled: false, seat }, APP, NOW);
    expect(emails.map((e) => e.to)).toEqual(["seat2@x.test", "ada@x.test"]);
    const ics = emails[0].template === "booking-scheduled" ? emails[0].props.ics?.content : "";
    expect(ics).toContain("seat2@x.test");
    expect(ics).not.toContain("grace@x.test");
    expect(emails[0].template === "booking-scheduled" && emails[0].props.manageUrl).toBe(`${APP}/booking/UID123?token=SEAT`);
  });

  it("a recurring series is one email listing every date, with all occurrences in one calendar file", () => {
    const d = details();
    const second = { ...d.booking, id: "b2", uid: "UID2", icalUid: "ICAL2", startAt: new Date("2026-10-12T09:00:00Z"), endAt: new Date("2026-10-12T09:30:00Z") };
    const emails = buildBookingEmails({ kind: "scheduled", details: d, token: "T", rescheduled: false, series: [d.booking, second] }, APP, NOW);
    const props = emails[0].template === "booking-scheduled" ? emails[0].props : null;
    expect(props?.occurrences).toHaveLength(2);
    expect(props?.ics?.method).toBe("PUBLISH");
    expect(props?.ics?.content).toContain("UID:ICAL1@cal.example.com");
    expect(props?.ics?.content).toContain("UID:ICAL2@cal.example.com");
    expect(emailContent.safeParse(emails[0]).success).toBe(true);
  });
});

describe("seat privacy (EVT-012)", () => {
  const seatedDetails = () => {
    const base = details({ notes: null, responses: {} });
    const one = { ...base.attendees[0], id: "s1", seatTokenHash: "h1", notes: "private note of seat one" };
    const two = { ...base.attendees[0], id: "s2", email: "two@x.test", name: "Two", seatTokenHash: "h2", notes: null };
    return { ...base, attendees: [one, two], eventType: { ...base.eventType, seatsPerSlot: 5, seatsShowAttendees: false } };
  };

  it("never puts one seat's notes into another seat's calendar file", () => {
    const d = seatedDetails();
    expect(bookingIcs(d, "REQUEST", APP, NOW, { viewer: d.attendees[1] })).not.toContain("private note");
    expect(bookingIcs(d, "REQUEST", APP, NOW, { viewer: d.attendees[0] })).toContain("private note of seat one");
  });

  it("a seat leaving sends the seat a CANCEL but leaves the host's event alone", () => {
    const d = seatedDetails();
    const emails = buildBookingEmails({ kind: "cancelled", details: d, seat: d.attendees[1] }, APP, NOW);
    expect(emails.map((e) => e.to)).toEqual(["two@x.test", "ada@x.test"]);
    const [seat, host] = emails.map((e) => (e.template === "booking-cancelled" ? e.props : null)!);
    expect(seat.ics?.method).toBe("CANCEL");
    expect(host.ics).toBeUndefined();
    for (const e of emails) expect(emailContent.safeParse(e).success).toBe(true);
  });

  it("a seat leaving with a reason tells the host and the seat that reason", () => {
    const d = seatedDetails();
    const emails = buildBookingEmails({ kind: "cancelled", details: d, seat: d.attendees[1], reason: "Can't make it" }, APP, NOW);
    const props = emails.map((e) => (e.template === "booking-cancelled" ? e.props : null)!);
    expect(props.map((p) => p.reason)).toEqual(["Can't make it", "Can't make it"]);
    for (const e of emails) expect(emailContent.safeParse(e).success).toBe(true);
  });
});

describe("Reply-To (Soluma: mail goes out from a no-reply sender)", () => {
  const replyTos = (emails: { to: string; replyTo?: string }[]) => Object.fromEntries(emails.map((e) => [e.to, e.replyTo ?? null]));

  it("invitee and guests reply to the host; the host replies to the booker", () => {
    for (const kind of ["scheduled", "requested", "cancelled"] as const) {
      const d = kind === "cancelled" ? details({ status: "cancelled", sequence: 1, cancelledBy: "host" }) : details();
      const event = kind === "scheduled" ? { kind, details: d, token: "T", rescheduled: false } : kind === "requested" ? { kind, details: d, token: "T" } : { kind, details: d };
      expect(replyTos(buildBookingEmails(event, APP, NOW))).toEqual({ "grace@x.test": "ada@x.test", "guest@x.test": "ada@x.test", "ada@x.test": "grace@x.test" });
    }
  });

  it("rejections go to the attendees and reply to the host", () => {
    const d = details({ status: "rejected", rejectionReason: "Busy" });
    expect(replyTos(buildBookingEmails({ kind: "rejected", details: d }, APP, NOW))).toEqual({ "grace@x.test": "ada@x.test", "guest@x.test": "ada@x.test" });
  });

  it("a seat's mail to the host replies to that seat", () => {
    const d = details();
    d.eventType = { ...d.eventType, seatsPerSlot: 5 };
    const seat = { ...d.attendees[0], id: "a3", name: "Linus", email: "linus@x.test" };
    d.attendees = [...d.attendees, seat];
    expect(replyTos(buildBookingEmails({ kind: "scheduled", details: d, token: "S", rescheduled: false, seat }, APP, NOW))).toEqual({
      "linus@x.test": "ada@x.test",
      "ada@x.test": "linus@x.test",
    });
  });

  it("never points Reply-To back at the recipient (a host booking themselves)", () => {
    const d = details();
    d.attendees = [{ ...d.attendees[0], email: "ada@x.test", name: "Ada" }];
    const emails = buildBookingEmails({ kind: "scheduled", details: d, token: "T", rescheduled: false }, APP, NOW);
    expect(emails.every((e) => e.replyTo === undefined)).toBe(true);
  });

  it("the invitation's organizer is the host and the attendees are the booking's people, never a Soluma address", () => {
    const [attendee] = buildBookingEmails({ kind: "scheduled", details: details(), token: "T", rescheduled: false }, APP, NOW);
    // Long content lines are folded (RFC 5545 3.1); unfold before reading them.
    const ics = ((attendee.template === "booking-scheduled" ? attendee.props.ics?.content : "") ?? "").replace(/\r\n /g, "");
    expect(ics).toMatch(/ORGANIZER;CN=Ada:mailto:ada@x\.test/);
    expect(ics).toContain("mailto:grace@x.test");
    expect(ics).toContain("mailto:guest@x.test");
    expect(ics).not.toContain("no-reply");
  });
});

describe("hosts whose calendar already has the event (no duplicate invitation)", () => {
  const icsOf = (e: ReturnType<typeof buildBookingEmails>[number]) => (e.template === "booking-scheduled" || e.template === "booking-cancelled" ? e.props.ics : undefined);
  const coHostDetails = () => {
    const d = details();
    const second = { id: "h2", name: "Linus", email: "linus@x.test", username: "linus", timeZone: "UTC", locale: "en", timeFormat: 24 as const, image: null };
    return { ...d, hosts: [...d.hosts!, second] };
  };

  it("scheduled: the organizer gets no invitation, attendees and guests keep it", () => {
    const emails = buildBookingEmails({ kind: "scheduled", details: details(), token: "T", rescheduled: false, hostCalendarSynced: true }, APP, NOW);
    expect(emails.map((e) => e.to)).toEqual(["grace@x.test", "guest@x.test", "ada@x.test"]);
    expect(icsOf(emails[0])?.method).toBe("REQUEST");
    expect(icsOf(emails[1])?.method).toBe("REQUEST");
    expect(icsOf(emails[2])).toBeUndefined();
    for (const e of emails) expect(emailContent.safeParse(e).success).toBe(true);
  });

  it("rescheduled: the organizer's mail also drops the invitation", () => {
    const emails = buildBookingEmails({ kind: "scheduled", details: details({ sequence: 1 }), token: "T", rescheduled: true, hostCalendarSynced: true }, APP, NOW);
    expect(icsOf(emails[2])).toBeUndefined();
    expect(icsOf(emails[0])?.method).toBe("REQUEST");
  });

  it("scheduled without a synced calendar: the host keeps the invitation", () => {
    const emails = buildBookingEmails({ kind: "scheduled", details: details(), token: "T", rescheduled: false }, APP, NOW);
    expect(icsOf(emails[2])?.method).toBe("REQUEST");
  });

  it("collective co-hosts keep the invitation: only the organizer's calendar is written", () => {
    const emails = buildBookingEmails({ kind: "scheduled", details: coHostDetails(), token: "T", rescheduled: false, hostCalendarSynced: true }, APP, NOW);
    expect(emails.map((e) => e.to)).toEqual(["grace@x.test", "guest@x.test", "ada@x.test", "linus@x.test"]);
    expect(icsOf(emails[2])).toBeUndefined();
    expect(icsOf(emails[3])?.method).toBe("REQUEST");
  });

  it("recurring series: the organizer gets no calendar file", () => {
    const d = details();
    const second = { ...d.booking, id: "b2", icalUid: "ICAL2", startAt: new Date("2026-10-12T09:00:00Z"), endAt: new Date("2026-10-12T09:30:00Z") };
    const emails = buildBookingEmails({ kind: "scheduled", details: d, token: "T", rescheduled: false, series: [d.booking, second], hostCalendarSynced: true }, APP, NOW);
    expect(icsOf(emails[0])?.method).toBe("PUBLISH");
    expect(icsOf(emails[2])).toBeUndefined();
  });

  it("cancelled: the organizer gets no CANCEL, attendees keep it", () => {
    const d = details({ status: "cancelled", sequence: 1, cancelledBy: "attendee" });
    const emails = buildBookingEmails({ kind: "cancelled", details: d, hostCalendarSynced: true }, APP, NOW);
    expect(icsOf(emails[0])?.method).toBe("CANCEL");
    expect(icsOf(emails[2])).toBeUndefined();
    for (const e of emails) expect(emailContent.safeParse(e).success).toBe(true);
  });

  it("cancelled without a synced calendar: the host keeps the CANCEL", () => {
    const d = details({ status: "cancelled", sequence: 1, cancelledBy: "attendee" });
    expect(icsOf(buildBookingEmails({ kind: "cancelled", details: d }, APP, NOW)[2])?.method).toBe("CANCEL");
  });
});

describe("reassigned_away (TEAM-011)", () => {
  it("mails only the previous host a handed-over cancellation with a CANCEL invitation", () => {
    const d = details({ sequence: 2 });
    const previousHost = { name: "Bo", email: "bo@x.test", timeZone: "Europe/Berlin", locale: "de", timeFormat: 24 };
    const emails = buildBookingEmails({ kind: "reassigned_away", details: d, previousHost }, APP, NOW);
    expect(emails).toHaveLength(1);
    expect(emails[0].to).toBe("bo@x.test");
    expect(emailContent.safeParse(emails[0]).success).toBe(true);
    expect(emails[0].template).toBe("booking-cancelled");
    const props = emails[0].template === "booking-cancelled" ? emails[0].props : null;
    expect(props).toMatchObject({ audience: "host", cancelledBy: "system", handedOverTo: "Ada", timeZone: "Europe/Berlin", hour12: false });
    expect(props!.ics!.method).toBe("CANCEL");
    expect(props!.ics!.content).toContain("UID:ICAL1@cal.example.com");
    expect(props!.ics!.content).toContain("METHOD:CANCEL");
  });
});

describe("hide the organizer's email (EVT-023)", () => {
  const hidden = () => {
    const d = details();
    d.eventType = { ...d.eventType, hideOrganizerEmail: true };
    return d;
  };
  const unfold = (s: string) => s.replace(/\r\n[ \t]/g, "");

  it("attendee mail gets no Reply-To; the host still replies to the booker", () => {
    const emails = buildBookingEmails({ kind: "scheduled", details: hidden(), token: "T", rescheduled: false }, APP, NOW);
    expect(Object.fromEntries(emails.map((e) => [e.to, e.replyTo ?? null]))).toEqual({ "grace@x.test": null, "guest@x.test": null, "ada@x.test": "grace@x.test" });
  });

  it("the attendee's invitation names the no-reply organizer; the host's own copy is unchanged", () => {
    const emails = buildBookingEmails({ kind: "scheduled", details: hidden(), token: "T", rescheduled: false }, APP, NOW);
    const ics = (to: string) => unfold((emails.find((e) => e.to === to)!.props as { ics?: { content: string } }).ics?.content ?? "");
    expect(ics("grace@x.test")).toContain("ORGANIZER;CN=Ada:mailto:no-reply@cal.example.com");
    expect(ics("grace@x.test")).not.toContain("ada@x.test");
  });

  it("without the setting both are as before", () => {
    const emails = buildBookingEmails({ kind: "scheduled", details: details(), token: "T", rescheduled: false }, APP, NOW);
    expect(emails.find((e) => e.to === "grace@x.test")!.replyTo).toBe("ada@x.test");
    const ics = unfold((emails.find((e) => e.to === "grace@x.test")!.props as { ics: { content: string } }).ics.content);
    expect(ics).toContain("mailto:ada@x.test");
  });
});

describe("updated bookings (BKG-016)", () => {
  const icsOf = (e: ReturnType<typeof buildBookingEmails>[number]) => (e.props as { ics?: { method: string; content: string } }).ics;
  const unfold = (s: string) => s.replace(/\r\n[ \t]/g, "");
  const changed = () => details({ sequence: 1, locationKind: "in_person", locationValue: "Main St 1" });

  it("a location change gives the attendees and the host an update with a REQUEST at the new sequence and location", () => {
    const emails = buildBookingEmails({ kind: "updated", details: changed(), change: "location", addedAttendeeIds: [], hostCalendarSynced: false }, APP, NOW);
    expect(emails.map((e) => e.to)).toEqual(["grace@x.test", "guest@x.test", "ada@x.test"]);
    for (const e of emails) {
      expect(emailContent.safeParse(e).success).toBe(true);
      expect(e.template).toBe("workflow");
      expect((e.props as { subject: string }).subject).toBe("Updated: Intro between Ada and Grace");
      expect(icsOf(e)?.method).toBe("REQUEST");
      expect(icsOf(e)?.content).toContain("SEQUENCE:1");
      expect(unfold(icsOf(e)!.content)).toContain("LOCATION:Main St 1");
      expect((e.props as { body: string }).body).toContain("Main St 1");
    }
    expect((emails[0].props as { bookingUrl: string }).bookingUrl).toBe(`${APP}/booking/UID123`);
    expect((emails[2].props as { bookingUrl: string }).bookingUrl).toBe(`${APP}/bookings?booking=UID123`);
  });

  it("a guests change sends the added guest the normal confirmation and everyone else an update", () => {
    const d = details({ sequence: 1 });
    const added = { ...d.attendees[1], id: "a3", name: "new@x.test", email: "new@x.test" };
    d.attendees = [...d.attendees, added];
    const emails = buildBookingEmails({ kind: "updated", details: d, change: "guests", addedAttendeeIds: ["a3"], hostCalendarSynced: false }, APP, NOW);
    expect(Object.fromEntries(emails.map((e) => [e.to, e.template]))).toEqual({
      "grace@x.test": "workflow",
      "guest@x.test": "workflow",
      "new@x.test": "booking-scheduled",
      "ada@x.test": "workflow",
    });
    const confirmation = emails.find((e) => e.to === "new@x.test")!;
    expect(confirmation.props).toMatchObject({ rescheduled: false, manageUrl: `${APP}/booking/UID123` });
    expect(icsOf(confirmation)?.content).toContain("SEQUENCE:1");
    for (const e of emails) expect(emailContent.safeParse(e).success).toBe(true);
  });

  it("the organizer's own calendar already holds the change, so the host's update carries no invitation", () => {
    const emails = buildBookingEmails({ kind: "updated", details: changed(), change: "location", addedAttendeeIds: [], hostCalendarSynced: true }, APP, NOW);
    expect(icsOf(emails[2])).toBeUndefined();
    expect(icsOf(emails[0])?.method).toBe("REQUEST");
  });

  it("with the organizer email hidden, the update obeys the same rule as the confirmation", () => {
    const d = changed();
    d.eventType = { ...d.eventType, hideOrganizerEmail: true };
    const emails = buildBookingEmails({ kind: "updated", details: d, change: "location", addedAttendeeIds: [], hostCalendarSynced: false }, APP, NOW);
    const byTo = Object.fromEntries(emails.map((e) => [e.to, e]));
    expect(byTo["grace@x.test"].replyTo).toBeUndefined();
    expect(byTo["ada@x.test"].replyTo).toBe("grace@x.test");
    expect(unfold(icsOf(byTo["grace@x.test"])!.content)).toContain("ORGANIZER;CN=Ada:mailto:no-reply@cal.example.com");
    expect(unfold(icsOf(byTo["grace@x.test"])!.content)).not.toContain("ada@x.test");
    expect(unfold(icsOf(byTo["ada@x.test"])!.content)).toContain("mailto:ada@x.test");
  });
});

describe("the booking-changed mail in each reader's language (BKG-016, NTF-008)", () => {
  const event = (d: BookingDetails, change: "location" | "guests" = "location", hostCalendarSynced = false) =>
    buildBookingEmails({ kind: "updated", details: d, change, addedAttendeeIds: [], hostCalendarSynced }, APP, NOW);
  /** The booker and the guest read German in Berlin; the host keeps "tr", a language MeetPad doesn't speak. */
  const german = (patch: Partial<BookingDetails["booking"]> = { locationKind: "in_person", locationValue: "Hauptstr. 1" }) => {
    const d = details({ sequence: 1, ...patch });
    d.attendees = d.attendees.map((a) => ({ ...a, locale: "de-DE", timeZone: "Europe/Berlin" }));
    return d;
  };
  const when = (locale: string, timeZone: string, hour12: boolean) => formatDateTimeRange(Date.parse("2026-10-05T09:00:00Z"), Date.parse("2026-10-05T09:30:00Z"), { locale, timeZone, hour12 });
  // The worker's own language for a reader without one MeetPad speaks: the instance's default.
  const send = (e: ReturnType<typeof buildBookingEmails>[number], instance: "en" | "de" = "en") => renderEmail(emailContent.parse(e), undefined, { locale: instance });

  it("words it for German readers in German: subject, lines, date and button", async () => {
    const [booker, guest] = await Promise.all(event(german()).slice(0, 2).map((e) => send(e)));
    for (const mail of [booker, guest]) {
      expect(mail.subject).toBe("Aktualisiert: Intro between Ada and Grace");
      for (const line of ["Der Ort dieser Buchung hat sich geändert.", "Intro between Ada and Grace", when("de-DE", "Europe/Berlin", false), "Wo: Hauptstr. 1", "Die angehängte Einladung ersetzt die vorherige.", "Buchung ansehen"]) {
        expect(mail.text).toContain(line);
      }
      expect(mail.text).not.toMatch(/location|Where|attached|View booking|Updated/);
      expect(mail.html).toContain('lang="de"');
    }
  });

  it("words the host's apart, in the host's own language", async () => {
    const d = german();
    d.host = { ...d.host, locale: "en", timeZone: "Europe/Istanbul" };
    d.hosts = [d.host];
    const host = await send(event(d)[2], "de");
    expect(host.subject).toBe("Updated: Intro between Ada and Grace");
    expect(host.text).toContain("The location of this booking changed.");
    expect(host.text).toContain("Where: Hauptstr. 1");
    expect(host.text).toContain("View booking");
  });

  it("a reader whose language MeetPad doesn't speak gets the instance's, as in every booking mail", async () => {
    const host = await send(event(german())[2], "de");
    expect(host.subject).toBe("Aktualisiert: Intro between Ada and Grace");
    expect(host.text).toContain("Der Ort dieser Buchung hat sich geändert.");
  });

  it("says a place is still to come, and that guests were added, in German", async () => {
    const [noPlace] = event(german({ locationKind: null, locationValue: null } as Partial<BookingDetails["booking"]>));
    expect((await send(noPlace)).text).toContain("Wo: noch offen");
    const [guests] = event(german(), "guests");
    expect((await send(guests)).text).toContain("Zu dieser Buchung wurden Gäste hinzugefügt.");
  });

  it("keeps the English words as they were", async () => {
    const d = details({ sequence: 1, locationKind: "in_person", locationValue: "Main St 1" });
    const mail = await send(event(d)[0]);
    expect(mail.subject).toBe("Updated: Intro between Ada and Grace");
    const body = ["The location of this booking changed.", "", "Intro between Ada and Grace", when("en-US", "America/New_York", true), "Where: Main St 1", "", "The attached invitation replaces the earlier one."].join("\n");
    expect((event(d)[0].props as { body: string }).body).toBe(body);
    for (const line of body.split("\n").filter(Boolean)) expect(mail.text).toContain(line);
    const [none] = event(details({ sequence: 1, locationKind: null, locationValue: null } as Partial<BookingDetails["booking"]>));
    expect((await send(none)).text).toContain("Where: to be announced");
  });

  it("tells an organizer whose calendar already holds the change of no attached invitation", async () => {
    const emails = event(german(), "location", true);
    const host = await send(emails[2]);
    expect((emails[2].props as { ics?: unknown }).ics).toBeUndefined();
    expect(host.text).not.toMatch(/attached invitation|angehängte Einladung/);
    expect((emails[2].props as { body: string }).body).not.toContain("attached invitation");
    expect((await send(emails[0])).text).toContain("Die angehängte Einladung ersetzt die vorherige.");
  });

  it("a 0.54.5 worker, which drops what it doesn't know, still sends it, in English", () => {
    const [booker] = event(german());
    const props = booker.props as Record<string, unknown>;
    const { update: _update, locale: _locale, ...known } = props;
    expect(known.subject).toBe("Updated: Intro between Ada and Grace");
    expect(known.body).toBe(["The location of this booking changed.", "", "Intro between Ada and Grace", when("de-DE", "Europe/Berlin", false), "Where: Hauptstr. 1", "", "The attached invitation replaces the earlier one."].join("\n"));
  });

  it("a mail queued by 0.54.5 sends as it was written", async () => {
    const body = "The location of this booking changed.\n\nIntro\nMonday\nWhere: Main St 1\n\nThe attached invitation replaces the earlier one.";
    const mail = await renderEmail(emailContent.parse({ template: "workflow", props: { subject: "Updated: Intro", body, bookingUrl: `${APP}/booking/UID123` } }), undefined, { locale: "de" });
    expect(mail.subject).toBe("Updated: Intro");
    expect(mail.text).toContain("The location of this booking changed.");
    expect(mail.text).toContain("Buchung ansehen");
  });
});

describe("yes/no answers in the reader's language (EVT-009, NTF-008)", () => {
  const withCheckbox = () => {
    const d = details({ responses: { company: "ACME", newsletter: true, nda: false } });
    d.eventType = { ...d.eventType, questions: [...d.eventType.questions, { key: "newsletter", label: "Newsletter" }, { key: "nda", label: "NDA" }] };
    d.attendees = d.attendees.map((a) => ({ ...a, locale: "de-DE" }));
    return d;
  };

  it("a German booker reads Ja and Nein; a 0.54.5 worker still has Yes and No", async () => {
    const [booker] = buildBookingEmails({ kind: "scheduled", details: withCheckbox(), token: "T", rescheduled: false }, APP, NOW);
    expect((booker.props as { answers: unknown }).answers).toEqual([
      { label: "Company", value: "ACME" },
      { label: "Newsletter", value: "Yes", checked: true },
      { label: "NDA", value: "No", checked: false },
    ]);
    const mail = await renderEmail(emailContent.parse(booker), undefined, { locale: "en" });
    expect(mail.text).toContain("Newsletter: Ja");
    expect(mail.text).toContain("NDA: Nein");
    expect(mail.text).toContain("Company: ACME");
    expect(mail.text).not.toMatch(/: Yes|: No\b/);
  });

  it("the host reads them in the host's language", async () => {
    const d = withCheckbox();
    d.host = { ...d.host, locale: "en" };
    d.hosts = [d.host];
    const host = buildBookingEmails({ kind: "requested", details: d, token: "T" }, APP, NOW)[2];
    const mail = await renderEmail(emailContent.parse(host), undefined, { locale: "de" });
    expect(mail.text).toContain("Newsletter: Yes");
  });
});

describe("paid bookings (PAY-004, PAY-005)", () => {
  const payment = (patch: Partial<NonNullable<BookingDetails["payment"]>> = {}): NonNullable<BookingDetails["payment"]> => ({
    id: "p1",
    amount: 5000,
    currency: "EUR",
    status: "paid",
    refundedAmount: 0,
    checkoutUrl: null,
    holdUntil: new Date("2026-09-29T00:15:00Z"),
    paidAt: new Date("2026-09-30T00:00:00Z"),
    ...patch,
  });
  const paid = (p: NonNullable<BookingDetails["payment"]>, patch: Partial<BookingDetails["booking"]> = {}): BookingDetails => ({ ...details(patch), payment: p });

  it("names what was paid to the booker and the host, not to guests", () => {
    const emails = buildBookingEmails({ kind: "scheduled", details: paid(payment()), token: "T", rescheduled: false }, APP, NOW);
    for (const e of emails) expect(emailContent.safeParse(e).success).toBe(true);
    const [booker, guest, host] = emails.map((e) => (e.template === "booking-scheduled" ? e.props : null)!);
    expect(booker.payment).toEqual({ amount: 5000, currency: "EUR" });
    expect(host.payment).toEqual({ amount: 5000, currency: "EUR" });
    expect(guest.payment).toBeUndefined();
  });

  it("names the payment on a request the host still has to confirm", () => {
    const emails = buildBookingEmails({ kind: "requested", details: paid(payment(), { status: "pending" }), token: "T" }, APP, NOW);
    const [booker, , host] = emails.map((e) => (e.template === "booking-requested" ? e.props : null)!);
    expect(booker.payment).toEqual({ amount: 5000, currency: "EUR" });
    expect(host.payment).toEqual({ amount: 5000, currency: "EUR" });
  });

  it("says nothing about money that never came in", () => {
    for (const status of ["pending", "expired", "failed"] as const) {
      const [booker] = buildBookingEmails({ kind: "scheduled", details: paid(payment({ status })), token: "T", rescheduled: false }, APP, NOW);
      expect(booker.template === "booking-scheduled" && booker.props.payment).toBeUndefined();
    }
    const [cancelled] = buildBookingEmails({ kind: "cancelled", details: paid(payment({ status: "expired" }), { status: "cancelled", cancelledBy: "system" }) }, APP, NOW);
    expect(cancelled.template === "booking-cancelled" && cancelled.props.refund).toBeUndefined();
  });

  it("tells the booker and the host what goes back on a cancellation, as decided", () => {
    const full = paid(payment({ status: "refunded", refundedAmount: 5000 }), { status: "cancelled", cancelledBy: "host" });
    const emails = buildBookingEmails({ kind: "cancelled", details: full }, APP, NOW);
    for (const e of emails) expect(emailContent.safeParse(e).success).toBe(true);
    const [booker, guest, host] = emails.map((e) => (e.template === "booking-cancelled" ? e.props : null)!);
    expect(booker.refund).toEqual({ amount: 5000, refunded: 5000, currency: "EUR" });
    expect(host.refund).toEqual({ amount: 5000, refunded: 5000, currency: "EUR" });
    expect(guest.refund).toBeUndefined();

    // A no-refund policy leaves the payment as paid with nothing refunded.
    const none = paid(payment(), { status: "cancelled", cancelledBy: "attendee" });
    const [noRefund] = buildBookingEmails({ kind: "cancelled", details: none }, APP, NOW);
    expect(noRefund.template === "booking-cancelled" && noRefund.props.refund).toEqual({ amount: 5000, refunded: 0, currency: "EUR" });
  });

  it("tells the booker a declined request is refunded in full", () => {
    const declined = paid(payment({ status: "refunded", refundedAmount: 5000 }), { status: "rejected" });
    const [booker] = buildBookingEmails({ kind: "rejected", details: declined }, APP, NOW);
    expect(emailContent.safeParse(booker).success).toBe(true);
    expect(booker.template === "booking-rejected" && booker.props.refund).toEqual({ amount: 5000, refunded: 5000, currency: "EUR" });
  });
});

describe("event type reply-to address and calendar notes", () => {
  const replyTos = (emails: { to: string; replyTo?: string }[]) => Object.fromEntries(emails.map((e) => [e.to, e.replyTo ?? null]));
  const unfold = (s: string) => s.replace(/\r\n[ \t]/g, "");
  const withSettings = (settings: { replyToEmail?: string | null; hideCalendarNotes?: boolean; hideOrganizerEmail?: boolean }, patch: Partial<BookingDetails["booking"]> = {}) => {
    const d = details(patch);
    d.eventType = Object.assign({ ...d.eventType }, settings);
    return d;
  };

  it("attendee mail replies to the reply-to address; host mail still replies to the booker", () => {
    for (const kind of ["scheduled", "requested", "cancelled"] as const) {
      const d = withSettings({ replyToEmail: "team@x.test" }, kind === "cancelled" ? { status: "cancelled", sequence: 1, cancelledBy: "host" } : {});
      const event = kind === "scheduled" ? { kind, details: d, token: "T", rescheduled: false } : kind === "requested" ? { kind, details: d, token: "T" } : { kind, details: d };
      expect(replyTos(buildBookingEmails(event, APP, NOW))).toEqual({ "grace@x.test": "team@x.test", "guest@x.test": "team@x.test", "ada@x.test": "grace@x.test" });
    }
  });

  it("the reply-to address wins over a hidden organizer email, and the invitation stays anonymous", () => {
    const emails = buildBookingEmails({ kind: "scheduled", details: withSettings({ replyToEmail: "team@x.test", hideOrganizerEmail: true }), token: "T", rescheduled: false }, APP, NOW);
    expect(replyTos(emails)).toEqual({ "grace@x.test": "team@x.test", "guest@x.test": "team@x.test", "ada@x.test": "grace@x.test" });
    const ics = unfold((emails[0].props as { ics: { content: string } }).ics.content);
    expect(ics).not.toContain("ada@x.test");
  });

  it("an empty or unset reply-to address keeps the host", () => {
    for (const replyToEmail of [null, ""]) {
      const emails = buildBookingEmails({ kind: "scheduled", details: withSettings({ replyToEmail }), token: "T", rescheduled: false }, APP, NOW);
      expect(emails.find((e) => e.to === "grace@x.test")!.replyTo).toBe("ada@x.test");
    }
  });

  it("hidden calendar notes: no invitation carries the notes, the email bodies still do", () => {
    const d = withSettings({ hideCalendarNotes: true }, { responses: { company: "ACME" } });
    const emails = buildBookingEmails({ kind: "scheduled", details: d, token: "T", rescheduled: false }, APP, NOW);
    for (const e of emails) {
      const props = e.props as { ics: { content: string }; notes?: string; answers?: unknown[] };
      const ics = unfold(props.ics.content);
      expect(ics).not.toContain("DESCRIPTION");
      expect(ics).not.toContain("Agenda");
      expect(ics).not.toContain("ACME");
      expect(ics).toContain(`URL:${APP}/booking/UID123`);
    }
    const [booker, , host] = emails.map((e) => e.props as { notes?: string; answers?: unknown[] });
    expect(booker.notes).toBe("Agenda");
    expect(host).toMatchObject({ notes: "Agenda", answers: [{ label: "Company", value: "ACME" }] });
    expect(unfold(bookingIcs(d, "REQUEST", APP, NOW))).not.toContain("Agenda");
    expect(unfold(bookingIcs(details(), "REQUEST", APP, NOW))).toContain("DESCRIPTION:Agenda");
  });
});

describe("the app's own title and cancel reasons in each reader's language", () => {
  const MADE = { kind: "between" as const, event: "Intro", host: "Ada", attendee: "Grace" };
  const DE_TITLE = "Intro zwischen Ada und Grace";
  const EN_TITLE = "Intro between Ada and Grace";
  /** Host in `hostLocale`; the booker and the guest in `attendeeLocale`. */
  const people = (d: BookingDetails, hostLocale: string, attendeeLocale: string) => {
    d.host = { ...d.host, locale: hostLocale };
    d.hosts = [d.host];
    d.attendees = d.attendees.map((a) => ({ ...a, locale: attendeeLocale }));
    return d;
  };
  const made = (patch: Partial<BookingDetails["booking"]> = {}) => details({ wording: { title: MADE }, ...patch });
  const scheduled = (d: BookingDetails) => buildBookingEmails({ kind: "scheduled", details: d, token: "T", rescheduled: false }, APP, NOW);
  const cancelled = (d: BookingDetails, extra: Partial<Extract<Parameters<typeof buildBookingEmails>[0], { kind: "cancelled" }>> = {}) =>
    buildBookingEmails({ kind: "cancelled", details: d, ...extra }, APP, NOW);
  const props = (e: ReturnType<typeof buildBookingEmails>[number]) => e.props as { title: string; reason?: string; wording?: unknown; ics?: { content: string }; update?: { title: string; wording?: unknown } };
  const summary = (e: ReturnType<typeof buildBookingEmails>[number]) => (props(e).ics?.content ?? "").replace(/\r\n[ \t]/g, "").match(/^SUMMARY:(.*)$/m)?.[1];
  const render = (e: ReturnType<typeof buildBookingEmails>[number], instance: "en" | "de" = "en") => renderEmail(emailContent.parse(e), undefined, { locale: instance });

  it("a German host and an English booker each read the default title in their language, mail and invitation", async () => {
    const [booker, guest, host] = scheduled(people(made(), "de", "en"));
    expect([props(booker).title, props(guest).title, props(host).title]).toEqual([EN_TITLE, EN_TITLE, DE_TITLE]);
    expect([summary(booker), summary(host)]).toEqual([EN_TITLE, DE_TITLE]);
    expect(props(host).wording).toEqual({ title: MADE });
    expect((await render(host)).subject).toMatch(/^Bestätigt: Intro zwischen Ada und Grace — /);
    expect((await render(booker, "de")).subject).toMatch(/^Confirmed: Intro between Ada and Grace — /);
  });

  it("and the other way round: an English host, a German booker", async () => {
    const [booker, , host] = scheduled(people(made(), "en", "de-DE"));
    expect([props(booker).title, props(host).title]).toEqual([DE_TITLE, EN_TITLE]);
    expect([summary(booker), summary(host)]).toEqual([DE_TITLE, EN_TITLE]);
    expect((await render(booker)).text).toContain(`Was: ${DE_TITLE}`);
  });

  it("a seated default and every occurrence of a series are worded too", () => {
    const seated = made({ title: "Intro with Ada", wording: { title: { kind: "with", event: "Intro", host: "Ada" } } });
    expect(props(scheduled(people(seated, "en", "de"))[0]).title).toBe("Intro mit Ada");
    const d = people(made({ recurringSeriesId: "s1" }), "en", "de");
    const second = { ...d.booking, id: "b2", uid: "UID2", startAt: new Date("2026-10-12T09:00:00Z"), endAt: new Date("2026-10-12T09:30:00Z") };
    const [booker] = buildBookingEmails({ kind: "scheduled", details: d, token: "T", rescheduled: false, series: [d.booking, second] }, APP, NOW);
    const summaries = (props(booker).ics?.content ?? "").replace(/\r\n[ \t]/g, "").match(/^SUMMARY:.*$/gm);
    expect(summaries).toEqual([`SUMMARY:${DE_TITLE}`, `SUMMARY:${DE_TITLE}`]);
  });

  it("an owner's own pattern is shown as stored to everyone, with nothing to word", () => {
    for (const e of scheduled(people(details({ title: "Intro – Grace", wording: null }), "de", "de"))) {
      expect(props(e).title).toBe("Intro – Grace");
      expect(summary(e)).toBe("Intro – Grace");
      expect(props(e).wording).toBeUndefined();
    }
  });

  it("a host's typed reason reaches a German booker as typed; the title is still theirs", async () => {
    const d = people(made({ status: "cancelled", sequence: 1, cancelledBy: "host", cancellationReason: "I am ill, sorry." }), "en", "de");
    const [booker] = cancelled(d);
    expect(props(booker)).toMatchObject({ title: DE_TITLE, reason: "I am ill, sorry.", wording: { title: MADE } });
    expect((await render(booker)).text).toContain("Grund: I am ill, sorry.");
  });

  it("the account-deletion reason reaches a German booker in German, an English host in English", async () => {
    const d = people(made({ status: "cancelled", sequence: 1, cancelledBy: "system", cancellationReason: "The host deleted their account.", wording: { title: MADE, reason: "account_deleted" } }), "en", "de");
    const [booker, , host] = cancelled(d);
    expect(props(booker)).toMatchObject({ title: DE_TITLE, reason: "Der Gastgeber hat sein Konto gelöscht.", wording: { title: MADE, reason: "account_deleted" } });
    expect(props(host)).toMatchObject({ title: EN_TITLE, reason: "The host deleted their account." });
    expect(summary(booker)).toBe(DE_TITLE);
    expect((await render(booker)).text).toContain("Grund: Der Gastgeber hat sein Konto gelöscht.");
  });

  it("a booking cancelled with the account before 0.56.0 (no wording) still gets the reason in German", () => {
    const d = people(details({ status: "cancelled", sequence: 1, cancelledBy: "system", cancellationReason: "The host deleted their account." }), "en", "de");
    const [booker] = cancelled(d);
    expect(props(booker)).toMatchObject({ title: EN_TITLE, reason: "Der Gastgeber hat sein Konto gelöscht.", wording: { reason: "account_deleted" } });
  });

  it("a team member's removal reason reaches a German booker in German", () => {
    const d = people(made({ status: "cancelled", sequence: 1, cancelledBy: "host", cancellationReason: "The host is no longer available.", wording: { title: MADE, reason: "host_removed" } }), "de", "de");
    const [booker] = cancelled(d);
    expect(props(booker).reason).toBe("Der Gastgeber ist nicht mehr verfügbar.");
  });

  it("a seat's own reason wins, as typed, and is never reworded", () => {
    const d = people(made({ status: "cancelled", sequence: 1, cancelledBy: "system", cancellationReason: "The host deleted their account.", wording: { title: MADE, reason: "account_deleted" } }), "de", "de");
    const [seat] = cancelled(d, { seat: d.attendees[0], reason: "The host deleted their account." });
    expect(props(seat).reason).toBe("The host deleted their account.");
    expect(props(seat).wording).toEqual({ title: MADE });
  });

  it("a declined request: the title in the booker's language, the host's reason as typed", () => {
    const d = people(made({ status: "rejected", rejectionReason: "Fully booked." }), "en", "de");
    const [booker] = buildBookingEmails({ kind: "rejected", details: d }, APP, NOW);
    expect(props(booker)).toMatchObject({ title: DE_TITLE, reason: "Fully booked.", wording: { title: MADE } });
  });

  it("a request: the title in each reader's language", () => {
    const [booker, , host] = buildBookingEmails({ kind: "requested", details: people(made({ status: "pending" }), "de", "en"), token: "T" }, APP, NOW);
    expect([props(booker).title, props(host).title]).toEqual([EN_TITLE, DE_TITLE]);
  });

  it("the previous host of a handed-over booking reads its title and invitation in their language", () => {
    const previousHost = { name: "Bo", email: "bo@x.test", timeZone: "Europe/Berlin", locale: "de", timeFormat: 24 };
    const [mail] = buildBookingEmails({ kind: "reassigned_away", details: people(made({ sequence: 2 }), "en", "en"), previousHost }, APP, NOW);
    expect(props(mail)).toMatchObject({ title: DE_TITLE, wording: { title: MADE } });
    expect(summary(mail)).toBe(DE_TITLE);
  });

  it("the booking-changed mail: its title in the reader's language; English words for a 0.54.5 worker keep the English title", async () => {
    const d = people(made({ sequence: 1, locationKind: "in_person", locationValue: "Hauptstr. 1" }), "en", "de-DE");
    const [booker, , host] = buildBookingEmails({ kind: "updated", details: d, change: "location", addedAttendeeIds: [], hostCalendarSynced: false }, APP, NOW);
    expect(props(booker).update).toMatchObject({ title: DE_TITLE, wording: { title: MADE } });
    expect(props(host).update?.title).toBe(EN_TITLE);
    expect(summary(booker)).toBe(DE_TITLE);
    expect((booker.props as { subject: string }).subject).toBe(`Updated: ${EN_TITLE}`);
    const mail = await render(booker);
    expect(mail.subject).toBe(`Aktualisiert: ${DE_TITLE}`);
    expect(mail.text).toContain(DE_TITLE);
  });

  it("the worker words the title in the language it writes the mail in, when the reader's isn't one MeetPad speaks", async () => {
    // "tr": built in English (the words MeetPad has), written by the worker in the instance's German.
    const [, , host] = scheduled(people(made(), "tr", "en"));
    expect(props(host).title).toBe(EN_TITLE);
    expect((await render(host, "de")).subject).toMatch(/^Bestätigt: Intro zwischen Ada und Grace — /);
    const d = people(made({ status: "cancelled", sequence: 1, cancelledBy: "system", cancellationReason: "The host deleted their account.", wording: { title: MADE, reason: "account_deleted" } }), "tr", "en");
    const cancel = (await render(cancelled(d)[2], "de")).text;
    expect(cancel).toContain("Grund: Der Gastgeber hat sein Konto gelöscht.");
  });

  it("a 0.55.1 worker, which drops `wording`, still sends the words made for the reader", async () => {
    const d = people(made({ status: "cancelled", sequence: 1, cancelledBy: "system", cancellationReason: "The host deleted their account.", wording: { title: MADE, reason: "account_deleted" } }), "en", "de");
    const [booker] = cancelled(d);
    const { wording: _wording, ...old } = booker.props as Record<string, unknown>;
    const parsed = emailContent.parse({ template: booker.template, props: old });
    const mail = await renderEmail(parsed, undefined, { locale: "en" });
    expect(mail.subject).toMatch(/^Abgesagt: Intro zwischen Ada und Grace — /);
    expect(mail.text).toContain("Grund: Der Gastgeber hat sein Konto gelöscht.");
  });

  it("a mail from a later version (a field, kind or reason this one doesn't know) still sends, with the words it carries", async () => {
    const d = people(made({ status: "cancelled", sequence: 1, cancelledBy: "system", cancellationReason: "The host deleted their account.", wording: { title: MADE, reason: "account_deleted" } }), "en", "de");
    const [booker] = cancelled(d);
    const later = { ...(booker.props as Record<string, unknown>), wording: { title: { kind: "among", event: "Intro" }, reason: "host_moved", extra: 1 } };
    const parsed = emailContent.parse({ template: booker.template, props: later });
    const mail = await renderEmail(parsed, undefined, { locale: "en" });
    expect(mail.subject).toMatch(/^Abgesagt: Intro zwischen Ada und Grace — /);
    expect(mail.text).toContain("Grund: Der Gastgeber hat sein Konto gelöscht.");
  });

  it("every mail built with wording still parses", () => {
    const d = people(made({ status: "cancelled", sequence: 1, cancelledBy: "system", cancellationReason: "The host deleted their account.", wording: { title: MADE, reason: "account_deleted" } }), "de", "en");
    for (const e of [...scheduled(d), ...cancelled(d), ...buildBookingEmails({ kind: "updated", details: d, change: "guests", addedAttendeeIds: [], hostCalendarSynced: false }, APP, NOW)]) {
      expect(emailContent.safeParse(e).success).toBe(true);
    }
  });
});

describe("bookingIcs in a reader's language", () => {
  it("words the app's own title for the locale asked, and keeps the stored one without it", () => {
    const d = details({ wording: { title: { kind: "between", event: "Intro", host: "Ada", attendee: "Grace" } } });
    expect(bookingIcs(d, "REQUEST", APP, NOW, { locale: "de" })).toContain("SUMMARY:Intro zwischen Ada und Grace");
    expect(bookingIcs(d, "REQUEST", APP, NOW)).toContain("SUMMARY:Intro between Ada and Grace");
    expect(bookingIcs(details({ title: "Own title" }), "REQUEST", APP, NOW, { locale: "de" })).toContain("SUMMARY:Own title");
  });
});
