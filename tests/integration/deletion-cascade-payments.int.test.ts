import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { booking, eventType, payment } from "@/db/schema";
import { queueCreatedEffects } from "@/features/bookings/server/after-create";
import type { HostPlan } from "@/features/bookings/server/create";
import { cancelByAttendee, createBooking } from "@/features/bookings/server/service";
import { resolveBookingTarget } from "@/features/bookings/server/targets";
import { createEventType, deleteEventType, type EventTypeView, findPublicEventType, findPublicHost, type PublicHost } from "@/features/event-types/server/service";
import type { PaymentConfig } from "@/features/payments/server/config";
import type { DeletionPayments } from "@/features/payments/server/deletion";
import { decideRefundForJob, tellRefund } from "@/features/payments/server/deletion";
import { refundDecidedJobId } from "@/features/payments/server/refund-notice";
import { decideRefund, expirePayment, holdForPayment, sendRefund, startCheckout, type TxEnqueue } from "@/features/payments/server/service";
import { handlePaymentWebhook } from "@/features/payments/server/webhook";
import type { TeamActor } from "@/features/teams/server/access";
import { createTeamEventType, deleteTeamEventType, setHosts, setManaged } from "@/features/teams/server/event-types";
import { removeMember } from "@/features/teams/server/removal";
import { deleteTeam } from "@/features/teams/server/service";
import type { IntegrationDeps } from "@/features/calendars/server/credentials";
import { createMaintenanceHandler, REFUND_NOTICE_RETENTION_MS } from "@/jobs/maintenance";
import { type BookingProcessDeps, createBookingProcessHandler, RetrySyncError } from "@/jobs/booking-process";
import { createCipher } from "@/lib/crypto/encryption";
import { parseEnv } from "@/lib/env";
import { emailJobPayload, openEmail } from "@/lib/jobs/queues";
import { stripe } from "@/lib/payments/stripe";
import { createFakeStripe, type FakeStripe } from "./fakes/stripe";
import { testDatabase } from "./helpers";
import { adminWorld, code, form } from "./team-fixtures";

/**
 * PAY-003/004: bookings deleted with what they belong to — an event type, a team event type and
 * its members' copies, a managed copy taken from a member, a team — settle their money the way a
 * deleted account does. Open checkouts are closed (now, or by the queued close), a payment that
 * still comes in is refunded and the booker emailed, and a refund the booking's own job had not
 * decided yet is decided and emailed. Removing a member deletes no booking: their copies stay.
 */

const { db, close } = testDatabase();
afterAll(close);

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = Date.parse("2026-10-01T08:00:00Z"); // Thursday
const MONDAY = Date.parse("2026-10-05T10:00:00Z");
const APP = "https://meet.example";
const cipher = createCipher({ current: Buffer.alloc(32, 7).toString("base64") });
const who = (id: string): TeamActor => ({ id, role: id === "ada" ? "admin" : "user" });
const PRICE = { priceAmount: 5000, priceCurrency: "EUR", refundPolicy: { kind: "none" } };

let fake: FakeStripe;
let config: PaymentConfig;
let jobs: { key: string; payload: Record<string, unknown>; options?: { id?: string; startAfter?: Date } }[];
let now: number;
let teamId: string;
const enqueue: TxEnqueue = async (_tx, key, payload, options) => void jobs.push({ key, payload: payload as Record<string, unknown>, options });
const deps = () => ({ db, cipher, config, fetch: fake.fetch, enqueue, now: () => now, appUrl: APP });
/** Payments on: checkouts are closed at once, as `payment.expire` does. */
const payments = (): DeletionPayments => ({ enqueue, closeCheckout: (paymentId) => expirePayment(deps(), paymentId), cipher });
/** Payments switched off on the server: only the queued close is left. */
const paymentsOff = (): DeletionPayments => ({ enqueue, closeCheckout: null, cipher });
const webhook = (req: { body: string; headers: Headers }) => handlePaymentWebhook({ db, cipher, config, enqueue, now: () => now }, req.body, req.headers);

beforeEach(async () => {
  fake = createFakeStripe();
  config = { adapter: stripe, source: "env", secretKey: "sk_test_x", webhookSecret: fake.secret, mode: "test" };
  jobs = [];
  now = NOW;
  // "ada" admin and team member who manages "acme", "bob" manager, "cy" and "dee" members.
  teamId = await adminWorld(db);
});

type Target = { host: PublicHost; hosts?: HostPlan[]; hostsLabel?: string; eventType: EventTypeView };

/** Ada's own paid event type "consult". */
async function personalType(patch: Record<string, unknown> = {}): Promise<Target> {
  await createEventType(db, "ada", form({ title: "Consultation", slug: "consult", ...PRICE, ...patch }));
  const host = (await findPublicHost(db, "ada"))!;
  return { host, eventType: (await findPublicEventType(db, host.id, "consult"))! };
}

/** A paid round robin of the team between cy and dee. */
async function teamType(): Promise<{ id: string; target: Target }> {
  const id = await createTeamEventType(db, who("ada"), teamId, "round_robin", form({ ...PRICE }));
  await setHosts(db, who("ada"), teamId, id, { hosts: ["cy", "dee"].map((userId) => ({ userId, isFixed: false, weight: 100, priority: 2 })), roundRobinWindowDays: 30 });
  const t = (await resolveBookingTarget(db, { team: "acme", slug: "intro" }))!;
  return { id, target: { host: t.host, hosts: t.hosts, hostsLabel: t.displayName, eventType: t.eventType } };
}

/** A paid managed template assigned to cy: returns the template and cy's copy as a booking target. */
async function managedCopy(): Promise<{ templateId: string; copyId: string; target: Target }> {
  const templateId = await createTeamEventType(db, who("ada"), teamId, "managed", form({ ...PRICE }));
  await setManaged(db, who("ada"), teamId, templateId, { lockedFields: [], assignees: ["cy"], now });
  const [copy] = await db.select().from(eventType).where(eq(eventType.parentId, templateId));
  const host = (await findPublicHost(db, "cy"))!;
  return { templateId, copyId: copy.id, target: { host, eventType: (await findPublicEventType(db, host.id, "intro"))! } };
}

let n = 0;
/** Books like the booking page and opens the checkout. */
async function bookAndCheckout(target: Target, start = MONDAY) {
  const email = `grace${++n}@example.com`;
  const created = await createBooking(db, {
    ...target,
    start,
    durationMin: 30,
    booker: { name: "Grace", email, timeZone: "UTC", locale: "en" },
    guests: [],
    now,
    onCommit: async (tx, result) => {
      await queueCreatedEffects(tx, result, { cipher, enqueue: (async () => undefined) as never });
      await holdForPayment(tx, enqueue, { bookingId: result.booking.id, provider: "stripe", amount: 5000, currency: "EUR", holdUntil: now + 15 * MIN });
    },
  });
  expect(created.booking.status).toBe("awaiting_payment");
  await startCheckout(deps(), { bookingId: created.booking.id, token: created.token });
  const [row] = await db.select().from(payment).where(eq(payment.bookingId, created.booking.id));
  return { created, payment: row, email };
}

/** …and the booker pays: the signed webhook confirms the booking. */
async function paidBooking(target: Target, start = MONDAY) {
  const made = await bookAndCheckout(target, start);
  expect((await webhook(fake.pay(made.payment.externalId!, now))).body).toMatchObject({ outcome: "confirmed" });
  return made;
}

/** The booker cancels while at the checkout; the close queued for it never ran (payments off, or not yet). */
async function cancelledAtCheckout(target: Target) {
  const made = await bookAndCheckout(target);
  await cancelByAttendee(db, { uid: made.created.booking.uid, token: made.created.token, now });
  return made;
}

const paymentRow = async (id: string) => (await db.select().from(payment).where(eq(payment.id, id)))[0];
const bookingGone = async (id: string) => expect(await db.select().from(booking).where(eq(booking.id, id))).toEqual([]);
const emails = () => jobs.filter((j) => j.key === "emailSend").map((j) => ({ id: j.options?.id, ...openEmail(cipher, emailJobPayload.parse(j.payload)) }));
const notice = (to: string, props: Record<string, unknown>, template = "booking-cancelled") =>
  expect.objectContaining({ to, template, props: expect.objectContaining({ audience: "attendee", ...props }) });
const fullRefund = { refund: { amount: 5000, refunded: 5000, currency: "EUR" } };
async function runRefunds() {
  for (const job of jobs.filter((j) => j.key === "paymentRefund")) await sendRefund(deps(), job.payload.paymentId as string);
}

/**
 * The open checkout left by the deletion: its payment stays, unlinked, with the close queued and
 * the booker's notice kept; the booker still pays, and is refunded in full and told so.
 */
async function expectLatePaymentRefundedAndTold(made: Awaited<ReturnType<typeof bookAndCheckout>>) {
  expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, status: "pending" });
  expect((await paymentRow(made.payment.id)).refundNoticeSealed).toBeTruthy();
  expect(jobs.filter((j) => j.key === "paymentExpire").map((j) => j.payload)).toContainEqual({ paymentId: made.payment.id });
  jobs = [];
  expect((await webhook(fake.pay(made.payment.externalId!, now))).body).toMatchObject({ outcome: "refunded" });
  await runRefunds();
  expect(fake.refunds.map((r) => r.amount)).toEqual([5000]);
  expect(await paymentRow(made.payment.id)).toMatchObject({ status: "refunded", refundedAmount: 5000, refundNoticeSealed: null });
  expect(emails()).toEqual([notice(made.email, { cancelledBy: "attendee", ...fullRefund })]);
}

describe("deleting an event type", () => {
  it("keeps a cancelled booking's open checkout settled while payments are off: a payment that still comes in is refunded and emailed", async () => {
    const consult = await personalType();
    const made = await cancelledAtCheckout(consult);
    jobs = [];
    await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, paymentsOff());
    await bookingGone(made.created.booking.id);
    expect(await db.select().from(eventType).where(eq(eventType.id, consult.eventType.id))).toEqual([]);
    expect(emails()).toEqual([]); // nothing was paid
    await expectLatePaymentRefundedAndTold(made);
  });

  it("closes the checkout at once when Stripe can be reached", async () => {
    const consult = await personalType();
    const made = await cancelledAtCheckout(consult);
    jobs = [];
    await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
    expect(fake.sessions.get(made.payment.externalId!)!.status).toBe("expired");
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, status: "expired", checkoutUrl: null });
    expect(emails()).toEqual([]);
  });

  it("refunds and emails once a payment that went through just before, whose webhook had not arrived", async () => {
    const consult = await personalType();
    const made = await cancelledAtCheckout(consult);
    fake.pay(made.payment.externalId!, now); // paid at Stripe, webhook on its way
    jobs = [];
    await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
    await runRefunds();
    expect(fake.refunds.map((r) => r.amount)).toEqual([5000]);
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, status: "refunded", refundedAmount: 5000 });
    expect(emails()).toEqual([notice(made.email, { cancelledBy: "attendee", ...fullRefund })]);
    // The webhook arrives after all: nothing more goes back, nobody is emailed again.
    jobs = [];
    expect((await webhook(fake.pay(made.payment.externalId!, now))).body).toMatchObject({ outcome: "duplicate" });
    expect(jobs).toEqual([]);
  });

  it("leaves the close to the queued job when Stripe can't be reached", async () => {
    const consult = await personalType();
    const made = await cancelledAtCheckout(consult);
    jobs = [];
    fake.failNext(500, "Stripe is down");
    await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
    await bookingGone(made.created.booking.id);
    const queued = jobs.find((j) => j.key === "paymentExpire" && j.payload.paymentId === made.payment.id)!;
    expect(queued.options?.id).toBeTruthy();
    fake.pay(made.payment.externalId!, now);
    jobs = [];
    await expirePayment(deps(), made.payment.id);
    expect(await paymentRow(made.payment.id)).toMatchObject({ status: "refunded", refundedAmount: 5000 });
    expect(emails()).toEqual([notice(made.email, { cancelledBy: "attendee", ...fullRefund })]);
  });

  it("decides the refund of a paid booking the booker cancelled whose job never ran, by the policy, and emails the booker", async () => {
    const consult = await personalType({ refundPolicy: { kind: "notice", hours: 48, latePercent: 50 } });
    const made = await paidBooking(consult);
    now = MONDAY - 60 * MIN;
    await cancelByAttendee(db, { uid: made.created.booking.uid, token: made.created.token, now });
    jobs = []; // the booking job that would decide and email never ran
    await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, status: "partially_refunded", refundedAmount: 2500 });
    await runRefunds();
    expect(fake.refunds.map((r) => r.amount)).toEqual([2500]);
    expect(emails()).toEqual([notice(made.email, { cancelledBy: "attendee", refund: { amount: 5000, refunded: 2500, currency: "EUR" } })]);
  });

  it("refunds a declined paid booking in full whose job never ran, and tells the booker it was declined", async () => {
    const consult = await personalType({ refundPolicy: { kind: "notice", hours: 48, latePercent: 50 } });
    const made = await paidBooking(consult);
    // Declined by the host (as `applyDecision` records it); the job that refunds and emails never ran.
    await db.update(booking).set({ status: "rejected", rejectionReason: "Fully booked", decidedAt: new Date(now) }).where(eq(booking.id, made.created.booking.id));
    jobs = [];
    await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, status: "refunded", refundedAmount: 5000 });
    expect(emails()).toEqual([notice(made.email, { reason: "Fully booked", ...fullRefund }, "booking-rejected")]);
  });

  it("neither refunds nor emails again a refund the booking's own job already decided", async () => {
    const consult = await personalType({ refundPolicy: { kind: "full" } });
    const made = await paidBooking(consult);
    await cancelByAttendee(db, { uid: made.created.booking.uid, token: made.created.token, now });
    await decideRefund(db, enqueue, made.created.booking.id, now); // the job ran
    jobs = [];
    await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, status: "refunded", refundedAmount: 5000 });
    expect(jobs).toEqual([]);
  });

  it("declines a paid request its host never confirmed, refunding it in full and telling the booker", async () => {
    const consult = await personalType({ requiresConfirmation: true, refundPolicy: { kind: "none" } });
    const made = await paidBooking(consult);
    expect((await db.select().from(booking).where(eq(booking.id, made.created.booking.id)))[0].status).toBe("pending");
    now = MONDAY + DAY; // its time passed without a decision
    jobs = [];
    await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, status: "refunded", refundedAmount: 5000 });
    expect(emails()).toEqual([notice(made.email, fullRefund, "booking-rejected")]);
  });

  it("tells the booker once when the booking's own job runs while the event type is deleted", async () => {
    const consult = await personalType({ refundPolicy: { kind: "full" } });
    const made = await paidBooking(consult);
    now = MONDAY - 3 * DAY;
    await cancelByAttendee(db, { uid: made.created.booking.uid, token: made.created.token, now });
    jobs = [];
    const env = parseEnv({ DATABASE_URL: "postgres://x@localhost/x", APP_URL: APP, AUTH_SECRET: "x".repeat(32), ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"), SMTP_HOST: "localhost", SMTP_FROM: "t@x.test" });
    const integrations: IntegrationDeps = { db, env, cipher, fetchFor: () => fake.fetch, now: () => now, onCredentialInvalid: async () => undefined };
    const jobEmails: unknown[] = [];
    await createBookingProcessHandler({
      db,
      cipher,
      appUrl: APP,
      authSecret: "s".repeat(32),
      integrations,
      now: () => now,
      enqueueEmail: async (email) => void jobEmails.push(email),
      enqueueJob: async () => undefined,
      payments: {
        // The job has read the booking; the deletion takes the payment's lock first and commits.
        decideRefund: async (id) => {
          await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
          return decideRefundForJob(db, { enqueue, cipher }, id, now);
        },
        tellRefund: async (id, refunded, email) => {
          const told = await tellRefund(db, { enqueue: async () => undefined, cipher }, id, refunded, email);
          if (told) jobEmails.push(email);
          return told;
        },
        closeUnpaid: async () => false,
      },
    })([{ id: "j1", data: { bookingId: made.created.booking.id, event: "cancelled" }, retryCount: 0, retryLimit: 5 }]);
    expect(jobEmails).toEqual([]);
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, status: "refunded", refundedAmount: 5000 });
    expect(emails()).toEqual([notice(made.email, { cancelledBy: "attendee", ...fullRefund })]);
  });

  describe("a booking job that decided the refund and stopped to retry its calendar sync", () => {
    const env = parseEnv({ DATABASE_URL: "postgres://x@localhost/x", APP_URL: APP, AUTH_SECRET: "x".repeat(32), ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"), SMTP_HOST: "localhost", SMTP_FROM: "t@x.test" });
    const integrations: IntegrationDeps = { db, env, cipher, fetchFor: () => fake.fetch, now: () => now, onCredentialInvalid: async () => undefined };
    /** The calendar provider can't be reached: the cancel sync fails transiently, so the job retries. */
    const unreachable = {
      ...integrations,
      get db(): never {
        throw new Error("calendar provider unreachable");
      },
    } as IntegrationDeps;
    type Sent = { id?: string; to: string; template: string; props: Record<string, unknown> };

    /** The worker's booking job, wired as `jobs/register.ts` wires it; `around` wraps its payment steps. */
    function bookingJob(around: Partial<NonNullable<BookingProcessDeps["payments"]>> = {}, mailQueueDown = false) {
      const sent: Sent[] = [];
      const run = (bookingId: string, attempt: number, calendars = integrations) =>
        createBookingProcessHandler({
          db,
          cipher,
          appUrl: APP,
          authSecret: "s".repeat(32),
          integrations: calendars,
          now: () => now,
          enqueueEmail: async (email, id) => {
            if (mailQueueDown) throw new Error("queue unavailable");
            sent.push({ id, ...(email as Omit<Sent, "id">) });
          },
          enqueueJob: async () => undefined,
          payments: {
            decideRefund: (id) => decideRefundForJob(db, { enqueue, cipher }, id, now),
            // The worker's `tellRefund`, its queue being this job's mailbox.
            tellRefund: (id, refunded, email) =>
              tellRefund(
                db,
                {
                  enqueue: async () => {
                    if (mailQueueDown) throw new Error("queue unavailable");
                    sent.push({ id: refundDecidedJobId(id, refunded), ...(email as Omit<Sent, "id">) });
                  },
                  cipher,
                },
                id,
                refunded,
                email,
              ),
            closeUnpaid: async () => false,
            ...around,
          },
        })([{ id: "j1", data: { bookingId, event: "cancelled" }, retryCount: attempt, retryLimit: 5 }]);
      return { sent, run, toBooker: (to: string) => sent.filter((e) => e.to === to) };
    }

    async function cancelledPaid(refundPolicy: Record<string, unknown> = { kind: "full" }) {
      const consult = await personalType({ refundPolicy });
      const made = await paidBooking(consult);
      now = MONDAY - 3 * DAY;
      await cancelByAttendee(db, { uid: made.created.booking.uid, token: made.created.token, now });
      jobs = [];
      return { consult, made, bookingId: made.created.booking.id };
    }

    it("tells the booker once when the event type is deleted before the retry", async () => {
      const { consult, made, bookingId } = await cancelledPaid();
      const job = bookingJob();
      await expect(job.run(bookingId, 0, unreachable)).rejects.toBeInstanceOf(RetrySyncError);
      expect(job.sent).toEqual([]);
      expect(await paymentRow(made.payment.id)).toMatchObject({ status: "refunded", refundedAmount: 5000 });

      await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
      await job.run(bookingId, 1);

      expect(job.sent).toEqual([]);
      expect(emails()).toEqual([notice(made.email, { cancelledBy: "attendee", ...fullRefund })]);
      expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, status: "refunded", refundedAmount: 5000, refundNoticeSealed: null });
      // The refund itself was queued once, by the job.
      expect(jobs.filter((j) => j.key === "paymentRefund")).toHaveLength(1);
    });

    it("tells the booker of a partial refund once when the event type is deleted before the retry", async () => {
      const { consult, made, bookingId } = await cancelledPaid({ kind: "notice", hours: 96, latePercent: 50 });
      const job = bookingJob();
      await expect(job.run(bookingId, 0, unreachable)).rejects.toBeInstanceOf(RetrySyncError);
      await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
      await job.run(bookingId, 1);
      expect(job.sent).toEqual([]);
      expect(emails()).toEqual([notice(made.email, { cancelledBy: "attendee", refund: { amount: 5000, refunded: 2500, currency: "EUR" } })]);
      expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, status: "partially_refunded", refundedAmount: 2500, refundNoticeSealed: null });
    });

    it("tells the booker once when the deletion lands right after the job decided the refund", async () => {
      const { consult, made, bookingId } = await cancelledPaid();
      const job = bookingJob({
        decideRefund: async (id) => {
          const owed = await decideRefundForJob(db, { enqueue, cipher }, id, now);
          await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
          return owed;
        },
      });
      await job.run(bookingId, 0);
      expect(job.sent).toEqual([]);
      expect(emails()).toEqual([notice(made.email, { cancelledBy: "attendee", ...fullRefund })]);
    });

    it("tells the booker from the retry when nothing is deleted, and a later deletion tells nobody again", async () => {
      const { consult, made, bookingId } = await cancelledPaid();
      const job = bookingJob();
      await expect(job.run(bookingId, 0, unreachable)).rejects.toBeInstanceOf(RetrySyncError);
      await job.run(bookingId, 1);
      expect(job.toBooker(made.email)).toEqual([expect.objectContaining({ template: "booking-cancelled", props: expect.objectContaining(fullRefund) })]);
      expect(await paymentRow(made.payment.id)).toMatchObject({ refundNoticeSealed: null });
      await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
      expect(emails()).toEqual([]);
    });

    it("keeps the job's notice through maintenance when the booking was paid more than 30 days before", async () => {
      const { consult, made, bookingId } = await cancelledPaid();
      await db.update(payment).set({ createdAt: new Date(now - REFUND_NOTICE_RETENTION_MS - DAY) }).where(eq(payment.id, made.payment.id));
      const job = bookingJob();
      await expect(job.run(bookingId, 0, unreachable)).rejects.toBeInstanceOf(RetrySyncError);
      await createMaintenanceHandler({ db, now: () => new Date(now + 10 * MIN) })();
      expect((await paymentRow(made.payment.id)).refundNoticeSealed).toBeTruthy();
      await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
      expect(emails()).toEqual([notice(made.email, { cancelledBy: "attendee", ...fullRefund })]);
    });

    it("tells the booker once when the job is retried after it told them, however late", async () => {
      const { made, bookingId } = await cancelledPaid();
      const job = bookingJob({
        // The booker's email is queued and recorded, then something after it fails: the job retries.
        tellRefund: async (id, refunded, email) => {
          await tellRefund(db, { enqueue: async () => void job.sent.push({ id: refundDecidedJobId(id, refunded), ...(email as Omit<Sent, "id">) }), cipher }, id, refunded, email);
          throw new Error("worker stopped");
        },
      });
      await expect(job.run(bookingId, 0)).rejects.toThrow("worker stopped");
      // The queue forgot the email's id long ago (its rows are pruned): the marker on the payment is what counts.
      const retry = bookingJob();
      now += 2 * DAY;
      await retry.run(bookingId, 1);
      expect(job.toBooker(made.email)).toHaveLength(1);
      expect(retry.toBooker(made.email)).toEqual([]);
      expect(await paymentRow(made.payment.id)).toMatchObject({ refundToldAmount: 5000, refundNoticeSealed: null });
    });

    it("keeps the notice when the job's last attempt could not queue the booker's email", async () => {
      const { consult, made, bookingId } = await cancelledPaid();
      await bookingJob({}, true).run(bookingId, 5);
      expect((await paymentRow(made.payment.id)).refundNoticeSealed).toBeTruthy();
      await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
      expect(emails()).toEqual([notice(made.email, { cancelledBy: "attendee", ...fullRefund })]);
    });

    it("tells the booker once when the deletion lands while the job emails", async () => {
      const { consult, made, bookingId } = await cancelledPaid();
      const job = bookingJob({
        // The job is about to queue the booker's email when the event type is deleted.
        tellRefund: async (id, refunded, email) => {
          await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
          return tellRefund(db, { enqueue: async () => void job.sent.push({ id: "from-job", ...(email as Omit<Sent, "id">) }), cipher }, id, refunded, email);
        },
      });
      await job.run(bookingId, 0);
      expect(emails()).toEqual([notice(made.email, { cancelledBy: "attendee", ...fullRefund })]);
      expect(job.toBooker(made.email)).toEqual([]);
    });

    it("tells a booker whose refund is nothing, when the event type is deleted before the retry", async () => {
      const { consult, made, bookingId } = await cancelledPaid({ kind: "none" });
      const job = bookingJob();
      await expect(job.run(bookingId, 0, unreachable)).rejects.toBeInstanceOf(RetrySyncError);
      expect((await paymentRow(made.payment.id)).refundNoticeSealed).toBeTruthy();
      await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
      await job.run(bookingId, 1);
      expect(job.sent).toEqual([]);
      // The email says nothing goes back, and why (the host's policy).
      expect(emails()).toEqual([notice(made.email, { cancelledBy: "attendee", refund: { amount: 5000, refunded: 0, currency: "EUR" } })]);
      expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, status: "paid", refundedAmount: 0, refundToldAmount: 0, refundNoticeSealed: null });
      expect(jobs.filter((j) => j.key === "paymentRefund")).toEqual([]);
    });

    it("tells a booker whose refund is nothing once, from the job, when nothing is deleted", async () => {
      const { consult, made, bookingId } = await cancelledPaid({ kind: "none" });
      const job = bookingJob();
      await job.run(bookingId, 0);
      expect(job.toBooker(made.email)).toEqual([expect.objectContaining({ template: "booking-cancelled", props: expect.objectContaining({ refund: { amount: 5000, refunded: 0, currency: "EUR" } }) })]);
      await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
      expect(emails()).toEqual([]);
    });
  });

  it("keeps a past paid booking's payment as it was, without a refund or an email", async () => {
    const consult = await personalType();
    const made = await paidBooking(consult);
    now = MONDAY + DAY;
    jobs = [];
    await deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments());
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, status: "paid", refundedAmount: 0 });
    expect(jobs).toEqual([]);
  });

  it("is still refused while a booking waits for its payment, and touches nothing", async () => {
    const consult = await personalType();
    const made = await bookAndCheckout(consult);
    jobs = [];
    await expect(deleteEventType(db, { id: "ada", role: "user" }, consult.eventType.id, now, payments())).rejects.toMatchObject({ code: "HAS_UPCOMING_BOOKINGS" });
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: made.created.booking.id, status: "pending", refundNoticeSealed: null });
    expect(fake.sessions.get(made.payment.externalId!)!.status).toBe("open");
    expect(jobs).toEqual([]);
  });

  it("answers NOT_FOUND for another person's event type, whatever its bookings", async () => {
    const consult = await personalType();
    await bookAndCheckout(consult);
    await expect(deleteEventType(db, { id: "cy", role: "user" }, consult.eventType.id, now, payments())).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("deleting a team event type", () => {
  it("settles the open checkout of a cancelled booking", async () => {
    const rr = await teamType();
    const made = await cancelledAtCheckout(rr.target);
    jobs = [];
    await deleteTeamEventType(db, who("ada"), teamId, rr.id, now, paymentsOff());
    await bookingGone(made.created.booking.id);
    await expectLatePaymentRefundedAndTold(made);
  });

  it("settles the bookings of the members' copies of a managed template, which go with it", async () => {
    const managed = await managedCopy();
    const open = await cancelledAtCheckout(managed.target);
    const paid = await paidBooking(managed.target, MONDAY + 60 * MIN);
    await cancelByAttendee(db, { uid: paid.created.booking.uid, token: paid.created.token, now });
    jobs = [];
    await deleteTeamEventType(db, who("ada"), teamId, managed.templateId, now, paymentsOff());
    expect(await db.select().from(eventType).where(eq(eventType.id, managed.copyId))).toEqual([]);
    await bookingGone(open.created.booking.id);
    await bookingGone(paid.created.booking.id);
    // The paid one: its policy ("none") gives a booker who cancels nothing back. Its job never ran,
    // so the deletion tells the booker that nothing goes back, and why.
    expect(await paymentRow(paid.payment.id)).toMatchObject({ bookingId: null, status: "paid", refundedAmount: 0, refundToldAmount: 0 });
    expect(emails()).toEqual([expect.objectContaining({ to: paid.email, template: "booking-cancelled", props: expect.objectContaining({ cancelledBy: "attendee", refund: { amount: 5000, refunded: 0, currency: "EUR" } }) })]);
    await expectLatePaymentRefundedAndTold(open);
  });

  it("is still refused while a member's copy has a booking waiting for its payment", async () => {
    const managed = await managedCopy();
    const made = await bookAndCheckout(managed.target);
    expect(await code(deleteTeamEventType(db, who("ada"), teamId, managed.templateId, now, payments()))).toBe("FORBIDDEN:has_upcoming_bookings");
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: made.created.booking.id, status: "pending" });
  });
});

describe("taking a managed copy from a member", () => {
  it("settles the copy's bookings before the copy goes", async () => {
    const managed = await managedCopy();
    const made = await cancelledAtCheckout(managed.target);
    jobs = [];
    const out = await setManaged(db, who("ada"), teamId, managed.templateId, { lockedFields: [], assignees: [], now }, paymentsOff());
    expect(out.detached).toEqual([]);
    expect(await db.select().from(eventType).where(eq(eventType.id, managed.copyId))).toEqual([]);
    await bookingGone(made.created.booking.id);
    await expectLatePaymentRefundedAndTold(made);
  });

  it("closes the checkout at once when Stripe can be reached", async () => {
    const managed = await managedCopy();
    const made = await cancelledAtCheckout(managed.target);
    await setManaged(db, who("ada"), teamId, managed.templateId, { lockedFields: [], assignees: [], now }, payments());
    expect(fake.sessions.get(made.payment.externalId!)!.status).toBe("expired");
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: null, status: "expired" });
  });
});

describe("deleting a team", () => {
  it("settles the open checkouts and undecided refunds of its event types' bookings", async () => {
    const rr = await teamType();
    await db.update(eventType).set({ refundPolicy: { kind: "notice", hours: 48, latePercent: 50 } }).where(eq(eventType.id, rr.id));
    const target = { ...rr.target, eventType: { ...rr.target.eventType, refundPolicy: { kind: "notice" as const, hours: 48, latePercent: 50 } } };
    const open = await cancelledAtCheckout(target);
    const paid = await paidBooking(target, MONDAY + 60 * MIN);
    await cancelByAttendee(db, { uid: paid.created.booking.uid, token: paid.created.token, now });
    jobs = [];
    await deleteTeam(db, who("ada"), teamId, now, paymentsOff());
    await bookingGone(open.created.booking.id);
    await bookingGone(paid.created.booking.id);
    // Cancelled days ahead: the policy gives it all back, and the booker hears so.
    expect(await paymentRow(paid.payment.id)).toMatchObject({ bookingId: null, status: "refunded", refundedAmount: 5000 });
    expect(emails()).toEqual([notice(paid.email, { cancelledBy: "attendee", ...fullRefund })]);
    await runRefunds();
    expect(fake.refunds.map((r) => r.amount)).toEqual([5000]);
    fake.refunds.length = 0;
    await expectLatePaymentRefundedAndTold(open);
  });

  it("keeps the members' managed copies and their bookings, payments still linked", async () => {
    const managed = await managedCopy();
    const made = await cancelledAtCheckout(managed.target);
    jobs = [];
    await deleteTeam(db, who("ada"), teamId, now, paymentsOff());
    expect(await db.select().from(eventType).where(and(eq(eventType.id, managed.copyId), isNull(eventType.parentId)))).toHaveLength(1);
    expect(await paymentRow(made.payment.id)).toMatchObject({ bookingId: made.created.booking.id, status: "pending", refundNoticeSealed: null });
    expect(jobs).toEqual([]);
  });
});

describe("removing a member", () => {
  it("deletes none of their bookings: a copy with a paid booking and an open checkout stays, payments linked", async () => {
    const managed = await managedCopy();
    const open = await cancelledAtCheckout(managed.target);
    const paid = await paidBooking(managed.target, MONDAY + 60 * MIN);
    now = MONDAY + DAY; // the paid meeting took place
    const hooks = { onReassigned: async () => undefined, onCancelled: async () => undefined };
    await removeMember(db, { actorId: who("ada"), teamId, userId: "cy", futureBookings: "cancel", now }, hooks);
    expect(await db.select().from(eventType).where(and(eq(eventType.id, managed.copyId), isNull(eventType.parentId)))).toHaveLength(1);
    expect(await paymentRow(open.payment.id)).toMatchObject({ bookingId: open.created.booking.id, status: "pending" });
    expect(await paymentRow(paid.payment.id)).toMatchObject({ bookingId: paid.created.booking.id, status: "paid" });
  });
});
