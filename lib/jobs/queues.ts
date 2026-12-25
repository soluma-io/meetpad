import { z } from "zod";
import type { Cipher } from "@/lib/crypto/encryption";

/**
 * Queue catalogue (ADR-0005). Every queue has a typed, validated payload and explicit retry
 * policy. Handlers live in /jobs and must be idempotent (pg-boss is at-least-once).
 */

const url = z.string().url().max(2048);
const name = z.string().max(200);

const calendarPart = z.object({ method: z.enum(["REQUEST", "CANCEL", "PUBLISH"]), content: z.string().max(200_000) });
/**
 * `checked`: a yes/no answer, which the worker words in the reader's language. `value` holds it in
 * English too, for a worker older than 0.54.6 (it drops `checked`).
 */
const answers = z.array(z.object({ label: z.string().max(200), value: z.string().max(2000), checked: z.boolean().optional() })).max(30);
/**
 * A calendar connection that stopped working. `providerKind`: a calendar from signing in (named by
 * `signInWith`, when the mail has it) or an ICS feed, whose name the worker words in the reader's
 * language; a brand (Google, Microsoft, a CalDAV host) has none and keeps `provider`. `provider`
 * holds the name in English too, for a worker that doesn't know `providerKind` (it drops it).
 */
const calendarProblem = { provider: z.string().max(100), account: z.string().max(300), url, providerKind: z.enum(["signIn", "feed"]).optional() };
const occurrences = z.array(z.object({ start: z.number().int(), end: z.number().int() })).max(52);
/** Minor units (cents) of an ISO 4217 currency (PAY-002). */
const money = z.number().int().min(0).max(1_000_000_000);
const currency = z.string().regex(/^[A-Z]{3}$/);
/** PAY-005: what the booker paid; only set once the payment came in. */
const paidPart = z.object({ amount: money, currency });

/**
 * What the app's own texts in a booking mail were made from (`booking.wording`): the default title's
 * parts, and the key of a cancel reason the app wrote itself. The worker words them in the language
 * it writes the mail in. `title` and `reason` hold them worded for the reader too, for a worker older
 * than 0.56.0, which drops `wording`. Never a person's own words.
 */
const part = z.string().max(500);
// Unknown fields are dropped and an unknown kind or reason reads as absent, so a mail from a later
// version still sends here, with the words in `title` and `reason`.
const wording = z.object({
  title: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("between"), event: part, host: part, attendee: part }),
      z.object({ kind: z.literal("with"), event: part, host: part }),
    ])
    .optional()
    .catch(undefined),
  reason: z.enum(["account_deleted", "host_removed"]).optional().catch(undefined),
});

/** Everything needed to describe a booking in an email, in the recipient's own settings. */
const bookingView = z.object({
  audience: z.enum(["attendee", "host"]),
  title: z.string().max(500),
  start: z.number().int(),
  end: z.number().int(),
  timeZone: z.string().max(64),
  locale: z.string().max(35),
  hour12: z.boolean(),
  hostName: name,
  attendeeName: name,
  attendeeEmail: z.string().email(),
  location: z.string().max(500).optional(),
  ics: calendarPart,
  /** The booking's uid, sent as the X-Meetpad-Booking header, and the older X-OpenCalendar-Booking (INT-019). */
  bookingUid: z.string().max(64).optional(),
  wording: wording.optional(),
});

/** What an email needs to render. Contains one-time tokens, so it is never stored in clear. */
export const emailContent = z.discriminatedUnion("template", [
  z.object({ template: z.literal("verify-email"), props: z.object({ name, url }) }),
  z.object({ template: z.literal("reset-password"), props: z.object({ name, url }) }),
  z.object({ template: z.literal("magic-link"), props: z.object({ url }) }),
  /**
   * TEAM-002: the link only opens the dashboard; accepting needs the invited, verified email.
   * `signInWith`: with OIDC_ONLY, the provider's button label (AUTH-007).
   */
  z.object({
    template: z.literal("team-invitation"),
    props: z.object({ teamName: name, inviterName: name, role: z.enum(["owner", "admin", "member"]), url, signInWith: name.optional() }),
  }),
  /**
   * An invitation to the instance (Settings > Users): the link opens the sign-in page, where an
   * email link to the invited address creates the account. `signInWith`: as for a team invitation.
   */
  z.object({
    template: z.literal("instance-invitation"),
    props: z.object({ inviterName: name, role: z.enum(["user", "admin"]), url, signInWith: name.optional() }),
  }),
  /**
   * ADM-016: an administrator signed in as the member. Times are shown in the member's time zone
   * and clock; the worker picks their language. `url`: their Settings > Security.
   */
  z.object({
    template: z.literal("impersonation-started"),
    props: z.object({
      name,
      adminName: name,
      mode: z.enum(["read", "write"]),
      reason: z.string().max(500),
      start: z.number().int(),
      end: z.number().int(),
      timeZone: z.string().max(64),
      hour12: z.boolean(),
      url,
    }),
  }),
  /**
   * Self-serve (ADR-0024): where an organization's trial or plan stands, to its administrators.
   * `date`: the day the trial ends, or the data is deleted (absent on `ended` when it is kept).
   */
  z.object({
    template: z.literal("hosted-lifecycle"),
    props: z.object({
      stage: z.enum(["welcome", "calendar", "ending", "ended", "deletion"]),
      organizationName: name,
      url,
      date: z.number().int().optional(),
      timeZone: z.string().max(64),
    }),
  }),
  /** ADR-0024: proves the address of someone signing an organization up. */
  z.object({ template: z.literal("signup-code"), props: z.object({ code: z.string().regex(/^\d{6}$/), url, locale: z.string().max(35) }) }),
  /** ADR-0024: where an address can sign in (none: how to start). Asked for on the sign-up host's sign-in page. */
  z.object({
    template: z.literal("sign-in-places"),
    props: z.object({ organizations: z.array(z.object({ name, url })).max(20), signupUrl: url, locale: z.string().max(35) }),
  }),
  z.object({
    template: z.literal("booking-scheduled"),
    props: bookingView.extend({
      /** Omitted for a host whose own calendar already holds the event (no duplicate invitation). */
      ics: calendarPart.optional(),
      rescheduled: z.boolean(),
      /** The host accepted a pending booking (BKG-012). */
      accepted: z.boolean().optional(),
      /** The booking moved to another team member (TEAM-002). */
      reassigned: z.boolean().optional(),
      notes: z.string().max(5000).optional(),
      /** Attendee: tokenized manage link. Host: dashboard link. */
      manageUrl: url,
      /** Recurring series: every occurrence (EVT-013). */
      occurrences: occurrences.optional(),
      /** Answers to booking questions, for the host (EVT-009). */
      answers: answers.optional(),
      payment: paidPart.optional(),
    }),
  }),
  z.object({
    /** A booking waits for the host's confirmation (NTF-004). */
    template: z.literal("booking-requested"),
    props: bookingView.omit({ ics: true }).extend({
      manageUrl: url,
      /** Host only: signed one-click links to the decision page (BKG-012). */
      acceptUrl: url.optional(),
      rejectUrl: url.optional(),
      notes: z.string().max(5000).optional(),
      answers: answers.optional(),
      occurrences: occurrences.optional(),
      payment: paidPart.optional(),
    }),
  }),
  z.object({
    template: z.literal("booking-rejected"),
    props: bookingView.omit({ ics: true }).extend({
      reason: z.string().max(1000).optional(),
      rebookUrl: url.optional(),
      /** PAY-004: a declined paid booking is refunded in full. */
      refund: z.object({ amount: money, refunded: money, currency }).optional(),
    }),
  }),
  z.object({
    /**
     * Email workflow step (NTF-005): already rendered plain text. Its one button opens the booking
     * (`bookingUrl`), else the form's responses (`responsesUrl`, for a form's owner), else a member's
     * own event type (`eventTypeUrl`); with none, the mail has no page of its own and no button.
     */
    template: z.literal("workflow"),
    props: z.object({
      subject: z.string().max(200),
      body: z.string().max(20_000),
      bookingUrl: url.optional(),
      responsesUrl: url.optional(),
      eventTypeUrl: url.optional(),
      ics: calendarPart.optional(),
      /** The reader's language, for the button (and `update`'s words); without it, their account's or the instance's. */
      locale: z.string().max(35).optional(),
      /**
       * A booking's location changed or guests were added (BKG-016): the worker words the mail from
       * this in the reader's language. `subject` and `body` hold it in English, for a worker older
       * than 0.54.6, which drops `update` and `locale`.
       */
      update: z
        .object({
          change: z.enum(["location", "guests"]),
          title: z.string().max(500),
          start: z.number().int(),
          end: z.number().int(),
          timeZone: z.string().max(64),
          hour12: z.boolean(),
          location: z.string().max(500).optional(),
          /** The title's parts, as for the booking mails; `title` holds it worded for the reader. */
          wording: wording.pick({ title: true }).optional(),
        })
        .optional(),
    }),
  }),
  /**
   * A team's managed event type took a member's address: theirs was renamed and hidden. The worker
   * words it in the member's language. `url`: their event type's editor.
   */
  z.object({
    template: z.literal("event-type-renamed"),
    props: z.object({ oldSlug: z.string().max(100), newSlug: z.string().max(100), url }),
  }),
  z.object({
    template: z.literal("integration-error"),
    /** `signInWith`: the connection comes from signing in (INT-017); signing in again with it reconnects. */
    props: z.object({ name, ...calendarProblem, signInWith: name.optional() }),
  }),
  z.object({
    /** INT-012: every read of a calendar has failed for a while; its times count as busy until one works. */
    template: z.literal("calendar-unreadable"),
    /** `signInWith`: the sign-in provider the calendar comes from (INT-017), for its name. */
    props: z.object({ name, ...calendarProblem, signInWith: name.optional() }),
  }),
  z.object({
    /** BKG-010: the host asks the booker to pick a new time; the booking stays until they do. */
    template: z.literal("reschedule-requested"),
    props: bookingView.omit({ ics: true }).extend({
      message: z.string().max(500).optional(),
      /** The booking page in reschedule mode, with the booker's manage token. */
      rescheduleUrl: url,
      /** Tokenized manage page (keep or cancel the booking instead). */
      manageUrl: url,
    }),
  }),
  z.object({
    template: z.literal("booking-cancelled"),
    props: bookingView.extend({
      /** Omitted for the host when only one seat left a seated booking. */
      ics: calendarPart.optional(),
      cancelledBy: z.enum(["attendee", "host", "system"]),
      reason: z.string().max(1000).optional(),
      /** A handed-over booking: the new host's name; the template words it in the recipient's language. Older jobs carry `reason` instead. */
      handedOverTo: z.string().max(200).optional(),
      /** Set when the host asks the attendee to pick a new time. */
      rebookUrl: url.optional(),
      /** PAY-004: a paid booking's refund as decided before the email was built; `refunded` 0 means none. */
      refund: z.object({ amount: money, refunded: money, currency }).optional(),
    }),
  }),
]);

export type EmailContent = z.infer<typeof emailContent>;
/** `replyTo` (Soluma): the other party of a booking, so replies don't go to the no-reply sender. */
export type EmailRequest = EmailContent & { to: string; replyTo?: string; fromName?: string };

const fromName = z.string().max(60);

/**
 * Stored job payload: the recipient in clear (for debugging and dead-letter triage) and the
 * template props sealed with AES-256-GCM, so sign-in/reset links in pgboss.job are useless to
 * anyone reading the database or a backup (NFR-007).
 */
export const emailJobPayload = z.object({
  to: z.string().email(),
  /** In clear like `to` (an address only); absent for account mail and for jobs queued before it existed. */
  replyTo: z.string().email().optional(),
  /** Display name for the From header (workflow email steps); in clear like the addresses. */
  fromName: fromName.optional(),
  // Derived from the content schema so a new template can't be forgotten here.
  template: z.enum(emailContent.options.map((o) => o.shape.template.value) as [EmailContent["template"], ...EmailContent["template"][]]),
  sealed: z.string().min(1),
});

export type EmailJobPayload = z.infer<typeof emailJobPayload>;

export function sealEmail(cipher: Cipher, request: EmailRequest): EmailJobPayload {
  const { to, replyTo, fromName, ...content } = request;
  const parsed = emailContent.parse(content);
  return emailJobPayload.parse({ to, ...(replyTo && { replyTo }), ...(fromName && { fromName }), template: parsed.template, sealed: cipher.encrypt(JSON.stringify(parsed.props)) });
}

export function openEmail(cipher: Cipher, payload: EmailJobPayload): EmailRequest {
  const props: unknown = JSON.parse(cipher.decrypt(payload.sealed));
  return { to: payload.to, ...(payload.replyTo && { replyTo: payload.replyTo }), ...(payload.fromName && { fromName: payload.fromName }), ...emailContent.parse({ template: payload.template, props }) };
}

/**
 * Side effects of a booking change (calendar sync, meetings, then emails). Enqueued inside the
 * booking transaction so a committed booking always gets its side effects (outbox semantics).
 * The manage token (created bookings only) is sealed, never stored in clear.
 */
/**
 * `reassigned`: a team booking got a new host when a member left the team (TEAM-002).
 * `updated`: the location or the guest list changed, time and uid kept (BKG-016).
 */
export const BOOKING_EVENTS = ["created", "rescheduled", "cancelled", "requested", "accepted", "rejected", "reassigned", "updated"] as const;
export type BookingEvent = (typeof BOOKING_EVENTS)[number];

export const bookingProcessPayload = z.object({
  bookingId: z.string().min(1).max(64),
  event: z.enum(BOOKING_EVENTS),
  previousBookingId: z.string().max(64).optional(),
  sealedToken: z.string().max(500).optional(),
  rebookUrl: url.optional(),
  /** Seated events (EVT-012): the seat that was added or cancelled; others aren't emailed. */
  seatAttendeeId: z.string().max(64).optional(),
  /** The seat joined an existing booking: nothing to sync and no new workflows/webhooks. */
  seatJoined: z.boolean().optional(),
  /** Recurring series (EVT-013): `bookingId` is the first occurrence. */
  seriesId: z.string().max(64).optional(),
  /** `reassigned`: the host who handed the booking over; told by email (TEAM-011). */
  previousOrganizerId: z.string().max(64).optional(),
  /** `updated`: what changed (BKG-016). */
  change: z.enum(["location", "guests"]).optional(),
  /** `updated` (guests): the attendee rows just added; they get the normal confirmation. */
  addedAttendeeIds: z.array(z.string().max(64)).max(10).optional(),
  /** `updated` (location): the location before the change; by the time the job runs the row holds the new one. */
  previousLocation: z.object({ kind: z.string().max(40), value: z.string().max(500).nullable() }).nullable().optional(),
  /** `created`/`requested` after the payment came in (PAY-005): also fires BOOKING_PAID. */
  paid: z.boolean().optional(),
});
export type BookingProcessPayload = z.infer<typeof bookingProcessPayload>;

/** Webhook delivery (API-003): the payload lives in `webhook_delivery`, the job only points to it. */
export const webhookDeliverPayload = z.object({ deliveryId: z.string().min(1).max(64) });

/**
 * One workflow step for one booking (NTF-005). Timed steps are delayed jobs; when they fire they
 * re-check that the booking is still active and still starts at `expectedStart`, so reschedules
 * and cancellations need no cleanup.
 */
export const workflowRunPayload = z
  .object({
    workflowId: z.string().min(1).max(64),
    /** The step to run; jobs queued before multi-step workflows carry none and start at the first. */
    position: z.number().int().min(0).max(19).default(0),
    /** From position 1 on: the step id the previous step saw, so an edited workflow stops the chain. */
    stepId: z.string().min(1).max(64).optional(),
    bookingId: z.string().min(1).max(64).optional(),
    /** Form-triggered workflows run for a routing form response instead of a booking. */
    responseId: z.string().min(1).max(64).optional(),
    expectedStart: z.number().int().optional(),
  })
  .refine((v) => (v.bookingId === undefined) !== (v.responseId === undefined), { message: "exactly one of bookingId and responseId" })
  .refine((v) => (v.expectedStart !== undefined) === (v.bookingId !== undefined), { message: "expectedStart goes with bookingId" });

/** One SMS to send (NTF-009). The body is sealed like email props; the number is in clear for triage. */
export const smsSendPayload = z.object({ to: z.string().regex(/^\+[1-9]\d{6,14}$/), sealedBody: z.string().min(1) });

/** Fires at a booking's end: MEETING_ENDED webhooks (API-001). */
export const bookingEndedPayload = z.object({ bookingId: z.string().min(1).max(64), expectedEnd: z.number().int() });

/** Fires at a booking's start: MEETING_STARTED webhooks (API-014). */
export const bookingStartedPayload = z.object({ bookingId: z.string().min(1).max(64), expectedStart: z.number().int() });

/** Fires after the grace period of a routing form submission that sent the visitor to an event type (API-014). */
export const formNoBookingPayload = z.object({ responseId: z.string().min(1).max(64) });

/**
 * Delegated calendar connections (INT-020): everyone in a delegation's domain (fans out one job
 * per person), or one person (sign-up, a changed address).
 */
export const delegationProvisionPayload = z.union([
  z.object({ delegationId: z.string().min(1).max(64) }).strict(),
  z.object({ userId: z.string().min(1).max(64) }).strict(),
]);
/** PAY-003: at the end of an unpaid booking's hold, ask the provider and release the slot if unpaid. */
export const paymentExpirePayload = z.object({ paymentId: z.string().min(1).max(64) });

/** PAY-004: issue the refund already decided and recorded on the payment row. */
export const paymentRefundPayload = z.object({ paymentId: z.string().min(1).max(64) });

/** PAY-004: tells the booker of a decided refund if nobody has by now (the fallback). */
export const paymentTellPayload = z.object({ paymentId: z.string().min(1).max(64) });

/**
 * An event for the hosted service's control plane (ADR-0023, Stage 5), POSTed signed to
 * PLATFORM_EVENTS_URL. The body is fixed when the event is queued; the job carries its organization.
 */
export const PLATFORM_EVENT_TYPES = ["organization.created", "organization.suspended", "organization.seats_changed"] as const;
export const platformEventPayload = z.object({
  type: z.enum(PLATFORM_EVENT_TYPES),
  /** Milliseconds since the epoch. */
  occurredAt: z.number().int(),
  data: z.record(z.string(), z.unknown()),
});

export const QUEUES = {
  emailSend: {
    name: "email.send",
    deadLetter: "email.send.dead",
    schema: emailJobPayload,
    // ~1s, 2s, 4s … capped at 30 min: 22 tries over ≈ 5.6–6.1 h, so a server that refuses for now
    // (a 4xx reply: rate limit, greylisting) is asked again for hours. A 5xx reply ends at once (the
    // handler sends the job to the dead-letter queue). Finished jobs are deleted after an hour.
    options: { notify: true, retryLimit: 21, retryDelay: 1, retryBackoff: true, retryDelayMax: 1800, deleteAfterSeconds: 3600 },
  },
  /**
   * The sign-up host's own mail (ADR-0024): codes and the list of a person's organizations. It
   * belongs to no organization, so it has its own queue and is sent as MeetPad itself.
   */
  signupEmail: {
    name: "signup.email",
    deadLetter: "signup.email.dead",
    schema: emailJobPayload,
    // A code lives 10 minutes: retries stop soon after.
    options: { notify: true, retryLimit: 6, retryDelay: 1, retryBackoff: true, retryDelayMax: 300, deleteAfterSeconds: 3600 },
  },
  bookingProcess: {
    name: "booking.process",
    deadLetter: "booking.process.dead",
    schema: bookingProcessPayload,
    // Calendar APIs can be briefly unavailable; the handler itself never double-sends emails.
    options: { notify: true, retryLimit: 5, retryDelay: 5, retryBackoff: true, retryDelayMax: 600, deleteAfterSeconds: 24 * 3600 },
  },
  webhookDeliver: {
    name: "webhook.deliver",
    deadLetter: "webhook.deliver.dead",
    schema: webhookDeliverPayload,
    // 11 attempts: 1 min, 2, 4 … capped at 6 h — spans ≈ 24 h (API-003).
    options: { notify: true, retryLimit: 10, retryDelay: 60, retryBackoff: true, retryDelayMax: 6 * 3600, deleteAfterSeconds: 7 * 24 * 3600 },
  },
  workflowRun: {
    name: "workflow.run",
    deadLetter: "workflow.run.dead",
    schema: workflowRunPayload,
    options: { notify: true, retryLimit: 5, retryDelay: 30, retryBackoff: true, retryDelayMax: 1800, deleteAfterSeconds: 7 * 24 * 3600 },
  },
  smsSend: {
    name: "sms.send",
    deadLetter: "sms.send.dead",
    schema: smsSendPayload,
    options: { notify: true, retryLimit: 8, retryDelay: 1, retryBackoff: true, retryDelayMax: 600, deleteAfterSeconds: 3600 },
  },
  bookingEnded: {
    name: "booking.ended",
    deadLetter: "booking.ended.dead",
    schema: bookingEndedPayload,
    options: { retryLimit: 5, retryDelay: 30, retryBackoff: true, deleteAfterSeconds: 7 * 24 * 3600 },
  },
  bookingStarted: {
    name: "booking.started",
    deadLetter: "booking.started.dead",
    schema: bookingStartedPayload,
    options: { retryLimit: 5, retryDelay: 30, retryBackoff: true, deleteAfterSeconds: 7 * 24 * 3600 },
  },
  formNoBooking: {
    name: "form.no-booking",
    deadLetter: "form.no-booking.dead",
    schema: formNoBookingPayload,
    options: { retryLimit: 5, retryDelay: 30, retryBackoff: true, deleteAfterSeconds: 7 * 24 * 3600 },
  },
  delegationProvision: {
    name: "delegation.provision",
    deadLetter: "delegation.provision.dead",
    schema: delegationProvisionPayload,
    // Calls Google or Microsoft: transient failures are retried; the handler is idempotent.
    options: { retryLimit: 5, retryDelay: 30, retryBackoff: true, retryDelayMax: 1800, deleteAfterSeconds: 24 * 3600 },
  },
  paymentExpire: {
    name: "payment.expire",
    deadLetter: "payment.expire.dead",
    schema: paymentExpirePayload,
    options: { retryLimit: 8, retryDelay: 15, retryBackoff: true, retryDelayMax: 900, deleteAfterSeconds: 7 * 24 * 3600 },
  },
  paymentRefund: {
    name: "payment.refund",
    deadLetter: "payment.refund.dead",
    schema: paymentRefundPayload,
    // A refund must not be lost: about 13 hours of retries while the provider is unreachable.
    options: { retryLimit: 12, retryDelay: 30, retryBackoff: true, retryDelayMax: 3 * 3600, deleteAfterSeconds: 30 * 24 * 3600 },
  },
  paymentTell: {
    name: "payment.tell",
    deadLetter: "payment.tell.dead",
    schema: paymentTellPayload,
    // Queued to start well after the booking job's retries (about 3 minutes) have run out.
    options: { retryLimit: 8, retryDelay: 30, retryBackoff: true, retryDelayMax: 1800, deleteAfterSeconds: 7 * 24 * 3600 },
  },
  platformEvent: {
    name: "platform.event",
    deadLetter: "platform.event.dead",
    schema: platformEventPayload,
    // Like a webhook: about a day of retries while the control plane is unreachable.
    options: { notify: true, retryLimit: 10, retryDelay: 60, retryBackoff: true, retryDelayMax: 6 * 3600, deleteAfterSeconds: 7 * 24 * 3600 },
  },
  /** Cron: compares each organization's seats with what the control plane was last told. */
  platformUsage: {
    name: "platform.usage",
    deadLetter: "platform.usage.dead",
    schema: z.object({}).passthrough(),
    options: { retryLimit: 2, retryDelay: 60, deleteAfterSeconds: 3600 },
  },
  /** Cron: the seats MeetPad bills follow the accounts in use (ADR-0024). */
  billingSeats: {
    name: "billing.seats",
    deadLetter: "billing.seats.dead",
    schema: z.object({}).passthrough(),
    options: { retryLimit: 2, retryDelay: 60, deleteAfterSeconds: 3600 },
  },
  /** Cron: looks each custom domain's TXT record up again (ADR-0023, Stage 7). */
  domainRecheck: {
    name: "domains.recheck",
    deadLetter: "domains.recheck.dead",
    schema: z.object({}).passthrough(),
    options: { retryLimit: 2, retryDelay: 300, deleteAfterSeconds: 3600 },
  },
  /** Cron: self-serve organizations' emails, funnel steps and deletion (ADR-0024). */
  hostedLifecycle: {
    name: "hosted.lifecycle",
    deadLetter: "hosted.lifecycle.dead",
    schema: z.object({}).passthrough(),
    options: { retryLimit: 2, retryDelay: 60, deleteAfterSeconds: 3600 },
  },
  maintenance: {
    name: "maintenance.prune-auth",
    deadLetter: "maintenance.prune-auth.dead",
    schema: z.object({}).passthrough(),
    options: { retryLimit: 2, retryDelay: 60, deleteAfterSeconds: 3600 },
  },
} as const;

/** Cron schedules registered by the worker role. */
export const SCHEDULES = [
  { queue: QUEUES.maintenance.name, cron: "*/15 * * * *" },
  { queue: QUEUES.platformUsage.name, cron: "*/15 * * * *" },
  { queue: QUEUES.billingSeats.name, cron: "7,22,37,52 * * * *" },
  { queue: QUEUES.domainRecheck.name, cron: "23 * * * *" },
  { queue: QUEUES.hostedLifecycle.name, cron: "41 * * * *" },
] as const;

export type QueueKey = keyof typeof QUEUES;
export type QueuePayload<K extends QueueKey> = z.infer<(typeof QUEUES)[K]["schema"]>;
