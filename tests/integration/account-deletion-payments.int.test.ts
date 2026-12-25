import { eq, sql } from "drizzle-orm";
import { fromDrizzle, type PgBoss } from "pg-boss";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { booking, eventType, payment, user } from "@/db/schema";
import { AccountDeletionStopped, DELETION_REASON, type DeletionPayments, deleteAccount } from "@/features/account/server/service";
import { queueCreatedEffects } from "@/features/bookings/server/after-create";
import { cancelByAttendee, createBooking } from "@/features/bookings/server/service";
import { DEFAULT_EVENT_TYPE, eventTypeFormSchema } from "@/features/event-types/schemas";
import { createEventType, type EventTypeView, findPublicEventType, findPublicHost, type PublicHost } from "@/features/event-types/server/service";
import type { IntegrationDeps } from "@/features/calendars/server/credentials";
import type { PaymentConfig } from "@/features/payments/server/config";
import { decideRefundForJob, TELL_FALLBACK_MS, tellIfUntold, tellRefund } from "@/features/payments/server/deletion";
import { refundDecidedJobId } from "@/features/payments/server/refund-notice";
import { expirePayment, holdForPayment, sendRefund, startCheckout, type TxEnqueue } from "@/features/payments/server/service";
import { handlePaymentWebhook } from "@/features/payments/server/webhook";
import { ensureDefaultSchedule } from "@/features/schedules/server/service";
import { createBookingProcessHandler } from "@/jobs/booking-process";
import { createCipher } from "@/lib/crypto/encryption";
import { parseEnv } from "@/lib/env";
import { startBoss } from "@/lib/jobs/boss";
import { enqueueWith } from "@/lib/jobs/enqueue";
import { renderEmail } from "@/lib/email/templates";
import { emailContent, emailJobPayload, type EmailRequest, openEmail } from "@/lib/jobs/queues";
import { stripe } from "@/lib/payments/stripe";
import { createFakeStripe, type FakeStripe } from "./fakes/stripe";
import { resetDatabase, testDatabase } from "./helpers";

/**
 * ADM-006 with PAY-003/004: deleting a host's account cancels as the host. Every upcoming paid
 * booking is refunded in full, every open checkout is closed before the account goes, and the
 * payment rows outlive the account so refunds and Stripe's webhooks still resolve.
 */

const { db, url, close } = testDatabase();
afterAll(close);

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = Date.parse("2026-10-01T08:00:00Z");
const MONDAY = Date.parse("2026-10-05T10:00:00Z");
const APP = "https://meet.example";
const cipher = createCipher({ current: Buffer.alloc(32, 7).toString("base64") });

let fake: FakeStripe;
let config: PaymentConfig;
let jobs: { key: string; payload: Record<string, unknown>; options?: { id?: string; startAfter?: Date } }[];
let now: number;
const enqueue: TxEnqueue = async (_tx, key, payload, options) => void jobs.push({ key, payload: payload as Record<string, unknown>, options });
const deps = () => ({ db, cipher, config, fetch: fake.fetch, enqueue, now: () => now, appUrl: APP });
/** What the web process hands the deletion: the queue, and closing a checkout as `payment.expire` does. */
const payments = (): DeletionPayments => ({
  enqueue,
  closeCheckout: (paymentId) => expirePayment(deps(), paymentId),
  sendRefund: (paymentId) => sendRefund(deps(), paymentId),
  cipher,
});
/** The attendees' cancellation emails, queued in the deletion's transactions. */
const mail = { appUrl: APP, cipher, enqueue };
const webhook = (req: { body: string; headers: Headers }) => handlePaymentWebhook({ db, cipher, config, enqueue, now: () => now }, req.body, req.headers);

let host: PublicHost;
let paid: EventTypeView;

beforeEach(async () => {
  fake = createFakeStripe();
  config = { adapter: stripe, source: "env", secretKey: "sk_test_x", webhookSecret: fake.secret, mode: "test" };
  jobs = [];
  now = NOW;
  await resetDatabase(db);
  await db.execute(sql`TRUNCATE "booking", "schedule", "event_type", "slot_reservation", "payment", "payment_settings" CASCADE`);
  await db.insert(user).values({ id: "host1", name: "Ada", email: "ada@example.com", username: "ada", emailVerified: true, timeZone: "UTC" });
  await ensureDefaultSchedule(db, "host1", "UTC");
  // A booker cancelling late gets nothing back under this policy; the host's deletion still refunds all.
  await createEventType(
    db,
    "host1",
    eventTypeFormSchema.parse({ ...DEFAULT_EVENT_TYPE, title: "Consultation", slug: "consult", minNoticeMinutes: 0, priceAmount: 5000, priceCurrency: "EUR", refundPolicy: { kind: "none" } }),
  );
  host = (await findPublicHost(db, "ada"))!;
  paid = (await findPublicEventType(db, host.id, "consult"))!;
});

let n = 0;
/** Books like the booking page and opens the checkout. */
async function bookAndCheckout(start: number, locale = "en") {
  const email = `grace${++n}@example.com`;
  const created = await createBooking(db, {
    host,
    eventType: paid,
    start,
    durationMin: 30,
    booker: { name: "Grace", email, timeZone: "UTC", locale },
    guests: [],
    now,
    onCommit: async (tx, result) => {
      await queueCreatedEffects(tx, result, { cipher, enqueue: (async () => undefined) as never });
      await holdForPayment(tx, enqueue, { bookingId: result.booking.id, provider: "stripe", amount: 5000, currency: "EUR", holdUntil: now + 15 * MIN });
    },
  });
  await startCheckout(deps(), { bookingId: created.booking.id, token: created.token });
  const [row] = await db.select().from(payment).where(eq(payment.bookingId, created.booking.id));
  return { created, payment: row, email };
}

/** …and the booker pays: the signed webhook confirms the booking. */
async function paidBooking(start: number, locale = "en") {
  const made = await bookAndCheckout(start, locale);
  expect((await webhook(fake.pay(made.payment.externalId!, now))).body).toMatchObject({ outcome: "confirmed" });
  return made;
}

const paymentRow = async (id: string) => (await db.select().from(payment).where(eq(payment.id, id)))[0];

/** The emails queued so far, opened as the worker would. */
const emails = () => jobs.filter((j) => j.key === "emailSend").map((j) => ({ id: j.options?.id, ...openEmail(cipher, emailJobPayload.parse(j.payload)) }));
const refundNotice = (to: string, extra: Record<string, unknown> = {}) =>
  expect.objectContaining({
    to,
    template: "booking-cancelled",
    props: expect.objectContaining({ audience: "attendee", title: "Consultation between Ada and Grace", cancelledBy: "system", refund: { amount: 5000, refunded: 5000, currency: "EUR" }, ...extra }),
  });

/** Runs the queued `payment.refund` jobs, as the worker would. */
async function runRefunds() {
  for (const job of jobs.filter((j) => j.key === "paymentRefund")) await sendRefund(deps(), job.payload.paymentId as string);
}

describe("deleting a host with paid upcoming bookings", () => {
  it("refunds each in full, keeps the payment records unlinked, and tells the bookers what goes back", async () => {
    const first = await paidBooking(MONDAY);
    const second = await paidBooking(MONDAY + DAY);
    jobs = [];

    // Cancelled one hour before the start: the booker alone would get nothing back (policy "none").
    now = MONDAY - 60 * MIN;
    await deleteAccount(db, "host1", now, { payments: payments(), emails: mail });

    expect(await db.select().from(user).where(eq(user.id, "host1"))).toHaveLength(0);
    expect(await db.select().from(booking)).toHaveLength(0);
    for (const made of [first, second]) {
      expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, status: "refunded", amount: 5000, refundedAmount: 5000, externalPaymentId: `pi_${made.payment.externalId}` });
    }
    await runRefunds();
    expect(fake.refunds.map((r) => [r.payment_intent, r.amount]).sort()).toEqual(
      [first, second].map((m) => [`pi_${m.payment.externalId}`, 5000]).sort(),
    );
    // The bookers' cancellation emails say the money goes back, with the calendar cancellation,
    // under the id the booking's own job would use for a refund email.
    // The two cancellations run side by side: their emails come in either order.
    expect(emails().toSorted((a, b) => a.to.localeCompare(b.to))).toEqual(
      [first, second].toSorted((a, b) => a.email.localeCompare(b.email)).map((m) =>
        expect.objectContaining({
          id: refundDecidedJobId(m.payment.id, 5000),
          to: m.email,
          template: "booking-cancelled",
          props: expect.objectContaining({ cancelledBy: "system", reason: DELETION_REASON, refund: { amount: 5000, refunded: 5000, currency: "EUR" }, ics: expect.objectContaining({ method: "CANCEL" }) }),
        }),
      ),
    );
  });

  it("commits each refund and its booker's email with its cancellation, so a deletion that stops part-way leaves none behind", async () => {
    const made = await paidBooking(MONDAY);
    jobs = [];
    const seen: unknown[] = [];
    // Runs right after the cancelling transaction commits, before anything else of the deletion.
    const stop = async (bookingId: string) => {
      seen.push(await paymentRow(made.payment.id), jobs.map((j) => j.key), emails().map((e) => e.to));
      throw Object.assign(new Error("process stopped"), { bookingId });
    };
    await deleteAccount(db, "host1", now, { payments: payments(), emails: mail, cleanupExternal: stop });
    expect(seen).toEqual([expect.objectContaining({ status: "refunded", refundedAmount: 5000, refundToldAmount: 5000 }), ["paymentRefund", "emailSend"], [made.email]]);
  });

  it("keeps a past paid booking's payment as it was, without a refund", async () => {
    const past = await paidBooking(MONDAY);
    jobs = [];
    now = MONDAY + DAY;
    await deleteAccount(db, "host1", now, { payments: payments(), emails: mail });
    expect(await paymentRow(past.payment.id)).toMatchObject({ bookingId: null, status: "paid", refundedAmount: 0 });
    expect(jobs).toEqual([]);
  });

  it("still decides the refund of a booker's own cancellation whose job never ran, by the policy, however long ago", async () => {
    await db.update(eventType).set({ refundPolicy: { kind: "notice", hours: 48, latePercent: 50 } });
    const made = await paidBooking(MONDAY);
    jobs = [];
    now = MONDAY - 60 * MIN;
    await cancelByAttendee(db, { uid: made.created.booking.uid, token: made.created.token, now });
    // The booking job that would decide it never ran (the worker was down), and the account goes days later.
    now += 3 * DAY;
    await deleteAccount(db, "host1", now, { payments: payments(), emails: mail });
    // The booker cancelled late: half goes back, as the policy says, not the host's full refund.
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, status: "partially_refunded", refundedAmount: 2500 });
    await runRefunds();
    expect(fake.refunds.map((r) => r.amount)).toEqual([2500]);
    // The job that would have told the booker finds the booking gone: the deletion tells them.
    expect(emails()).toEqual([
      expect.objectContaining({ to: made.email, template: "booking-cancelled", props: expect.objectContaining({ cancelledBy: "attendee", refund: { amount: 5000, refunded: 2500, currency: "EUR" } }) }),
    ]);
  });
});

describe("the app's own words, in the booker's language", () => {
  const GERMAN = { title: "Consultation zwischen Ada und Grace", reason: "Der Gastgeber hat sein Konto gelöscht." };
  const summary = (ics?: { content: string }) => ics?.content.replace(/\r\n[ \t]/g, "").match(/^SUMMARY:(.*)$/m)?.[1];

  it("a German booker's cancellation says why in German, the title and the invitation too", async () => {
    const made = await paidBooking(MONDAY, "de");
    jobs = [];
    await deleteAccount(db, "host1", now, { payments: payments(), emails: mail });
    const [email] = emails();
    expect(email).toMatchObject({ to: made.email, template: "booking-cancelled", props: { ...GERMAN, wording: { reason: "account_deleted" } } });
    const props = email.props as { ics?: { content: string }; wording?: { title?: unknown } };
    expect(props.wording?.title).toEqual({ kind: "between", event: "Consultation", host: "Ada", attendee: "Grace" });
    expect(summary(props.ics)).toBe(GERMAN.title);
    const { id: _id, to: _to, ...content } = email;
    const rendered = await renderEmail(emailContent.parse(content), undefined, { locale: "en" });
    expect(rendered.subject).toMatch(/^Abgesagt: Consultation zwischen Ada und Grace — /);
    expect(rendered.text).toContain(`Grund: ${GERMAN.reason}`);
  });

  it("the refund notice kept for a payment that completes after the account is gone is in German too", async () => {
    const open = await bookAndCheckout(MONDAY, "de");
    await deleteAccount(db, "host1", now, { payments: payments(), emails: mail });
    fake.sessions.get(open.payment.externalId!)!.status = "open";
    jobs = [];
    await webhook(fake.pay(open.payment.externalId!, now));
    await runRefunds();
    expect(emails()).toEqual([refundNotice(open.email, { ...GERMAN, wording: expect.objectContaining({ reason: "account_deleted" }) })]);
  });
});

describe("deleting a host while a booker is at the checkout", () => {
  it("closes the checkout before the account goes, sends no email, and a payment that still completes is refunded", async () => {
    const open = await bookAndCheckout(MONDAY);
    const { cancelled } = await deleteAccount(db, "host1", now, { payments: payments(), emails: mail });

    expect(cancelled).toBe(1);
    expect(emails()).toEqual([]); // the booker never had a confirmation
    expect(fake.sessions.get(open.payment.externalId!)!.status).toBe("expired");
    expect(await paymentRow(open.payment.id)).toMatchObject({ bookingId: null, status: "expired", checkoutUrl: null });

    // The booker was already on Stripe's page and pays anyway.
    fake.sessions.get(open.payment.externalId!)!.status = "open";
    jobs = [];
    expect((await webhook(fake.pay(open.payment.externalId!, now))).body).toMatchObject({ received: true });
    await runRefunds();
    expect(fake.refunds).toEqual([{ payment_intent: `pi_${open.payment.externalId}`, amount: 5000, idempotencyKey: `refund:${open.payment.id}:5000` }]);
    expect(await paymentRow(open.payment.id)).toMatchObject({ status: "refunded", refundedAmount: 5000, refundNoticeSealed: null });
    // The account is gone, yet the booker still hears that the money goes back.
    expect(emails()).toEqual([refundNotice(open.email, { reason: DELETION_REASON, hostName: "Ada" })]);
  });

  it("refunds a payment that went through just before, whose webhook had not arrived", async () => {
    const open = await bookAndCheckout(MONDAY);
    fake.pay(open.payment.externalId!, now); // paid at Stripe, webhook still on its way
    jobs = [];
    await deleteAccount(db, "host1", now, { payments: payments(), emails: mail });
    await runRefunds();
    expect(fake.refunds.map((r) => r.amount)).toEqual([5000]);
    expect(await paymentRow(open.payment.id)).toMatchObject({ bookingId: null, status: "refunded", refundedAmount: 5000 });
    // Refunded during the deletion's own close of the checkout: the booker is emailed once.
    expect(emails()).toEqual([refundNotice(open.email, { reason: DELETION_REASON })]);
  });
});

describe("deleting a host whose money can't be settled", () => {
  const user1 = async () => (await db.select().from(user).where(eq(user.id, "host1")))[0];
  const stopped = (promise: Promise<unknown>) =>
    promise.then(
      () => expect.fail("the deletion went ahead"),
      (error: unknown) => {
        expect(error).toBeInstanceOf(AccountDeletionStopped);
        return error as AccountDeletionStopped;
      },
    );

  it("refuses with payments switched off, before anything changes", async () => {
    const made = await paidBooking(MONDAY);
    const open = await bookAndCheckout(MONDAY + DAY);
    jobs = [];
    const error = await stopped(deleteAccount(db, "host1", now, { payments: { enqueue, closeCheckout: null, cipher }, emails: mail }));
    expect(error).toMatchObject({ reason: "payments_off", unsettled: { checkouts: 1, refunds: 1 }, cancelled: 0 });
    expect(await user1()).toMatchObject({ disabledAt: null });
    expect((await db.select().from(booking)).map((b) => b.status).sort()).toEqual(["accepted", "awaiting_payment"]);
    expect(await paymentRow(made.payment.id)).toMatchObject({ status: "paid", refundedAmount: 0 });
    expect(await paymentRow(open.payment.id)).toMatchObject({ status: "pending" });
    expect(jobs).toEqual([]);
  });

  it("deletes with payments switched off when there is no money to settle", async () => {
    const past = await paidBooking(MONDAY);
    now = MONDAY + DAY;
    await deleteAccount(db, "host1", now, { payments: { enqueue, closeCheckout: null, cipher }, emails: mail });
    expect(await user1()).toBeUndefined();
    expect(await paymentRow(past.payment.id)).toMatchObject({ bookingId: null, status: "paid", refundedAmount: 0 });
  });

  it("stops when Stripe refuses a refund, tells the booker, and finishes on the next try without telling them again", async () => {
    const made = await paidBooking(MONDAY);
    jobs = [];
    fake.failNext(500, "Stripe is down");
    const error = await stopped(deleteAccount(db, "host1", now, { payments: payments(), emails: mail }));
    expect(error).toMatchObject({ reason: "provider_failed", unsettled: { checkouts: 0, refunds: 1 }, cancelled: 1 });
    // The booking stays cancelled; its booker's email, with the refund, was queued as it was cancelled.
    expect(emails()).toEqual([expect.objectContaining({ to: made.email, template: "booking-cancelled", props: expect.objectContaining({ refund: { amount: 5000, refunded: 5000, currency: "EUR" } }) })]);
    // Nothing is deleted, and the account is enabled again: it was not disabled before.
    expect(await user1()).toMatchObject({ disabledAt: null });
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: made.created.booking.id, refundedAmount: 5000, providerRefundedAmount: 0, refundToldAmount: 5000 });
    expect(fake.refunds).toEqual([]);

    jobs = [];
    await deleteAccount(db, "host1", now, { payments: payments(), emails: mail });
    expect(await user1()).toBeUndefined();
    expect(fake.refunds).toEqual([{ payment_intent: `pi_${made.payment.externalId}`, amount: 5000, idempotencyKey: `refund:${made.payment.id}:5000` }]);
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, status: "refunded", providerRefundedAmount: 5000 });
    expect(emails()).toEqual([]);
  });

  it("waits for the refunds: they reached Stripe before the account is gone", async () => {
    const made = await paidBooking(MONDAY);
    let atDelete: unknown;
    const watched = payments();
    const sendRefundThen = watched.sendRefund!;
    await deleteAccount(db, "host1", now, {
      emails: mail,
      payments: {
        ...watched,
        sendRefund: async (id) => {
          await sendRefundThen(id);
          atDelete = { user: await user1(), refunds: fake.refunds.length };
        },
      },
    });
    expect(atDelete).toEqual({ user: expect.objectContaining({ id: "host1" }), refunds: 1 });
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, providerRefundedAmount: 5000 });
  });

  it("stops when Stripe can't close a checkout, and closes it on the next try", async () => {
    const open = await bookAndCheckout(MONDAY);
    jobs = [];
    fake.failNext(500, "Stripe is down");
    const error = await stopped(deleteAccount(db, "host1", now, { payments: payments(), emails: mail }));
    expect(error).toMatchObject({ reason: "provider_failed", unsettled: { checkouts: 1, refunds: 0 }, cancelled: 1 });
    expect(emails()).toEqual([]); // unpaid: never confirmed to anyone
    expect(await user1()).toMatchObject({ disabledAt: null });
    expect(await paymentRow(open.payment.id)).toMatchObject({ status: "pending", bookingId: open.created.booking.id });

    await deleteAccount(db, "host1", now, { payments: payments(), emails: mail });
    expect(await user1()).toBeUndefined();
    expect(fake.sessions.get(open.payment.externalId!)!.status).toBe("expired");
    expect(await paymentRow(open.payment.id)).toMatchObject({ status: "expired", bookingId: null });
  });

  it("leaves an account an administrator disabled before disabled when it stops", async () => {
    await paidBooking(MONDAY);
    const disabledAt = new Date(NOW - DAY);
    await db.update(user).set({ disabledAt }).where(eq(user.id, "host1"));
    fake.failNext(500, "Stripe is down");
    await stopped(deleteAccount(db, "host1", now, { payments: payments(), emails: mail }));
    expect(await user1()).toMatchObject({ disabledAt });
  });

  it("refunds a booker's own earlier cancellation by its policy before the account goes, and tells them once", async () => {
    await db.update(eventType).set({ refundPolicy: { kind: "none" } });
    const made = await paidBooking(MONDAY);
    now = MONDAY - 60 * MIN;
    await cancelByAttendee(db, { uid: made.created.booking.uid, token: made.created.token, now });
    jobs = [];
    // Nothing goes back under the policy: the booker is told so, once, even across a stopped first try.
    const open = await bookAndCheckout(MONDAY + DAY);
    fake.failNext(500, "Stripe is down");
    await stopped(deleteAccount(db, "host1", now, { payments: payments(), emails: mail }));
    await deleteAccount(db, "host1", now, { payments: payments(), emails: mail });
    expect(emails().filter((e) => e.to === made.email)).toEqual([
      expect.objectContaining({ template: "booking-cancelled", props: expect.objectContaining({ cancelledBy: "attendee", refund: { amount: 5000, refunded: 0, currency: "EUR" } }) }),
    ]);
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, status: "paid", refundedAmount: 0, refundToldAmount: 0 });
    expect(await paymentRow(open.payment.id)).toMatchObject({ status: "expired" });
  });
});

describe("Stripe's webhooks after the account is gone", () => {
  it("resolve: a repeated payment, a refund made in Stripe, an expired session", async () => {
    const made = await paidBooking(MONDAY);
    const open = await bookAndCheckout(MONDAY + DAY);
    await deleteAccount(db, "host1", now, { payments: payments(), emails: mail });

    const repeat = fake.webhook("checkout.session.completed", fake.sessions.get(made.payment.externalId!), now);
    expect(await webhook(repeat)).toEqual({ status: 200, body: { received: true, outcome: "duplicate" } });

    const refunded = fake.webhook("charge.refunded", { payment_intent: `pi_${made.payment.externalId}`, amount_refunded: 5000 }, now);
    expect(await webhook(refunded)).toEqual({ status: 200, body: { received: true } });
    expect(await paymentRow(made.payment.id)).toMatchObject({ status: "refunded", providerRefundedAmount: 5000 });

    const expired = fake.webhook("checkout.session.expired", fake.sessions.get(open.payment.externalId!), now);
    expect(await webhook(expired)).toEqual({ status: 200, body: { received: true } });
    expect(await paymentRow(open.payment.id)).toMatchObject({ status: "expired" });
  });
});

describe("a booker who cancels just before their host's deletion, which then stops", () => {
  const env = parseEnv({ DATABASE_URL: "postgres://x@localhost/x", APP_URL: APP, AUTH_SECRET: "x".repeat(32), ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"), SMTP_HOST: "localhost", SMTP_FROM: "t@x.test" });
  type Sent = { id?: string } & EmailRequest;

  /** The worker's booking job for the booker's cancellation, wired as `jobs/register.ts` wires it. */
  async function bookingJob(bookingId: string): Promise<Sent[]> {
    const sent: Sent[] = [];
    const integrations: IntegrationDeps = { db, env, cipher, fetchFor: () => fake.fetch, now: () => now, onCredentialInvalid: async () => undefined };
    await createBookingProcessHandler({
      db,
      cipher,
      appUrl: APP,
      authSecret: "s".repeat(32),
      integrations,
      now: () => now,
      enqueueEmail: async (email, id) => void sent.push({ id, ...email }),
      enqueueJob: async () => undefined,
      payments: {
        decideRefund: (id) => decideRefundForJob(db, { enqueue, cipher }, id, now),
        tellRefund: (id, refunded, email) => tellRefund(db, { enqueue: async () => void sent.push({ id: refundDecidedJobId(id, refunded), ...email }), cipher }, id, refunded, email),
        closeUnpaid: async () => false,
      },
    })([{ id: "j1", data: { bookingId, event: "cancelled" }, retryCount: 0, retryLimit: 5 }]);
    return sent;
  }

  /** The booker cancels (their booking's job is queued, not run yet); the host deletes the account; Stripe is down. */
  async function cancelThenStoppedDeletion() {
    await db.update(eventType).set({ refundPolicy: { kind: "full" } });
    const made = await paidBooking(MONDAY);
    now = MONDAY - 2 * DAY;
    await cancelByAttendee(db, { uid: made.created.booking.uid, token: made.created.token, now });
    jobs = [];
    now += 5_000;
    fake.failNext(500, "Stripe is down");
    await expect(deleteAccount(db, "host1", now, { payments: payments(), emails: mail })).rejects.toBeInstanceOf(AccountDeletionStopped);
    return made;
  }

  it("leaves the telling to the booker's own job: their cancellation email, with its calendar cancellation and the refund, once", async () => {
    const made = await cancelThenStoppedDeletion();
    // The deletion decided the refund (it tried to send it) but emailed nobody: the booking still exists.
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: made.created.booking.id, refundedAmount: 5000, refundToldAmount: null });
    expect(emails()).toEqual([]);
    // Should nobody tell the booker, the fallback will, after the booking job's retries.
    expect(jobs.filter((j) => j.key === "paymentTell")).toEqual([
      { key: "paymentTell", payload: { paymentId: made.payment.id }, options: expect.objectContaining({ startAfter: new Date(now + TELL_FALLBACK_MS) }) },
    ]);

    const sent = await bookingJob(made.created.booking.id);
    expect(sent.filter((e) => e.to === made.email)).toEqual([
      expect.objectContaining({
        id: refundDecidedJobId(made.payment.id, 5000),
        template: "booking-cancelled",
        props: expect.objectContaining({ cancelledBy: "attendee", refund: { amount: 5000, refunded: 5000, currency: "EUR" }, ics: expect.objectContaining({ method: "CANCEL" }) }),
      }),
    ]);
    expect(await paymentRow(made.payment.id)).toMatchObject({ refundToldAmount: 5000, refundNoticeSealed: null });

    // The fallback finds the booker told; a later deletion that goes through tells nobody again.
    jobs = [];
    await tellIfUntold(db, { enqueue, cipher }, made.payment.id, now + TELL_FALLBACK_MS);
    await deleteAccount(db, "host1", now, { payments: payments(), emails: mail });
    expect(emails()).toEqual([]);
    expect(fake.refunds.map((r) => r.amount)).toEqual([5000]);
  });

  it("has the fallback tell the booker when no job is left to (it ran before, or died)", async () => {
    const made = await cancelThenStoppedDeletion();
    await tellIfUntold(db, { enqueue, cipher }, made.payment.id, now + TELL_FALLBACK_MS);
    await tellIfUntold(db, { enqueue, cipher }, made.payment.id, now + TELL_FALLBACK_MS);
    expect(emails()).toEqual([
      expect.objectContaining({
        id: refundDecidedJobId(made.payment.id, 5000),
        to: made.email,
        template: "booking-cancelled",
        props: expect.objectContaining({ cancelledBy: "attendee", refund: { amount: 5000, refunded: 5000, currency: "EUR" } }),
      }),
    ]);
    // The booking job, should it still run, does not tell them twice.
    expect((await bookingJob(made.created.booking.id)).filter((e) => e.to === made.email)).toEqual([]);
  });

  it("tells the booker itself when it goes through: their booking's job will find the booking gone", async () => {
    await db.update(eventType).set({ refundPolicy: { kind: "full" } });
    const made = await paidBooking(MONDAY);
    now = MONDAY - 2 * DAY;
    await cancelByAttendee(db, { uid: made.created.booking.uid, token: made.created.token, now });
    jobs = [];
    await deleteAccount(db, "host1", now, { payments: payments(), emails: mail });
    expect(emails()).toEqual([refundNotice(made.email, { cancelledBy: "attendee" })]);
    expect(await bookingJob(made.created.booking.id)).toEqual([]);
  });
});

describe("a process that stops in the middle of a deletion (the queue is the real one)", () => {
  let boss: PgBoss;
  beforeAll(async () => {
    boss = await startBoss(url, "producer");
  });
  afterAll(async () => {
    await boss.stop({ graceful: false, close: true });
  });
  /** Enqueues in the caller's transaction, as the web process does. */
  const inTx: TxEnqueue = async (tx, key, payload, options) => {
    await enqueueWith(boss, key, payload, { ...options, db: fromDrizzle(tx, sql) });
  };
  /** The email jobs committed for an address, as another connection (the worker) sees them. */
  const queuedFor = async (to: string) =>
    (await db.execute(sql`SELECT data->>'template' AS template FROM pgboss.job WHERE name = 'email.send' AND data->>'to' = ${to}`)).rows as { template: string }[];

  it("has the booker's cancellation email committed with the cancellation, before anything else runs", async () => {
    const made = await paidBooking(MONDAY);
    let atStop: unknown;
    // The process dies right after the first cancellation commits (here: its next step throws, and nothing after it runs).
    const died = new Error("process stopped");
    const deletion = deleteAccount(db, "host1", now, {
      payments: { ...payments(), enqueue: inTx },
      emails: { appUrl: APP, cipher, enqueue: inTx },
      cleanupExternal: async () => {
        atStop = await queuedFor(made.email);
        throw died;
      },
    });
    await deletion;
    expect(atStop).toEqual([{ template: "booking-cancelled" }]);
  });

  it("queues no email for a cancellation that did not commit", async () => {
    const made = await paidBooking(MONDAY);
    const failing: TxEnqueue = async (tx, key, payload, options) => {
      await inTx(tx, key, payload, options);
      throw new Error("connection lost");
    };
    await expect(deleteAccount(db, "host1", now, { payments: { ...payments(), enqueue: inTx }, emails: { appUrl: APP, cipher, enqueue: failing } })).rejects.toThrow("connection lost");
    expect(await queuedFor(made.email)).toEqual([]);
    expect((await db.select().from(booking).where(eq(booking.id, made.created.booking.id)))[0].status).toBe("accepted");
  });
});
