import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { attendee, auditEvent, booking, bookingHost, payment, user } from "@/db/schema";
import { cancelByHost, createBooking, listHostBookings } from "@/features/bookings/server/service";
import { findBookingForAdmin } from "@/features/bookings/server/team-list";
import type { TeamActor } from "@/features/teams/server/actor";
import { DEFAULT_EVENT_TYPE, eventTypeFormSchema } from "@/features/event-types/schemas";
import { createEventType, type EventTypeView, findPublicEventType, findPublicHost, type PublicHost } from "@/features/event-types/server/service";
import type { PaymentConfig } from "@/features/payments/server/config";
import { countPaymentsToReview, hostPaymentsToReview, markPaymentReviewed, paymentsToReview } from "@/features/payments/server/review";
import { decideRefund, expirePayment, holdForPayment, sendRefund, startCheckout, type TxEnqueue } from "@/features/payments/server/service";
import { handlePaymentWebhook } from "@/features/payments/server/webhook";
import { ensureDefaultSchedule } from "@/features/schedules/server/service";
import { createCipher } from "@/lib/crypto/encryption";
import { emailJobPayload, openEmail } from "@/lib/jobs/queues";
import { stripe } from "@/lib/payments/stripe";
import { createFakeStripe, type FakeStripe } from "./fakes/stripe";
import { clearAuditLog, resetDatabase, testDatabase } from "./helpers";

/**
 * Stripe charges something other than the price (an amount or currency changed in Stripe, a
 * coupon): the booking is still confirmed, the payment records what was charged and the price, the
 * audit log says so, and the host or an administrator marks it as checked.
 */

const { db, close } = testDatabase();
afterAll(close);

const MIN = 60_000;
const NOW = Date.parse("2026-10-01T08:00:00Z");
const MONDAY_10 = Date.parse("2026-10-05T10:00:00Z");
const APP = "https://meet.example";
const booker = { name: "Grace", email: "grace@example.com", timeZone: "UTC", locale: "en" };
const cipher = createCipher({ current: Buffer.alloc(32, 7).toString("base64") });

let fake: FakeStripe;
let config: PaymentConfig;
let jobs: { key: string; payload: Record<string, unknown>; options?: { id?: string } }[];
let now: number;
const enqueue: TxEnqueue = async (_tx, key, payload, options) => void jobs.push({ key, payload: payload as Record<string, unknown>, options });
const deps = () => ({ db, cipher, config, fetch: fake.fetch, enqueue, now: () => now, appUrl: APP });
const webhookDeps = () => ({ db, cipher, config, enqueue, now: () => now });

async function setup() {
  await resetDatabase(db);
  await clearAuditLog(db);
  await db.execute(sql`TRUNCATE "booking", "schedule", "event_type", "slot_reservation", "payment", "payment_settings" CASCADE`);
  await db.insert(user).values([
    { id: "host1", name: "Ada", email: "ada@example.com", username: "ada", emailVerified: true, timeZone: "UTC" },
    { id: "other", name: "Eve", email: "eve@example.com", username: "eve", emailVerified: true, timeZone: "UTC" },
    { id: "admin1", name: "Root", email: "root@example.com", username: "root", emailVerified: true, timeZone: "UTC", role: "admin" },
  ]);
  await ensureDefaultSchedule(db, "host1", "UTC");
  await createEventType(db, "host1", eventTypeFormSchema.parse({ ...DEFAULT_EVENT_TYPE, title: "Consultation", slug: "consult", minNoticeMinutes: 0, priceAmount: 5000, priceCurrency: "EUR" }));
  const host = (await findPublicHost(db, "ada"))!;
  const eventType = (await findPublicEventType(db, host.id, "consult"))!;
  return { host, eventType };
}

async function book(host: PublicHost, eventType: EventTypeView) {
  return createBooking(db, {
    host,
    eventType,
    start: MONDAY_10,
    durationMin: 30,
    booker,
    guests: [],
    now,
    onCommit: async (tx, result) => {
      await holdForPayment(tx, enqueue, { bookingId: result.booking.id, provider: "stripe", amount: 5000, currency: "EUR", holdUntil: now + 15 * MIN });
    },
  });
}

/** Books, opens the checkout, and has Stripe charge `charged` instead of the price. */
async function bookAndCharge(charged: { amount_total?: number; currency?: string }, opts: { release?: boolean } = {}) {
  const { host, eventType } = await setup();
  const created = await book(host, eventType);
  await startCheckout(deps(), { bookingId: created.booking.id, token: created.token });
  const [p] = await db.select().from(payment).where(eq(payment.bookingId, created.booking.id));
  if (opts.release) {
    await expirePayment(deps(), p.id);
    fake.sessions.get(p.externalId!)!.status = "open";
  }
  Object.assign(fake.sessions.get(p.externalId!)!, charged);
  const { body, headers } = fake.pay(p.externalId!, now);
  const result = await handlePaymentWebhook(webhookDeps(), body, headers);
  const [after] = await db.select().from(payment).where(eq(payment.id, p.id));
  return { created, payment: after, outcome: result.body.outcome };
}

const audit = (action: string) => db.select().from(auditEvent).where(eq(auditEvent.action, action));
const statusOf = async (id: string) => (await db.select({ status: booking.status }).from(booking).where(eq(booking.id, id)))[0]?.status;

beforeEach(() => {
  fake = createFakeStripe();
  config = { adapter: stripe, source: "env", secretKey: "sk_test_x", webhookSecret: fake.secret, mode: "test" };
  jobs = [];
  now = NOW;
});

describe("a payment charged at another amount than the price", () => {
  it("confirms the booking, records the charge and the price, and writes the audit log", async () => {
    const { created, payment: p, outcome } = await bookAndCharge({ amount_total: 4500 });
    expect(outcome).toBe("confirmed");
    expect(await statusOf(created.booking.id)).toBe("accepted");
    expect(p).toMatchObject({ status: "paid", amount: 4500, currency: "EUR", expectedAmount: 5000, expectedCurrency: "EUR", reviewedAt: null });
    expect(await audit("payment.amount_mismatch")).toEqual([
      expect.objectContaining({
        actorId: null,
        targetType: "payment",
        targetId: p.id,
        targetLabel: `pi_${p.externalId}`,
        data: {
          amount: 4500,
          currency: "EUR",
          expectedAmount: 5000,
          expectedCurrency: "EUR",
          booking: created.booking.uid,
          checkout: p.externalId,
          paymentIntent: `pi_${p.externalId}`,
        },
      }),
    ]);
    // The host's list carries it, marked for review.
    const [row] = await listHostBookings(db, "host1", { tab: "upcoming", now });
    expect(row.payment).toMatchObject({ id: p.id, amount: 4500, expectedAmount: 5000, expectedCurrency: "EUR", reviewedAt: null });
  });

  it("records a charge in another currency the same way", async () => {
    const { created, payment: p } = await bookAndCharge({ currency: "usd" });
    expect(await statusOf(created.booking.id)).toBe("accepted");
    expect(p).toMatchObject({ amount: 5000, currency: "USD", expectedAmount: 5000, expectedCurrency: "EUR" });
    const [event] = await audit("payment.amount_mismatch");
    expect(event.data).toMatchObject({ amount: 5000, currency: "USD", expectedAmount: 5000, expectedCurrency: "EUR" });
  });

  it("leaves a payment charged at the price alone", async () => {
    const { payment: p } = await bookAndCharge({});
    expect(p).toMatchObject({ amount: 5000, expectedAmount: null, expectedCurrency: null });
    expect(await audit("payment.amount_mismatch")).toEqual([]);
  });

  it("keeps the price as the amount when the charge reported can't be one, and still asks for a check", async () => {
    const { created, payment: p } = await bookAndCharge({ amount_total: 0 });
    expect(await statusOf(created.booking.id)).toBe("accepted");
    expect(p).toMatchObject({ status: "paid", amount: 5000, currency: "EUR", expectedAmount: 5000, expectedCurrency: "EUR", reviewedAt: null });
    const [event] = await audit("payment.amount_mismatch");
    expect(event.data).toMatchObject({ amount: 0, currency: "EUR", expectedAmount: 5000, kept: true });
  });

  it("refunds a later cancellation against what was charged", async () => {
    const { created, payment: p } = await bookAndCharge({ amount_total: 4500 });
    jobs = [];
    await cancelByHost(db, { hostId: "host1", bookingId: created.booking.id, now });
    expect(await decideRefund(db, enqueue, created.booking.id, now)).toEqual({ amount: 4500, currency: "EUR", refunded: 4500 });
    await sendRefund(deps(), p.id);
    expect(fake.refunds).toEqual([{ payment_intent: `pi_${p.externalId}`, amount: 4500, idempotencyKey: `refund:${p.id}:4500` }]);
    expect((await db.select().from(payment).where(eq(payment.id, p.id)))[0]).toMatchObject({ status: "refunded", refundedAmount: 4500 });
  });

  it("refunds a late payment in full at what was charged, and tells the booker that amount", async () => {
    const { created, payment: p, outcome } = await bookAndCharge({ amount_total: 4500 }, { release: true });
    expect(outcome).toBe("refunded");
    expect(await statusOf(created.booking.id)).toBe("cancelled");
    expect(p).toMatchObject({ status: "refunded", amount: 4500, refundedAmount: 4500, expectedAmount: 5000 });
    await sendRefund(deps(), p.id);
    expect(fake.refunds.map((r) => r.amount)).toEqual([4500]);
    const [email] = jobs.filter((j) => j.key === "emailSend");
    expect(openEmail(cipher, emailJobPayload.parse(email.payload)).props).toMatchObject({ refund: { amount: 4500, refunded: 4500, currency: "EUR" } });
    expect(await audit("payment.amount_mismatch")).toHaveLength(1);
  });
});

describe("marking a payment as checked", () => {
  const actor = (id: string) => ({ id, label: id });

  it("lets the host mark it, once, and records it", async () => {
    const { created, payment: p } = await bookAndCharge({ amount_total: 4500 });
    now = NOW + MIN;
    expect(await markPaymentReviewed(db, { paymentId: p.id, userId: "host1", admin: false, actor: actor("host1"), now })).toBe(true);
    const [row] = await db.select().from(payment).where(eq(payment.id, p.id));
    expect(row.reviewedAt).toEqual(new Date(NOW + MIN));
    expect(await audit("payment.reviewed")).toEqual([
      expect.objectContaining({
        actorId: "host1",
        targetType: "payment",
        targetId: p.id,
        targetLabel: `pi_${p.externalId}`,
        data: expect.objectContaining({ amount: 4500, currency: "EUR", expectedAmount: 5000, expectedCurrency: "EUR", booking: created.booking.uid, as: "host" }),
      }),
    ]);
    // Again: nothing changes and nothing is recorded twice.
    now = NOW + 2 * MIN;
    expect(await markPaymentReviewed(db, { paymentId: p.id, userId: "host1", admin: false, actor: actor("host1"), now })).toBe(true);
    expect((await db.select().from(payment).where(eq(payment.id, p.id)))[0].reviewedAt).toEqual(new Date(NOW + MIN));
    expect(await audit("payment.reviewed")).toHaveLength(1);
    expect(await paymentsToReview(db)).toEqual([]);
  });

  it("lets a co-host mark it", async () => {
    const { created, payment: p } = await bookAndCharge({ amount_total: 4500 });
    // Inactive: a co-host's row blocks no time of its own here, it only makes them a host.
    await db.insert(bookingHost).values({ bookingId: created.booking.id, userId: "other", blockedStart: new Date(MONDAY_10), blockedEnd: new Date(MONDAY_10 + 30 * MIN), active: false });
    expect(await markPaymentReviewed(db, { paymentId: p.id, userId: "other", admin: false, actor: actor("other"), now })).toBe(true);
  });

  it("refuses someone who neither hosts the booking nor administers the server", async () => {
    const { payment: p } = await bookAndCharge({ amount_total: 4500 });
    expect(await markPaymentReviewed(db, { paymentId: p.id, userId: "other", admin: false, actor: actor("other"), now })).toBe(false);
    expect((await db.select().from(payment).where(eq(payment.id, p.id)))[0].reviewedAt).toBeNull();
    expect(await audit("payment.reviewed")).toEqual([]);
  });

  it("refuses a payment charged at the price, and an unknown one", async () => {
    const { payment: p } = await bookAndCharge({});
    expect(await markPaymentReviewed(db, { paymentId: p.id, userId: "host1", admin: false, actor: actor("host1"), now })).toBe(false);
    expect(await markPaymentReviewed(db, { paymentId: "nope", userId: "admin1", admin: true, actor: actor("admin1"), now })).toBe(false);
    expect(await audit("payment.reviewed")).toEqual([]);
  });

  it("lists it for administrators until it is checked, with or without its booking", async () => {
    const { created, payment: p } = await bookAndCharge({ amount_total: 4500 });
    expect(await paymentsToReview(db)).toEqual([
      {
        id: p.id,
        amount: 4500,
        currency: "EUR",
        expectedAmount: 5000,
        expectedCurrency: "EUR",
        stripeId: `pi_${p.externalId}`,
        paidAt: new Date(NOW),
        // The title's parts go with it, so the screen words it in its reader's language.
        booking: {
          uid: created.booking.uid,
          title: "Consultation between Ada and Grace",
          wording: { title: { kind: "between", event: "Consultation", host: "Ada", attendee: "Grace" } },
          startAt: new Date(MONDAY_10),
          hostName: "Ada",
        },
      },
    ]);
    // The booking is deleted (with its host's account): the record stays, without it.
    await db.delete(attendee).where(eq(attendee.bookingId, created.booking.id));
    await db.delete(booking).where(eq(booking.id, created.booking.id));
    expect((await paymentsToReview(db))[0]).toMatchObject({ id: p.id, booking: null });
    // An administrator who doesn't host it marks it.
    expect(await markPaymentReviewed(db, { paymentId: p.id, userId: "admin1", admin: true, actor: actor("admin1"), now })).toBe(true);
    const [event] = await audit("payment.reviewed");
    expect(event.data).toMatchObject({ as: "admin" });
    expect(event.data).not.toHaveProperty("booking");
    expect(await paymentsToReview(db)).toEqual([]);
  });
});

describe("the payments a host has to check (Home)", () => {
  const actor = { id: "host1", label: "host1" };

  it("gives a host their own booking's payment until it is checked, and nobody else's host anything", async () => {
    const { created, payment: p } = await bookAndCharge({ amount_total: 4500 });
    // A guest comes along: the booker is named, not the guest.
    await db.insert(attendee).values({ id: "a0", bookingId: created.booking.id, name: "Ann Guest", email: "ann@example.com", timeZone: "UTC", isGuest: true, createdAt: new Date(0) });
    expect(await hostPaymentsToReview(db, "host1")).toEqual({
      total: 1,
      items: [{ id: p.id, amount: 4500, currency: "EUR", expectedAmount: 5000, expectedCurrency: "EUR", bookingUid: created.booking.uid, bookerName: "Grace" }],
    });
    // Neither another host nor an administrator who does not host it: theirs is the count, for Settings > Payments.
    expect(await hostPaymentsToReview(db, "other")).toEqual({ total: 0, items: [] });
    expect(await hostPaymentsToReview(db, "admin1")).toEqual({ total: 0, items: [] });
    expect(await countPaymentsToReview(db)).toBe(1);
    // A co-host hosts it too.
    await db.insert(bookingHost).values({ bookingId: created.booking.id, userId: "other", blockedStart: new Date(MONDAY_10), blockedEnd: new Date(MONDAY_10 + 30 * MIN), active: false });
    expect((await hostPaymentsToReview(db, "other")).items.map((i) => i.id)).toEqual([p.id]);

    await markPaymentReviewed(db, { paymentId: p.id, userId: "host1", admin: false, actor, now });
    expect(await hostPaymentsToReview(db, "host1")).toEqual({ total: 0, items: [] });
    expect(await countPaymentsToReview(db)).toBe(0);
  });

  it("gives the newest five and how many there are; one whose booking is gone is the administrators' alone", async () => {
    const { created, payment: p } = await bookAndCharge({ amount_total: 4500 });
    const at = (minutes: number) => new Date(p.createdAt.getTime() + minutes * MIN);
    const row = { provider: "stripe", amount: 4500, currency: "EUR", expectedAmount: 5000, expectedCurrency: "EUR", status: "paid", holdUntil: at(0) } as const;
    await db.insert(payment).values([
      ...[1, 2, 3, 4, 5, 6].map((n) => ({ ...row, id: `extra${n}`, externalId: `cs_extra${n}`, bookingId: created.booking.id, createdAt: at(n) })),
      { ...row, id: "gone", externalId: "cs_gone", bookingId: null, createdAt: at(7) },
      { ...row, id: "right", externalId: "cs_right", bookingId: created.booking.id, expectedAmount: null, expectedCurrency: null, createdAt: at(8) },
    ]);
    const mine = await hostPaymentsToReview(db, "host1");
    expect(mine.items.map((i) => i.id)).toEqual(["extra6", "extra5", "extra4", "extra3", "extra2"]);
    expect(mine.total).toBe(7);
    expect(await countPaymentsToReview(db)).toBe(8);
  });
});

describe("an administrator opening the booking of a payment to review", () => {
  it("gets the booking they don't host, with its payment and hosts; nobody else gets it", async () => {
    const { created, payment: p } = await bookAndCharge({ amount_total: 4500 });
    const found = await findBookingForAdmin(db, { id: "admin1", role: "admin" }, created.booking.uid);
    expect(found).toMatchObject({
      uid: created.booking.uid,
      title: created.booking.title,
      hosts: [{ id: "host1", name: "Ada" }],
      canReassign: false,
      attendees: [expect.objectContaining({ email: booker.email })],
      payment: expect.objectContaining({ id: p.id, amount: 4500, expectedAmount: 5000, reviewedAt: null }),
    });
    // A member (even its host, here through this door), an app acting for an admin, an unknown uid: nothing.
    expect(await findBookingForAdmin(db, { id: "other", role: "user" }, created.booking.uid)).toBeNull();
    expect(await findBookingForAdmin(db, { id: "host1", role: "user" }, created.booking.uid)).toBeNull();
    expect(await findBookingForAdmin(db, { id: "admin1", role: "admin", viaApp: true } satisfies TeamActor, created.booking.uid)).toBeNull();
    expect(await findBookingForAdmin(db, { id: "admin1", role: "admin" }, "no-such-uid")).toBeNull();
  });
});
