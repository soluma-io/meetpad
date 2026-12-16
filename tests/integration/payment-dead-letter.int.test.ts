import { eq, sql } from "drizzle-orm";
import type { PgBoss } from "pg-boss";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { auditEvent, payment } from "@/db/schema";
import { createPaymentDeadHandler } from "@/jobs/payments";
import { registerWorkers } from "@/jobs/register";
import { createCipher } from "@/lib/crypto/encryption";
import { parseEnv } from "@/lib/env";
import { startBoss } from "@/lib/jobs/boss";
import { enqueueWith } from "@/lib/jobs/enqueue";
import { QUEUES } from "@/lib/jobs/queues";
import { createFakeStripe } from "./fakes/stripe";
import { clearAuditLog, testDatabase } from "./helpers";

/**
 * A payment job that gives up (its retries spent) lands in its dead-letter queue. The worker
 * records it in the audit log, so an administrator sees the checkout left open or the refund not
 * sent (Settings > Audit log, "All payment events"), with what is needed to finish it in Stripe.
 */

const { db, url, close } = testDatabase();
const cipher = createCipher({ current: Buffer.alloc(32, 5).toString("base64") });
const base = {
  DATABASE_URL: url,
  APP_URL: "http://localhost:3000",
  AUTH_SECRET: "x".repeat(32),
  ENCRYPTION_KEY: Buffer.alloc(32, 5).toString("base64"),
  SMTP_HOST: "localhost",
  SMTP_FROM: "t@x.test",
};
/** Payments switched off: no keys in the environment, none saved in Settings. */
const paymentsOff = parseEnv(base);

async function insertPayment(id: string, patch: Partial<typeof payment.$inferInsert> = {}) {
  await db.insert(payment).values({ id, bookingId: null, provider: "stripe", amount: 5000, currency: "EUR", externalId: `cs_${id}`, holdUntil: new Date("2026-10-01T08:15:00Z"), ...patch });
}

const events = () => db.select().from(auditEvent).where(sql`${auditEvent.action} like 'payment.%'`);

beforeEach(async () => {
  await db.execute(sql`TRUNCATE "payment", "payment_settings" CASCADE`);
  await clearAuditLog(db);
});

describe("dead payment jobs reach the audit log", () => {
  it("records a checkout that could not be closed because payments are switched off", async () => {
    await insertPayment("p1");
    const handle = createPaymentDeadHandler({ db, cipher, env: paymentsOff }, "paymentExpire");
    await handle([{ id: "job1", data: { paymentId: "p1" } }]);
    expect(await events()).toEqual([
      expect.objectContaining({
        action: "payment.checkout_close_failed",
        actorId: null,
        targetType: "payment",
        targetId: "p1",
        targetLabel: "cs_p1",
        data: { reason: "payments_off", amount: 5000, currency: "EUR", status: "pending", checkout: "cs_p1", job: "job1" },
      }),
    ]);
  });

  it("records a refund that could not be sent while Stripe was set up, with its payment intent", async () => {
    await insertPayment("p2", { status: "refunded", refundedAmount: 5000, externalPaymentId: "pi_p2", bookingId: null });
    const fake = createFakeStripe();
    const env = parseEnv({ ...base, STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: fake.secret });
    await createPaymentDeadHandler({ db, cipher, env }, "paymentRefund")([{ id: "job2", data: { paymentId: "p2" } }]);
    const [event] = await events();
    expect(event).toMatchObject({
      action: "payment.refund_failed",
      targetId: "p2",
      data: { reason: "provider_error", amount: 5000, refunded: 5000, sent: 0, currency: "EUR", status: "refunded", paymentIntent: "pi_p2", job: "job2" },
    });
  });

  it("still records a job whose payment row is gone", async () => {
    await createPaymentDeadHandler({ db, cipher, env: paymentsOff }, "paymentExpire")([{ id: "job3", data: { paymentId: "missing" } }]);
    expect(await events()).toEqual([expect.objectContaining({ action: "payment.checkout_close_failed", targetId: "missing", data: { reason: "payments_off", job: "job3" } })]);
  });

  it("records the same dead job once, however often it is delivered", async () => {
    await insertPayment("p4");
    const handle = createPaymentDeadHandler({ db, cipher, env: paymentsOff }, "paymentExpire");
    await handle([{ id: "job4", data: { paymentId: "p4" } }]);
    await handle([{ id: "job4", data: { paymentId: "p4" } }]);
    expect(await events()).toHaveLength(1);
  });
});

describe("the worker, end to end", () => {
  let boss: PgBoss;
  beforeAll(async () => {
    boss = await startBoss(url, "worker");
    await registerWorkers(boss, { db, ownerDb: db, cipher, env: paymentsOff, from: "MeetPad <no-reply@test.local>", mailer: { send: async () => undefined } });
  });
  afterAll(async () => {
    await boss.stop({ graceful: false, close: true });
    await close();
  });

  it("moves a close that gives up with payments off to payment.expire.dead and into the audit log", async () => {
    await insertPayment("p5");
    // The queue retries 8 times over about 45 minutes; this job gives up at its first failure.
    await enqueueWith(boss, "paymentExpire", { paymentId: "p5" }, { retryLimit: 0 });
    const deadline = Date.now() + 20_000;
    let rows = await events();
    while (rows.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
      rows = await events();
    }
    expect(rows).toEqual([expect.objectContaining({ action: "payment.checkout_close_failed", targetId: "p5", data: expect.objectContaining({ reason: "payments_off", checkout: "cs_p5" }) })]);
    expect(QUEUES.paymentExpire.deadLetter).toBe("payment.expire.dead");
    expect((await db.select().from(payment).where(eq(payment.id, "p5")))[0].status).toBe("pending");
  });
});
