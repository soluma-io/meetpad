import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { attendee, booking, bookingHost, payment, paymentSettings, user } from "@/db/schema";
import { queueCreatedEffects } from "@/features/bookings/server/after-create";
import {
  cancelByAttendee,
  cancelByHost,
  countHostBookings,
  createBooking,
  findBookingById,
  findHostBookingTab,
  listHostBookings,
} from "@/features/bookings/server/service";
import { loadDashboard } from "@/features/dashboard/server/overview";
import type { IntegrationDeps } from "@/features/calendars/server/credentials";
import { DEFAULT_EVENT_TYPE, eventTypeFormSchema } from "@/features/event-types/schemas";
import { createEventType, type EventTypeView, findPublicEventType, findPublicHost, type PublicHost } from "@/features/event-types/server/service";
import { loadPaymentConfig, type PaymentConfig, paymentsAvailable, paymentSettingsView, savePaymentSettings } from "@/features/payments/server/config";
import {
  CheckoutFailure,
  closeUnpaidCheckout,
  decideRefund,
  expirePayment,
  holdForPayment,
  sendRefund,
  startCheckout,
  type TxEnqueue,
} from "@/features/payments/server/service";
import { handlePaymentWebhook } from "@/features/payments/server/webhook";
import { ensureDefaultSchedule } from "@/features/schedules/server/service";
import { decideRefundForJob, tellRefund } from "@/features/payments/server/deletion";
import { createBookingProcessHandler } from "@/jobs/booking-process";
import { createCipher } from "@/lib/crypto/encryption";
import { renderEmail } from "@/lib/email/templates";
import { parseEnv } from "@/lib/env";
import { emailJobPayload, openEmail } from "@/lib/jobs/queues";
import { stripe } from "@/lib/payments/stripe";
import { createFakeStripe, type FakeStripe } from "./fakes/stripe";
import { resetDatabase, testDatabase } from "./helpers";

/** Paid bookings end to end on the server (PAY-002…005), against an in-memory Stripe. */

const { db, close } = testDatabase();
afterAll(close);

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.parse("2026-10-01T08:00:00Z");
const MONDAY_10 = Date.parse("2026-10-05T10:00:00Z");
const APP = "https://meet.example";
const booker = { name: "Grace", email: "grace@example.com", timeZone: "UTC", locale: "en" };
const cipher = createCipher({ current: Buffer.alloc(32, 7).toString("base64") });

let fake: FakeStripe;
let config: PaymentConfig;
let jobs: { key: string; payload: Record<string, unknown>; options?: { id?: string; startAfter?: Date } }[];
let now: number;
const enqueue: TxEnqueue = async (_tx, key, payload, options) => void jobs.push({ key, payload: payload as Record<string, unknown>, options });
const deps = () => ({ db, cipher, config, fetch: fake.fetch, enqueue, now: () => now, appUrl: APP });

async function setup(patch: Partial<typeof DEFAULT_EVENT_TYPE> = {}) {
  await resetDatabase(db);
  await db.execute(sql`TRUNCATE "booking", "schedule", "event_type", "slot_reservation", "payment", "payment_settings" CASCADE`);
  await db.insert(user).values({ id: "host1", name: "Ada", email: "ada@example.com", username: "ada", emailVerified: true, timeZone: "UTC" });
  await ensureDefaultSchedule(db, "host1", "UTC");
  await createEventType(
    db,
    "host1",
    eventTypeFormSchema.parse({ ...DEFAULT_EVENT_TYPE, title: "Consultation", slug: "consult", minNoticeMinutes: 0, priceAmount: 5000, priceCurrency: "EUR", ...patch }),
  );
  const host = (await findPublicHost(db, "ada"))!;
  const eventType = (await findPublicEventType(db, host.id, "consult"))!;
  return { host, eventType };
}

/** Books like the booking page: the effects hook seals the manage token and writes the hold. */
async function book(host: PublicHost, eventType: EventTypeView, start = MONDAY_10, queued: string[] = []) {
  return createBooking(db, {
    host,
    eventType,
    start,
    durationMin: 30,
    booker,
    guests: [],
    now,
    onCommit: async (tx, result) => {
      await queueCreatedEffects(tx, result, { cipher, enqueue: (async (key: string) => void queued.push(key)) as never });
      if (result.booking.status === "awaiting_payment") {
        await holdForPayment(tx, enqueue, { bookingId: result.booking.id, provider: "stripe", amount: eventType.priceAmount!, currency: eventType.priceCurrency!, holdUntil: now + 15 * MIN });
      }
    },
  });
}

/** …then the checkout opens. */
async function bookAndCheckout(patch: Partial<typeof DEFAULT_EVENT_TYPE> = {}, start = MONDAY_10) {
  const { host, eventType } = await setup(patch);
  const queued: string[] = [];
  const created = await book(host, eventType, start, queued);
  const checkout = await startCheckout(deps(), { bookingId: created.booking.id, token: created.token, locale: "de" });
  const [row] = await db.select().from(payment).where(eq(payment.bookingId, created.booking.id));
  return { host, eventType, created, checkout, payment: row, queued };
}

async function statusOf(id: string) {
  const [row] = await db.select({ status: booking.status, cancelledBy: booking.cancelledBy }).from(booking).where(eq(booking.id, id));
  return row;
}

beforeEach(() => {
  fake = createFakeStripe();
  config = { adapter: stripe, source: "env", secretKey: "sk_test_x", webhookSecret: fake.secret, mode: "test" };
  jobs = [];
  now = NOW;
});

describe("a paid booking waits for payment", () => {
  it("holds the slot, sends nothing yet and opens a checkout with the price", async () => {
    const { created, checkout, payment: p, queued } = await bookAndCheckout();
    expect(created.booking.status).toBe("awaiting_payment");
    expect(queued).toEqual([]); // no confirmation, calendar event or webhook before payment
    const [hostRow] = await db.select().from(bookingHost).where(eq(bookingHost.bookingId, created.booking.id));
    expect(hostRow.active).toBe(true);
    const [sealed] = await db.select({ s: booking.manageTokenSealed }).from(booking).where(eq(booking.id, created.booking.id));
    expect(sealed.s).toBeTruthy();

    const session = fake.sessions.get(p.externalId!)!;
    expect(checkout.redirectUrl).toBe(session.url);
    expect(session).toMatchObject({ amount_total: 5000, currency: "eur", customer_email: "grace@example.com" });
    expect(session.success_url).toBe(`${APP}/booking/${created.booking.uid}?token=${encodeURIComponent(created.token)}&paid=1`);
    expect(session.expires_at).toBe(Math.floor((NOW + 31 * MIN) / 1000));
    expect(p).toMatchObject({ status: "pending", amount: 5000, currency: "EUR", checkoutUrl: session.url });
    expect(p.holdUntil.getTime()).toBe(NOW + 15 * MIN);
    expect(jobs).toEqual([expect.objectContaining({ key: "paymentExpire", payload: { paymentId: p.id }, options: expect.objectContaining({ startAfter: new Date(NOW + 15 * MIN) }) })]);
    expect(p.externalId).toMatch(/^cs_test_/);
  });

  it("keeps the slot from a second booker while the first one pays", async () => {
    const { host, eventType } = await bookAndCheckout();
    await expect(createBooking(db, { host, eventType, start: MONDAY_10, durationMin: 30, booker: { ...booker, email: "x@example.com" }, guests: [], now })).rejects.toMatchObject({
      code: "SLOT_UNAVAILABLE",
    });
  });

  it("releases the booking at once when the checkout can't be opened", async () => {
    const { host, eventType } = await setup();
    const created = await book(host, eventType);
    fake.failNext(401, "Invalid API Key provided");
    await expect(startCheckout(deps(), { bookingId: created.booking.id, token: created.token })).rejects.toBeInstanceOf(CheckoutFailure);
    expect(await statusOf(created.booking.id)).toEqual({ status: "cancelled", cancelledBy: "system" });
    expect((await db.select().from(payment).where(eq(payment.bookingId, created.booking.id)))[0].status).toBe("failed");
  });

  it("ends a hold whose checkout never opened (the request died halfway)", async () => {
    const { host, eventType } = await setup();
    const created = await book(host, eventType);
    const [p] = await db.select().from(payment).where(eq(payment.bookingId, created.booking.id));
    expect(p).toMatchObject({ status: "pending", externalId: null });
    expect(jobs).toEqual([expect.objectContaining({ key: "paymentExpire", payload: { paymentId: p.id } })]);
    now = NOW + 15 * MIN;
    await expirePayment(deps(), p.id);
    expect(await statusOf(created.booking.id)).toEqual({ status: "cancelled", cancelledBy: "system" });
    expect(fake.sessions.size).toBe(0);
  });

  it("closes a checkout that opens after the hold already ended", async () => {
    const { host, eventType } = await setup();
    const created = await book(host, eventType);
    const [p] = await db.select().from(payment).where(eq(payment.bookingId, created.booking.id));
    const slow: typeof fake.fetch = async (url, init) => {
      const res = await fake.fetch(url, init);
      if (url.endsWith("/v1/checkout/sessions")) await expirePayment(deps(), p.id); // the hold ends meanwhile
      return res;
    };
    await expect(startCheckout({ ...deps(), fetch: slow }, { bookingId: created.booking.id, token: created.token })).rejects.toBeInstanceOf(CheckoutFailure);
    expect([...fake.sessions.values()].map((x) => x.status)).toEqual(["expired"]);
  });

  it("doesn't offer payment methods that settle days later", async () => {
    await bookAndCheckout();
    const excluded = [...fake.lastForm!.entries()].filter(([k]) => k.startsWith("excluded_payment_method_types")).map(([, v]) => v);
    expect(excluded).toEqual(expect.arrayContaining(["sepa_debit", "us_bank_account", "bacs_debit"]));
  });

  it("keeps the hold for a checkout that finished with a method that settles later", async () => {
    const { created, payment: p } = await bookAndCheckout();
    Object.assign(fake.sessions.get(p.externalId!)!, { status: "complete", payment_status: "unpaid" });
    now = NOW + 15 * MIN;
    await expirePayment(deps(), p.id);
    expect(await statusOf(created.booking.id)).toMatchObject({ status: "awaiting_payment" });
    Object.assign(fake.sessions.get(p.externalId!)!, { payment_status: "paid", payment_intent: "pi_late" });
    const { body, headers } = fake.webhook("checkout.session.async_payment_succeeded", fake.sessions.get(p.externalId!), now);
    await handlePaymentWebhook({ db, cipher, config, enqueue, now: () => now }, body, headers);
    expect(await statusOf(created.booking.id)).toMatchObject({ status: "accepted" });
  });

  it("won't move a booking that isn't paid yet", async () => {
    const { host, eventType, created } = await bookAndCheckout();
    await expect(
      createBooking(db, { host, eventType, start: MONDAY_10 + HOUR, durationMin: 30, booker, guests: [], now, reschedule: { uid: created.booking.uid, token: created.token } }),
    ).rejects.toMatchObject({ code: "RESCHEDULE_NOT_ALLOWED" });
  });

  it("doesn't charge a booking a host makes for someone (REST API)", async () => {
    const { host, eventType } = await setup();
    const created = await createBooking(db, { host, eventType, start: MONDAY_10, durationMin: 30, booker, guests: [], now, actor: { userId: "host1" } });
    expect(created.booking.status).toBe("accepted");
  });
});

describe("the host sees a booking that waits for payment", () => {
  it("under Upcoming with its pending payment, counted, and on Home's Coming up", async () => {
    const { created } = await bookAndCheckout();
    const upcoming = await listHostBookings(db, "host1", { tab: "upcoming", now });
    expect(upcoming.map((b) => [b.id, b.status])).toEqual([[created.booking.id, "awaiting_payment"]]);
    expect(upcoming[0].payment).toMatchObject({ status: "pending", amount: 5000, currency: "EUR" });
    expect(await listHostBookings(db, "host1", { tab: "unconfirmed", now })).toEqual([]);
    expect(await listHostBookings(db, "host1", { tab: "past", now })).toEqual([]);
    expect(await countHostBookings(db, "host1", { now })).toEqual({ upcoming: 1, unconfirmed: 0 });
    expect(await findHostBookingTab(db, "host1", created.booking.uid, now)).toBe("upcoming");
    const home = await loadDashboard(db, "host1", { now: MONDAY_10 - HOUR, timeZone: "UTC", weekStart: 1 });
    expect(home.upcoming.map((b) => [b.uid, b.status])).toEqual([[created.booking.uid, "awaiting_payment"]]);
    expect(home.pendingCount).toBe(0);
  });

  it("leaves Upcoming once the hold ends unpaid", async () => {
    const { created, payment: p } = await bookAndCheckout();
    now = NOW + 15 * MIN;
    await expirePayment(deps(), p.id);
    expect(await listHostBookings(db, "host1", { tab: "upcoming", now })).toEqual([]);
    expect(await findHostBookingTab(db, "host1", created.booking.uid, now)).toBe("cancelled");
  });
});

describe("the signed webhook confirms the booking", () => {
  it("accepts it, queues the usual effects with BOOKING_PAID, and ignores a repeat", async () => {
    const { created, payment: p } = await bookAndCheckout();
    const { body, headers } = fake.pay(p.externalId!, now);
    const result = await handlePaymentWebhook({ db, cipher, config, enqueue, now: () => now }, body, headers);
    expect(result).toEqual({ status: 200, body: { received: true, outcome: "confirmed" } });
    expect(await statusOf(created.booking.id)).toMatchObject({ status: "accepted" });
    const [row] = await db.select().from(payment).where(eq(payment.id, p.id));
    expect(row).toMatchObject({ status: "paid", externalPaymentId: `pi_${p.externalId!}`, checkoutUrl: null });
    const job = jobs.find((j) => j.key === "bookingProcess")!;
    expect(job.payload).toMatchObject({ bookingId: created.booking.id, event: "created", paid: true });
    expect(cipher.decrypt(job.payload.sealedToken as string)).toBe(created.token);

    const again = await handlePaymentWebhook({ db, cipher, config, enqueue, now: () => now }, body, headers);
    expect(again.body.outcome).toBe("duplicate");
    expect(jobs.filter((j) => j.key === "bookingProcess")).toHaveLength(1);
  });

  it("asks the host next when the event type needs confirmation", async () => {
    const { created, payment: p } = await bookAndCheckout({ requiresConfirmation: true });
    const { body, headers } = fake.pay(p.externalId!, now);
    await handlePaymentWebhook({ db, cipher, config, enqueue, now: () => now }, body, headers);
    expect(await statusOf(created.booking.id)).toMatchObject({ status: "pending" });
    const [row] = await db.select({ pending: booking.pendingTokenSealed }).from(booking).where(eq(booking.id, created.booking.id));
    expect(cipher.decrypt(row.pending!, created.booking.id)).toBe(created.token);
    expect(jobs.find((j) => j.key === "bookingProcess")!.payload).toMatchObject({ event: "requested", paid: true });
  });

  it("refuses a body that isn't signed with the webhook secret", async () => {
    const { payment: p } = await bookAndCheckout();
    const { body } = fake.pay(p.externalId!, now);
    const result = await handlePaymentWebhook({ db, cipher, config, enqueue, now: () => now }, body, new Headers({ "stripe-signature": "t=1,v1=00" }));
    expect(result.status).toBe(400);
    expect((await db.select().from(payment).where(eq(payment.id, p.id)))[0].status).toBe("pending");
  });

  it("answers 404 when payments aren't set up", async () => {
    const result = await handlePaymentWebhook({ db, cipher, config: null, enqueue, now: () => now }, "{}", new Headers());
    expect(result.status).toBe(404);
  });

  it("releases the slot when Stripe reports the checkout expired", async () => {
    const { created, payment: p } = await bookAndCheckout();
    const { body, headers } = fake.expire(p.externalId!, now);
    await handlePaymentWebhook({ db, cipher, config, enqueue, now: () => now }, body, headers);
    expect(await statusOf(created.booking.id)).toEqual({ status: "cancelled", cancelledBy: "system" });
    expect((await db.select().from(payment).where(eq(payment.id, p.id)))[0].status).toBe("expired");
  });
});

describe("the hold ends", () => {
  it("closes the unpaid checkout and frees the slot for someone else", async () => {
    const { host, eventType, created, payment: p } = await bookAndCheckout();
    now = NOW + 15 * MIN;
    await expirePayment(deps(), p.id);
    expect(fake.sessions.get(p.externalId!)!.status).toBe("expired");
    expect(await statusOf(created.booking.id)).toEqual({ status: "cancelled", cancelledBy: "system" });
    const other = await createBooking(db, { host, eventType, start: MONDAY_10, durationMin: 30, booker: { ...booker, email: "x@example.com" }, guests: [], now });
    expect(other.booking.status).toBe("awaiting_payment");
  });

  it("confirms a booking whose payment went through but whose webhook never came", async () => {
    const { created, payment: p } = await bookAndCheckout();
    fake.pay(p.externalId!, now); // paid at Stripe, webhook lost
    await expirePayment(deps(), p.id);
    expect(await statusOf(created.booking.id)).toMatchObject({ status: "accepted" });
  });

  it("refunds a payment that arrives after the slot was released", async () => {
    const { created, payment: p } = await bookAndCheckout();
    await expirePayment(deps(), p.id);
    fake.sessions.get(p.externalId!)!.status = "open"; // the booker was already on the payment page
    const { body, headers } = fake.pay(p.externalId!, now);
    const result = await handlePaymentWebhook({ db, cipher, config, enqueue, now: () => now }, body, headers);
    expect(result.body.outcome).toBe("refunded");
    expect(await statusOf(created.booking.id)).toMatchObject({ status: "cancelled" });
    expect(jobs.find((j) => j.key === "paymentRefund")).toMatchObject({ payload: { paymentId: p.id } });
    await sendRefund(deps(), p.id);
    expect(fake.refunds).toEqual([{ payment_intent: `pi_${p.externalId!}`, amount: 5000, idempotencyKey: `refund:${p.id}:5000` }]);
  });

  it("tells the booker of a released hold that their late payment goes back, in their language", async () => {
    const { created, payment: p } = await bookAndCheckout();
    await db.update(attendee).set({ locale: "de" }).where(eq(attendee.bookingId, created.booking.id));
    await expirePayment(deps(), p.id);
    expect(jobs.filter((j) => j.key === "emailSend")).toEqual([]); // released: nobody is told
    fake.sessions.get(p.externalId!)!.status = "open";
    const late = fake.pay(p.externalId!, now);
    await handlePaymentWebhook({ db, cipher, config, enqueue, now: () => now }, late.body, late.headers);

    const sent = jobs.filter((j) => j.key === "emailSend");
    expect(sent).toHaveLength(1);
    expect(sent[0].options?.id).toBeTruthy();
    const email = openEmail(cipher, emailJobPayload.parse(sent[0].payload));
    expect(email).toMatchObject({
      to: booker.email,
      template: "booking-cancelled",
      // The default title in the booker's language too; its parts let the worker word it in the mail's.
      props: { audience: "attendee", title: "Consultation zwischen Ada und Grace", wording: { title: { kind: "between", event: "Consultation", host: "Ada", attendee: "Grace" } }, locale: "de", cancelledBy: "system", refund: { amount: 5000, refunded: 5000, currency: "EUR" } },
    });
    // The booker never had an invitation, so there is no calendar cancellation to send.
    expect(email.template === "booking-cancelled" && email.props.ics).toBeUndefined();
    const rendered = await renderEmail(email);
    expect(rendered.text).toContain("Erstattung: 50,00");
    expect(rendered.text).toContain("wird auf Ihr ursprüngliches Zahlungsmittel zurückgezahlt");

    // Stripe sends the same event again: still one email.
    jobs = [];
    const repeat = fake.webhook("checkout.session.completed", fake.sessions.get(p.externalId!), now);
    await handlePaymentWebhook({ db, cipher, config, enqueue, now: () => now }, repeat.body, repeat.headers);
    expect(jobs).toEqual([]);
  });

  it("tells the booker in English by default", async () => {
    const { payment: p } = await bookAndCheckout();
    await expirePayment(deps(), p.id);
    fake.sessions.get(p.externalId!)!.status = "open";
    const late = fake.pay(p.externalId!, now);
    await handlePaymentWebhook({ db, cipher, config, enqueue, now: () => now }, late.body, late.headers);
    const [job] = jobs.filter((j) => j.key === "emailSend");
    const rendered = await renderEmail(openEmail(cipher, emailJobPayload.parse(job.payload)));
    expect(rendered.text).toContain("Refund: €50.00 is on its way to your original payment method.");
  });

  it("leaves a paid payment alone", async () => {
    const { payment: p } = await bookAndCheckout();
    const { body, headers } = fake.pay(p.externalId!, now);
    await handlePaymentWebhook({ db, cipher, config, enqueue, now: () => now }, body, headers);
    await expirePayment(deps(), p.id);
    expect(fake.sessions.get(p.externalId!)!.status).toBe("complete");
  });
});

async function paidBooking(patch: Partial<typeof DEFAULT_EVENT_TYPE> = {}) {
  const booked = await bookAndCheckout(patch);
  const { body, headers } = fake.pay(booked.payment.externalId!, now);
  await handlePaymentWebhook({ db, cipher, config, enqueue, now: () => now }, body, headers);
  jobs = [];
  return booked;
}

describe("refunds follow the host's policy (PAY-004)", () => {
  it("refunds in full when the host cancels, whatever the policy", async () => {
    const { created, payment: p } = await paidBooking({ refundPolicy: { kind: "none" } });
    await cancelByHost(db, { hostId: "host1", bookingId: created.booking.id, now });
    expect(await decideRefund(db, enqueue, created.booking.id, now)).toEqual({ amount: 5000, currency: "EUR", refunded: 5000 });
    expect(jobs).toEqual([expect.objectContaining({ key: "paymentRefund", payload: { paymentId: p.id } })]);
    // A retried booking job asks again: the decision stands and nothing is queued twice.
    expect(await decideRefund(db, enqueue, created.booking.id, now)).toEqual({ amount: 5000, currency: "EUR", refunded: 5000 });
    expect(jobs).toHaveLength(1);
    await sendRefund(deps(), p.id);
    await sendRefund(deps(), p.id);
    expect(fake.refunds).toHaveLength(1);
    expect((await db.select().from(payment).where(eq(payment.id, p.id)))[0]).toMatchObject({ status: "refunded", refundedAmount: 5000 });
  });

  it("refunds the late share when the booker cancels inside the notice period", async () => {
    const { created, payment: p } = await paidBooking({ refundPolicy: { kind: "notice", hours: 48, latePercent: 25 } });
    now = MONDAY_10 - 24 * HOUR;
    await cancelByAttendee(db, { uid: created.booking.uid, token: created.token, now });
    expect(await decideRefund(db, enqueue, created.booking.id, now)).toEqual({ amount: 5000, currency: "EUR", refunded: 1250 });
    expect((await db.select().from(payment).where(eq(payment.id, p.id)))[0]).toMatchObject({ status: "partially_refunded", refundedAmount: 1250 });
  });

  it("refunds in full when the booker cancels early enough", async () => {
    const { created } = await paidBooking({ refundPolicy: { kind: "notice", hours: 48, latePercent: 0 } });
    await cancelByAttendee(db, { uid: created.booking.uid, token: created.token, now });
    expect((await decideRefund(db, enqueue, created.booking.id, now))!.refunded).toBe(5000);
  });

  it("refunds nothing under a no-refund policy", async () => {
    const { created, payment: p } = await paidBooking({ refundPolicy: { kind: "none" } });
    await cancelByAttendee(db, { uid: created.booking.uid, token: created.token, now });
    expect(await decideRefund(db, enqueue, created.booking.id, now)).toEqual({ amount: 5000, currency: "EUR", refunded: 0 });
    expect(jobs).toEqual([]);
    expect((await db.select().from(payment).where(eq(payment.id, p.id)))[0].status).toBe("paid");
  });

  it("mirrors a refund made in Stripe's dashboard", async () => {
    const { payment: p } = await paidBooking();
    const { body, headers } = fake.webhook("charge.refunded", { payment_intent: `pi_${p.externalId!}`, amount_refunded: 2000 }, now);
    await handlePaymentWebhook({ db, cipher, config, enqueue, now: () => now }, body, headers);
    expect((await db.select().from(payment).where(eq(payment.id, p.id)))[0]).toMatchObject({ status: "partially_refunded", refundedAmount: 2000 });
  });

  it("still refunds the rest when the host cancels after a partial refund in Stripe", async () => {
    const { created, payment: p } = await paidBooking();
    const { body, headers } = fake.webhook("charge.refunded", { payment_intent: `pi_${p.externalId!}`, amount_refunded: 2000 }, now);
    await handlePaymentWebhook({ db, cipher, config, enqueue, now: () => now }, body, headers);
    await cancelByHost(db, { hostId: "host1", bookingId: created.booking.id, now });
    expect((await decideRefund(db, enqueue, created.booking.id, now))!.refunded).toBe(5000);
    await sendRefund(deps(), p.id);
    expect(fake.refunds.map((r) => r.amount)).toEqual([3000]);
  });
});

describe("reschedules keep the payment", () => {
  it("moves the payment to the new booking and confirms it without a second charge", async () => {
    const { host, eventType, created, payment: p } = await paidBooking();
    const moved = await createBooking(db, {
      host,
      eventType,
      start: MONDAY_10 + HOUR,
      durationMin: 30,
      booker,
      guests: [],
      now,
      reschedule: { uid: created.booking.uid, token: created.token },
    });
    expect(moved.booking.status).toBe("accepted");
    expect((await db.select().from(payment).where(eq(payment.id, p.id)))[0].bookingId).toBe(moved.booking.id);
    expect((await findBookingById(db, moved.booking.id))!.payment).toMatchObject({ status: "paid", amount: 5000 });
  });
});

describe("the booking job and unpaid cancellations", () => {
  const env = parseEnv({ DATABASE_URL: "postgres://x@localhost/x", APP_URL: APP, AUTH_SECRET: "x".repeat(32), ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"), SMTP_HOST: "localhost", SMTP_FROM: "t@x.test" });
  const integrations = (): IntegrationDeps => ({ db, env, cipher, fetchFor: () => fake.fetch, now: () => now, onCredentialInvalid: async () => undefined });

  async function runJob(data: Record<string, unknown>) {
    const emails: { to: string; template: string; props: Record<string, unknown> }[] = [];
    const effects: string[] = [];
    await createBookingProcessHandler({
      db,
      cipher,
      appUrl: APP,
      authSecret: "s".repeat(32),
      integrations: integrations(),
      now: () => now,
      enqueueEmail: async (email) => void emails.push(email as never),
      enqueueJob: async (key) => void effects.push(key),
      payments: {
        decideRefund: (id) => decideRefundForJob(db, { enqueue, cipher }, id, now),
        tellRefund: (id, refunded, email) => tellRefund(db, { enqueue, cipher }, id, refunded, email),
        closeUnpaid: (id) => db.transaction((tx) => closeUnpaidCheckout(tx, enqueue, id)),
      },
    })([{ id: "j1", data, retryCount: 0, retryLimit: 5 }]);
    return { emails, effects };
  }

  it("tells nobody about a booking cancelled before it was paid, and closes its checkout", async () => {
    const { created, payment: p } = await bookAndCheckout();
    jobs = [];
    await cancelByAttendee(db, { uid: created.booking.uid, token: created.token, now });
    const { emails, effects } = await runJob({ bookingId: created.booking.id, event: "cancelled" });
    expect(emails).toEqual([]);
    expect(effects).toEqual([]);
    expect(jobs).toEqual([expect.objectContaining({ key: "paymentExpire", payload: { paymentId: p.id } })]);
  });

  it("tells nobody when the host cancels a booking before it was paid, closes its checkout and refunds nothing", async () => {
    const { created, payment: p } = await bookAndCheckout();
    jobs = [];
    await cancelByHost(db, { hostId: "host1", bookingId: created.booking.id, reason: "Double booked", now });
    expect(await statusOf(created.booking.id)).toEqual({ status: "cancelled", cancelledBy: "host" });
    const { emails, effects } = await runJob({ bookingId: created.booking.id, event: "cancelled" });
    expect(emails).toEqual([]);
    expect(effects).toEqual([]);
    expect(jobs).toEqual([expect.objectContaining({ key: "paymentExpire", payload: { paymentId: p.id } })]);
    // The close runs at once, not at the hold's end; the checkout can't be paid any more.
    expect(jobs[0].options?.startAfter).toBeUndefined();
    await expirePayment(deps(), p.id);
    expect(fake.sessions.get(p.externalId!)!.status).toBe("expired");
    expect((await db.select().from(payment).where(eq(payment.id, p.id)))[0]).toMatchObject({ status: "expired", refundedAmount: 0 });
    expect(await statusOf(created.booking.id)).toEqual({ status: "cancelled", cancelledBy: "host" });
    expect(jobs.some((j) => j.key === "paymentRefund")).toBe(false);
    expect(fake.refunds).toEqual([]);
  });

  it("sends the confirmation with what was paid once the payment is in", async () => {
    const { created, payment: p } = await bookAndCheckout();
    const { body, headers } = fake.pay(p.externalId!, now);
    await handlePaymentWebhook({ db, cipher, config, enqueue, now: () => now }, body, headers);
    const job = jobs.find((j) => j.key === "bookingProcess")!;
    const { emails, effects } = await runJob(job.payload);
    expect(emails.map((e) => [e.to, e.template])).toEqual(
      expect.arrayContaining([
        ["grace@example.com", "booking-scheduled"],
        ["ada@example.com", "booking-scheduled"],
      ]),
    );
    expect(effects).toContain("bookingEnded");
    expect((await findBookingById(db, created.booking.id))!.payment).toMatchObject({ status: "paid" });
  });

  it("decides the refund before the cancellation emails go out", async () => {
    const { created, payment: p } = await paidBooking();
    await cancelByHost(db, { hostId: "host1", bookingId: created.booking.id, now });
    const { emails } = await runJob({ bookingId: created.booking.id, event: "cancelled" });
    expect(emails.map((e) => e.template)).toContain("booking-cancelled");
    expect((await db.select().from(payment).where(eq(payment.id, p.id)))[0]).toMatchObject({ status: "refunded", refundedAmount: 5000 });
  });
});

describe("the instance's Stripe account", () => {
  const noEnv = { STRIPE_SECRET_KEY: undefined, STRIPE_WEBHOOK_SECRET: undefined, STRIPE_API_BASE: undefined };

  it("prefers the environment, else the sealed keys an administrator saved", async () => {
    await setup();
    expect(await loadPaymentConfig(db, noEnv, cipher)).toBeNull();
    expect(await paymentsAvailable(db, noEnv)).toBe(false);
    await savePaymentSettings(db, cipher, { secretKey: "sk_test_saved1234", webhookSecret: "whsec_saved5678" }, "host1");
    const [row] = await db.select().from(paymentSettings);
    expect(row.secretKeySealed).not.toContain("sk_test");
    expect(await loadPaymentConfig(db, noEnv, cipher)).toMatchObject({ source: "settings", secretKey: "sk_test_saved1234", webhookSecret: "whsec_saved5678", mode: "test" });
    expect(await paymentSettingsView(db, noEnv, cipher)).toEqual({ source: "settings", mode: "test", secretKeyHint: "…1234", webhookSecretHint: "…5678" });
    const fromEnv = await loadPaymentConfig(db, { ...noEnv, STRIPE_SECRET_KEY: "sk_live_env", STRIPE_WEBHOOK_SECRET: "whsec_env" }, cipher);
    expect(fromEnv).toMatchObject({ source: "env", mode: "live" });
  });

  it("rejects a price without a currency, and paid seats or series", () => {
    const parse = (patch: Partial<typeof DEFAULT_EVENT_TYPE>) => eventTypeFormSchema.safeParse({ ...DEFAULT_EVENT_TYPE, title: "x", slug: "x", ...patch });
    expect(parse({ priceAmount: 5000, priceCurrency: null }).success).toBe(false);
    expect(parse({ priceAmount: 10, priceCurrency: "EUR" }).success).toBe(false);
    expect(parse({ priceAmount: 5000, priceCurrency: "EUR", seatsPerSlot: 3 }).success).toBe(false);
    expect(parse({ priceAmount: 5000, priceCurrency: "EUR", recurringFrequency: "weekly", recurringMaxCount: 4 }).success).toBe(false);
    expect(parse({ priceAmount: null, priceCurrency: "EUR" }).data?.priceCurrency).toBeNull();
  });
});
