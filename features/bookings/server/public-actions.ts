"use server";

import { and, eq, sql } from "drizzle-orm";
import { getLocale } from "next-intl/server";
import { headers } from "next/headers";
import { fromDrizzle } from "pg-boss";
import { getDb, type Tx } from "@/db/client";
import { attendee, booking } from "@/db/schema";
import { fieldErrors } from "@/lib/actions";
import { clientIp, overAddressLimit, overLimit } from "@/lib/security/public-limits";
import { externalBusyFor } from "@/features/calendars/server/runtime";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { enqueue } from "@/lib/jobs/enqueue";
import { sealEmail } from "@/lib/jobs/queues";
import { tokenMatches } from "@/lib/ids";
import { verifyCaptcha } from "@/lib/security/captcha";
import { FALLBACK_LOCALE, type Locale } from "@/lib/i18n/config";
import { translator } from "@/lib/i18n/translator";
import { LocationChoiceError, resolveLocation } from "../location";
import { cancelBookingSchema, type CreateBookingPayload, createBookingSchema, holdSchema, sendBookerCodeSchema } from "../schemas";
import { emailAllowed } from "../email-domains";
import { type BlockedRole, findBlockedEmail, recordBlocked } from "@/features/blocklist/server/check";
import { queueCreatedEffects } from "./after-create";
import { bookingPagePath } from "./booking-path";
import { BookerCodeUsed, checkBookerCode, consumeBookerCode, sendBookerCode } from "./verify-email";
import { answersSchema, type Answers } from "../responses";
import { bookingRedirectUrl } from "../redirect";
import { isUsablePrivateLink } from "@/features/event-types/server/private-links";
import { resolveCaptcha } from "@/features/instance/defaults";
import { getInstanceSettings } from "@/features/instance/server/service";
import { cancelSeat, findSeat } from "./decisions";
import { buildBookingEmails } from "./notifications";
import { BookingFailure, cancelByAttendee, cancelSeriesByAttendee, createBooking, findBookingById, holdSlot } from "./service";
import { narrowToRouted, routedHostsFor, routingResponseFor } from "./routed-hosts";
import { resolveBookingTarget, type TargetKey } from "./targets";
import { loadPaymentConfig, paymentFetch } from "@/features/payments/server/config";
import { CheckoutFailure, holdForPayment, startCheckout } from "@/features/payments/server/service";
import { enqueueInTx } from "@/features/payments/server/runtime";
import { bookingPaused } from "@/features/hosted/server/account";
import { visitorPausedText } from "@/features/hosted/server/pause";
import { organizationAppUrl } from "@/lib/tenant/origin";

/**
 * Public (unauthenticated) booking actions. Every input is validated here; ownership is
 * established by username + slug, and booking changes by the manage token (BKG-011).
 */

export type PublicResult<T = undefined> =
  | ({ ok: true } & (T extends undefined ? object : { data: T }))
  | { ok: false; message: string; fieldErrors?: Record<string, string> };

const TOO_MANY = { ok: false as const, message: "Too many requests. Please wait a minute and try again." };

const FAILURE_MESSAGES: Record<string, string> = {
  SLOT_UNAVAILABLE: "Sorry, that time was just taken. Please pick another one.",
  INVALID_DURATION: "That duration isn't available for this event.",
  TOO_MANY_GUESTS: "Too many guests for this event.",
  DUPLICATE: "This booking was already submitted. Check your email for the confirmation.",
  NO_SCHEDULE: "This host hasn't set up their availability yet.",
  RESCHEDULE_NOT_ALLOWED: "This booking can no longer be rescheduled.",
  NOT_FOUND: "We couldn't find this booking.",
  ALREADY_CANCELLED: "This booking is already cancelled.",
  IN_PAST: "This meeting has already taken place.",
  LINK_INVALID: "This booking link is invalid, expired or has already been used.",
  NOT_ALLOWED: "The host doesn't allow changing this booking online anymore. Please contact them directly.",
  BOOKER_LIMIT: "You already have the maximum number of upcoming bookings for this event. Reschedule your existing booking instead.",
  EMAIL_DOMAIN: "Bookings from this email address are not accepted for this event.",
  // ADM-015: the server's blocklist, worded so it does not say there is one.
  BLOCKED: "This email address can't be used to book here.",
  BLOCKED_GUEST: "A guest's email address can't be used to book here.",
  INVALID_RECURRENCE: "That number of occurrences isn't available for this event.",
  REASON_REQUIRED: "Please give a reason for cancelling.",
};

const failureMessage = (error: BookingFailure, fallback: string) => {
  if (error.code === "PAUSED") return visitorPausedText();
  return (error.code === "BLOCKED" && error.detail === "guest" ? FAILURE_MESSAGES.BLOCKED_GUEST : FAILURE_MESSAGES[error.code]) ?? fallback;
};

/** The refusal of a paused organization (ADR-0024), asked before any work is done or email sent. */
async function pausedRefusal(db: ReturnType<typeof getDb>): Promise<{ ok: false; message: string } | null> {
  return (await bookingPaused(db)) ? { ok: false, message: visitorPausedText() } : null;
}

/** ADM-015, checked early so a blocked address gets no code email and costs no booking work; `createBooking` checks again. */
async function blockedMessage(db: ReturnType<typeof getDb>, people: { email: string; role: BlockedRole }[], eventTypeId: string): Promise<string | null> {
  const match = await findBlockedEmail(db, people);
  if (!match) return null;
  await recordBlocked(db, match, { now: Date.now(), eventTypeId });
  return match.role === "guest" ? FAILURE_MESSAGES.BLOCKED_GUEST : FAILURE_MESSAGES.BLOCKED;
}
const PAYMENT_UNAVAILABLE = "Payment couldn't be started. Please try again in a moment.";

async function resolve(key: TargetKey) {
  const db = getDb();
  const target = await resolveBookingTarget(db, key);
  return target ? { db, target, host: target.host, eventType: target.eventType } : null;
}

export async function holdSlotAction(raw: unknown): Promise<PublicResult> {
  if (await overAddressLimit("hold", clientIp(await headers()))) return TOO_MANY;
  const parsed = holdSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: "Invalid request." };
  const target = await resolve(parsed.data);
  if (!target) return { ok: false, message: FAILURE_MESSAGES.NOT_FOUND };
  const paused = await pausedRefusal(target.db);
  if (paused) return paused;
  // Holds are per host; a team slot's host is only known at booking time, so none is taken.
  if (target.target.hosts) return { ok: true };
  if (target.eventType.linkOnly && !(await isUsablePrivateLink(target.db, target.eventType.id, parsed.data.link, Date.now()))) {
    return { ok: false, message: FAILURE_MESSAGES.LINK_INVALID };
  }
  try {
    await holdSlot(target.db, {
      host: target.host,
      eventType: target.eventType,
      start: parsed.data.start,
      durationMin: parsed.data.duration,
      token: parsed.data.holdToken,
      now: Date.now(),
      externalBusy: externalBusyFor(target.host, target.eventType.id),
    });
  } catch (error) {
    if (error instanceof BookingFailure) return { ok: false, message: failureMessage(error, "Unavailable.") };
    throw error;
  }
  return { ok: true };
}

type CreateResult = PublicResult<{ redirect: string; external?: boolean; uid: string; status: string }>;

/** Answers validated against the event type's own questions (EVT-009). */
function validateAnswers(questions: Parameters<typeof answersSchema>[0], raw: unknown): { ok: true; answers: Answers } | { ok: false; result: CreateResult } {
  const parsed = answersSchema(questions).safeParse(raw);
  if (parsed.success) return { ok: true, answers: parsed.data };
  const errors = Object.fromEntries(parsed.error.issues.map((i) => [`answers.${String(i.path[0])}`, i.message]));
  return { ok: false, result: { ok: false, message: "Please check the form.", fieldErrors: errors } };
}

const CODE_ERROR = "That code is not right or has expired.";
const CODE_REFUSED = { ok: false as const, message: "Please check the form.", fieldErrors: { emailCode: CODE_ERROR } };

/** Sends the booker a six-digit code for an event type that verifies email addresses (EVT-022). */
/** The request locale; outside a request (jobs, scripts) there is none, so the default applies. */
async function requestLocale(): Promise<Locale> {
  try {
    return (await getLocale()) as Locale;
  } catch {
    return FALLBACK_LOCALE;
  }
}

export async function sendBookerCodeAction(raw: unknown): Promise<PublicResult> {
  if (await overAddressLimit("bookerCodeIp", clientIp(await headers()))) return TOO_MANY;
  const parsed = sendBookerCodeSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: "Enter a valid email.", fieldErrors: fieldErrors(parsed.error) };
  const { email } = parsed.data;
  const target = await resolve(parsed.data);
  if (!target) return { ok: false, message: "This booking page is not available." };
  const paused = await pausedRefusal(target.db);
  if (paused) return paused;
  const { eventType } = target;
  if (!eventType.requiresBookerEmailVerification) return { ok: false, message: "This event doesn't ask for an email code." };
  if (!emailAllowed(eventType.emailDomainRule, email)) return { ok: false, message: FAILURE_MESSAGES.EMAIL_DOMAIN };
  const blocked = await blockedMessage(target.db, [{ email, role: "booker" }], eventType.id);
  if (blocked) return { ok: false, message: blocked };
  if (await overLimit("bookerCode", email)) return TOO_MANY;
  const { code } = await sendBookerCode(target.db, { eventTypeId: eventType.id, email, now: Date.now() });
  const path = await bookingPagePath(target.db, eventType.id, target.host.id);
  const env = getEnv();
  const locale = await requestLocale();
  const t = translator(locale, "email");
  await enqueue(
    "emailSend",
    sealEmail(cipherFromEnv(env), {
      to: email,
      template: "workflow",
      props: {
        subject: t("bookerCode.subject", { code }),
        body: t("bookerCode.body", { code }),
        // The booking page the code is for; without one, no button (the app's home is not the booker's page).
        ...(path && { bookingUrl: `${await organizationAppUrl()}${path}` }),
        // Its button in the same language as its words.
        locale,
      },
    }),
  );
  return { ok: true };
}

/** A reschedule is trusted when it carries the booking's valid manage token. */
/**
 * EVT-022: a reschedule through the booking's own link skips the email code, but only for the
 * address that booking was verified with; another email needs its own code.
 */
async function rescheduleKeepsVerifiedEmail(
  db: ReturnType<typeof getDb>,
  ref: { uid: string; token: string } | undefined,
  email: string,
): Promise<boolean> {
  if (!ref) return false;
  const [row] = await db.select({ id: booking.id, hash: booking.manageTokenHash }).from(booking).where(eq(booking.uid, ref.uid));
  if (!row || !tokenMatches(ref.token, row.hash)) return false;
  const [match] = await db
    .select({ id: attendee.id })
    .from(attendee)
    .where(and(eq(attendee.bookingId, row.id), eq(attendee.isGuest, false), sql`lower(${attendee.email}) = ${email.toLowerCase()}`))
    .limit(1);
  return Boolean(match);
}

export async function createBookingAction(raw: CreateBookingPayload): Promise<CreateResult> {
  const parsed = createBookingSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: "Please check the form.", fieldErrors: fieldErrors(parsed.error) };
  const input = parsed.data;
  if ((await overAddressLimit("book", clientIp(await headers()))) || (await overLimit("bookPerEmail", input.booker.email))) {
    return TOO_MANY;
  }

  const env = getEnv();
  // The organization's choice, else CAPTCHA (ADM-007).
  const captcha = resolveCaptcha(await getInstanceSettings(getDb()), env.CAPTCHA);
  if (captcha === "altcha" && !(await verifyCaptcha(getDb(), env.AUTH_SECRET, input.captcha))) {
    return { ok: false, message: "We couldn't verify this request. Please try again." };
  }
  // Guests get emails too: each address has its own "as guest" limit, so the form can't be used to
  // mail-bomb someone — and listing someone as a guest never uses up their own booking quota.
  for (const guest of new Set(input.guests.map((g) => g.toLowerCase()))) {
    if (await overLimit("bookAsGuest", guest)) return TOO_MANY;
  }
  const target = await resolve(input);
  if (!target) return { ok: false, message: "This booking page is not available." };
  const paused = await pausedRefusal(target.db);
  if (paused) return paused;
  // RTE-007: a routed response narrows the pool to the members its route chose (after TEAM-018, before sticky).
  const routed = target.target.hosts ? await routedHostsFor(target.db, input.routing, target.eventType.id) : null;
  let teamHosts = target.target.hosts;
  if (teamHosts && routed) {
    teamHosts = narrowToRouted(teamHosts, routed.hosts);
    if (teamHosts === target.target.hosts) logger.warn("routing.routed_hosts_gone", { responseId: routed.responseId, eventTypeId: target.eventType.id });
  }
  const answers = validateAnswers(target.eventType.questions, input.responses);
  if (!answers.ok) return answers.result;
  // EVT-009: a split name field asks for both parts and stores them next to the joined name.
  let booker = input.booker;
  if (target.eventType.splitName) {
    const { firstName, lastName } = input.booker;
    if (!firstName || !lastName) {
      return {
        ok: false,
        message: "Please check the form.",
        fieldErrors: { ...(!firstName && { "booker.firstName": "First name is required" }), ...(!lastName && { "booker.lastName": "Last name is required" }) },
      };
    }
    booker = { ...input.booker, name: `${firstName} ${lastName}` };
  }
  let location;
  try {
    location = resolveLocation(
      target.eventType.locations,
      { index: input.locationIndex, phone: input.phone },
      { jitsiBaseUrl: getEnv().JITSI_BASE_URL, eventSlug: target.eventType.slug },
    );
  } catch (error) {
    if (error instanceof LocationChoiceError) {
      return error.field === "phone"
        ? { ok: false, message: "Please check the form.", fieldErrors: { phone: "Enter your phone number" } }
        : { ok: false, message: "Please choose a location." };
    }
    throw error;
  }
  if (!emailAllowed(target.eventType.emailDomainRule, input.booker.email)) return { ok: false, message: FAILURE_MESSAGES.EMAIL_DOMAIN };
  const blocked = await blockedMessage(
    target.db,
    [{ email: input.booker.email, role: "booker" }, ...input.guests.map((email) => ({ email, role: "guest" as const }))],
    target.eventType.id,
  );
  if (blocked) return { ok: false, message: blocked };
  // EVT-022: the code is checked (and the attempt counted) now, but used up only with the booking,
  // so a booking that is then refused (limit, slot taken, duplicate) leaves it for the next try.
  let emailCodeId: string | null = null;
  if (target.eventType.requiresBookerEmailVerification && !(await rescheduleKeepsVerifiedEmail(target.db, input.reschedule, input.booker.email))) {
    emailCodeId =
      input.emailCode === undefined
        ? null
        : await checkBookerCode(target.db, { eventTypeId: target.eventType.id, email: input.booker.email, code: input.emailCode, now: Date.now() });
    if (!emailCodeId) return CODE_REFUSED;
  }
  const cipher = cipherFromEnv(getEnv());
  // PAY-002: a paid event type needs the instance's payment account before anything is held.
  const payments = target.eventType.priceAmount && !input.reschedule ? await loadPaymentConfig(target.db, getEnv(), cipher) : null;
  if (target.eventType.priceAmount && !input.reschedule && !payments) {
    logger.warn("payment.not_configured", { eventTypeId: target.eventType.id });
    return { ok: false, message: PAYMENT_UNAVAILABLE };
  }
  try {
    const created = await createBooking(target.db, {
      host: target.host,
      eventType: target.eventType,
      start: input.start,
      durationMin: input.duration,
      booker: { ...booker, phone: location?.kind === "phone_attendee" ? input.phone : undefined },
      guests: input.guests.filter((g) => g !== input.booker.email),
      notes: input.notes,
      idempotencyKey: input.idempotencyKey,
      holdToken: input.holdToken,
      reschedule: input.reschedule,
      location,
      now: Date.now(),
      externalBusy: externalBusyFor(target.host, target.eventType.id),
      ...(teamHosts && {
        hosts: teamHosts,
        hostsLabel: target.target.displayName,
        externalBusyFor: (hostId: string) => externalBusyFor(teamHosts.find((h) => h.host.id === hostId)!.host, target.eventType.id),
      }),
      routingFormResponseId: await routingResponseFor(target.db, input.routing, target.eventType.id),
      responses: answers.answers,
      utm: input.utm ?? null,
      source: input.embed ? "embed" : "web",
      privateLinkToken: input.link,
      recurringCount: input.recurringCount,
      // Side effects (calendar sync, meeting links, emails) are queued in the same transaction.
      onCommit: async (tx, result) => {
        if (emailCodeId) await consumeBookerCode(tx, emailCodeId, Date.now());
        await queueCreatedEffects(tx, result, { cipher, enqueue });
        // PAY-003: the hold and its end are written with the booking, before the checkout opens.
        if (result.booking.status === "awaiting_payment" && payments) {
          await holdForPayment(tx, enqueueInTx, {
            bookingId: result.booking.id,
            provider: payments.adapter.id,
            amount: target.eventType.priceAmount!,
            currency: target.eventType.priceCurrency!,
            holdUntil: Date.now() + getEnv().PAYMENT_HOLD_MINUTES * 60_000,
          });
        }
      },
    });
    const b = created.booking;
    const et = target.eventType;
    if (b.status === "awaiting_payment" && payments) {
      try {
        const { redirectUrl } = await startCheckout(
          { db: target.db, cipher, config: payments, fetch: paymentFetch, enqueue: enqueueInTx, now: Date.now, appUrl: await organizationAppUrl() },
          { bookingId: b.id, token: created.token, locale: input.booker.locale },
        );
        return { ok: true, data: { redirect: redirectUrl, external: true, uid: b.uid, status: b.status } };
      } catch (error) {
        if (error instanceof CheckoutFailure) return { ok: false, message: PAYMENT_UNAVAILABLE };
        throw error;
      }
    }
    const external =
      et.redirectUrl && !created.previous
        ? bookingRedirectUrl(et.redirectUrl, et.redirectForwardParams, {
            uid: b.uid,
            title: b.title,
            start: b.startAt.getTime(),
            end: b.endAt.getTime(),
            status: b.status,
            eventSlug: et.slug,
            name: input.booker.name,
            email: input.booker.email,
          })
        : null;
    if (external) return { ok: true, data: { redirect: external, external: true, uid: b.uid, status: b.status } };
    return {
      ok: true,
      data: { redirect: `/booking/${b.uid}?token=${encodeURIComponent(created.token)}&new=1${input.embed ? "&embed=1" : ""}`, uid: b.uid, status: b.status },
    };
  } catch (error) {
    if (error instanceof BookingFailure) return { ok: false, message: failureMessage(error, "Booking failed.") };
    // A concurrent booking used the same code first; this one rolled back.
    if (error instanceof BookerCodeUsed) return CODE_REFUSED;
    throw error;
  }
}

export async function cancelBookingAction(raw: unknown): Promise<PublicResult> {
  if (await overAddressLimit("cancel", clientIp(await headers()))) return TOO_MANY;
  const parsed = cancelBookingSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: "Invalid request." };
  const { scope, ...input } = parsed.data;
  const onCommit = (tx: Tx, cancelled: { id: string }) =>
    enqueue("bookingProcess", { bookingId: cancelled.id, event: "cancelled" }, { db: fromDrizzle(tx, sql) }).then(() => undefined);
  try {
    const db = getDb();
    // A seat token cancels only that seat (EVT-012).
    const [row] = await db.select({ id: booking.id }).from(booking).where(eq(booking.uid, input.uid));
    const seat = row ? await findSeat(db, row.id, input.token) : null;
    if (seat && row) {
      const details = await findBookingById(db, row.id);
      const appUrl = await organizationAppUrl();
      await cancelSeat(db, {
        uid: input.uid,
        token: input.token,
        reason: input.reason,
        now: Date.now(),
        onCommit: async (tx, b, cancelledSeat, last) => {
          // The last seat cancels the booking (full cleanup through the job; the booking keeps the
          // reason). Otherwise only this seat and the host are told, with the seat's reason; the
          // seat row is gone by then, so emails are built here.
          if (last || !details) {
            await enqueue("bookingProcess", { bookingId: b.id, event: "cancelled" }, { db: fromDrizzle(tx, sql) });
            return;
          }
          const cipher = cipherFromEnv(getEnv());
          const emails = buildBookingEmails({ kind: "cancelled", details: { ...details, booking: b }, seat: cancelledSeat, ...(input.reason && { reason: input.reason }) }, appUrl, Date.now());
          for (const email of emails) await enqueue("emailSend", sealEmail(cipher, email), { db: fromDrizzle(tx, sql) });
        },
      });
      return { ok: true };
    }
    if (scope === "series") await cancelSeriesByAttendee(db, { ...input, now: Date.now(), onCommit });
    else await cancelByAttendee(db, { ...input, now: Date.now(), onCommit });
    return { ok: true };
  } catch (error) {
    if (error instanceof BookingFailure) {
      const message = failureMessage(error, "Cancellation failed.");
      // The form shows a missing reason under its field.
      return error.code === "REASON_REQUIRED" ? { ok: false, message, fieldErrors: { reason: message } } : { ok: false, message };
    }
    throw error;
  }
}
