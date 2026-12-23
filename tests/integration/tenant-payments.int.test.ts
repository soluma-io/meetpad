import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { booking, bookingHost, eventType, organization, payment, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { loadPaymentConfig, paymentsAvailable, paymentSettingsView, savePaymentSettings } from "@/features/payments/server/config";
import { countPaymentsToReview, hostPaymentsToReview } from "@/features/payments/server/review";
import { createPaymentRefundHandler } from "@/jobs/payments";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import type { Env } from "@/lib/env";
import { asJobOrganization, JOB_ORGANIZATION } from "@/lib/jobs/enqueue";
import { createFakeStripe } from "./fakes/stripe";
import { resetDatabase, testDatabase } from "./helpers";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * Each organization's own Stripe account (ADR-0023, Stage 3). Every organization saves its own
 * keys and sees only them; STRIPE_* in the environment belong to `default` alone; a webhook is
 * checked with the secret of the organization its path names, before any payment is looked up;
 * a payment job uses its organization's keys. The app connection is the app role under row-level
 * security, as on a server with MULTI_TENANT=true.
 */

const A = "org-a";
const B = "org-b";
const C = "org-c";
const DEFAULT = "default";
const KEY = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
const KEYS = {
  [A]: { secretKey: "sk_test_aaaa1111", webhookSecret: "whsec_aaaa2222" },
  [B]: { secretKey: "sk_test_bbbb3333", webhookSecret: "whsec_bbbb4444" },
};
const ENV_KEYS = { STRIPE_SECRET_KEY: "sk_test_envv5555", STRIPE_WEBHOOK_SECRET: "whsec_envv6666" };
const noEnv = { STRIPE_SECRET_KEY: undefined, STRIPE_WEBHOOK_SECRET: undefined, STRIPE_API_BASE: undefined };

const state = vi.hoisted(() => ({ db: null as Database | null, env: {} as Record<string, string | undefined> }));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => state.db! }));
vi.mock("@/lib/env", async (orig) => ({
  ...(await orig<typeof import("@/lib/env")>()),
  getEnv: () => ({ APP_URL: "https://meet.test", ENCRYPTION_KEY: KEY, ...state.env }),
}));

const { POST: postFor } = await import("@/app/api/payments/stripe/webhook/[organization]/route");
const { POST: postLegacy } = await import("@/app/api/payments/stripe/webhook/route");
const { deletionPayments } = await import("@/features/payments/server/runtime");

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };
const cipher = cipherFromEnv({ ENCRYPTION_KEY: KEY });
const fakeFor = (secret: string) => createFakeStripe({ webhookSecret: secret });
const previousMode = process.env.MULTI_TENANT;

beforeAll(async () => {
  process.env.MULTI_TENANT = "true";
  owner = testDatabase();
  await createAppRole(owner.db);
  app = createTenantDatabase(appRoleUrl(owner.url), 2);
  state.db = app.db;
});

afterAll(async () => {
  await owner.db.execute(sql`TRUNCATE "payment" CASCADE`);
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  await app.close();
  await owner.close();
  if (previousMode === undefined) delete process.env.MULTI_TENANT;
  else process.env.MULTI_TENANT = previousMode;
});

beforeEach(async () => {
  await owner.db.execute(sql`TRUNCATE "payment" CASCADE`);
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  for (const org of [A, B, C]) await owner.db.insert(organization).values({ id: org, name: org.toUpperCase(), slug: org });
  for (const org of [DEFAULT, A, B, C]) {
    await owner.db.insert(user).values({ id: `${org}_admin`, organizationId: org, name: "Admin", email: "admin@example.com", emailVerified: true });
  }
  for (const org of [A, B] as const) {
    await runAsTenant(org, () => savePaymentSettings(app.db, cipher, KEYS[org], `${org}_admin`));
  }
  state.env = {};
});

/** A pending checkout of `org` (its booking already gone, so nothing else is needed). */
async function pendingPayment(org: string, id: string) {
  await owner.db.insert(payment).values({
    id,
    organizationId: org,
    provider: "stripe",
    externalId: `cs_${id}`,
    amount: 5000,
    currency: "EUR",
    holdUntil: new Date(Date.now() + 60_000),
  });
}

const statusOf = async (id: string) => (await owner.db.select({ status: payment.status }).from(payment).where(eq(payment.id, id)))[0]?.status;

/** The `checkout.session.expired` webhook about payment `id`, signed with `secret`. */
function expiredWebhook(id: string, secret: string) {
  const { body, headers } = fakeFor(secret).webhook("checkout.session.expired", { id: `cs_${id}`, object: "checkout.session", status: "expired" });
  return new Request("https://hooks.meet.test/", { method: "POST", body, headers });
}

const deliver = async (org: string, request: Request) => {
  const response = await postFor(request, { params: Promise.resolve({ organization: org }) });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

describe("keys per organization", () => {
  it("each organization saves its own keys and sees only them", async () => {
    for (const org of [A, B] as const) {
      const config = await runAsTenant(org, () => loadPaymentConfig(app.db, noEnv, cipher));
      expect(config).toMatchObject({ source: "settings", secretKey: KEYS[org].secretKey, webhookSecret: KEYS[org].webhookSecret, mode: "test" });
      expect(await runAsTenant(org, () => paymentSettingsView(app.db, noEnv, cipher))).toEqual({
        source: "settings",
        mode: "test",
        secretKeyHint: `…${KEYS[org].secretKey.slice(-4)}`,
        webhookSecretHint: `…${KEYS[org].webhookSecret.slice(-4)}`,
      });
      expect(await runAsTenant(org, () => paymentsAvailable(app.db, noEnv))).toBe(true);
    }
    expect(await runAsTenant(C, () => loadPaymentConfig(app.db, noEnv, cipher))).toBeNull();
    expect(await runAsTenant(C, () => paymentsAvailable(app.db, noEnv))).toBe(false);
  });

  it("gives the environment's keys to `default` only", async () => {
    const env = { ...noEnv, ...ENV_KEYS };
    expect(await runAsTenant(DEFAULT, () => loadPaymentConfig(app.db, env, cipher))).toMatchObject({ source: "env", secretKey: ENV_KEYS.STRIPE_SECRET_KEY });
    expect(await runAsTenant(DEFAULT, () => paymentSettingsView(app.db, env, cipher))).toMatchObject({ source: "env" });
    // The environment wins over `default`'s own saved keys, as before organizations.
    await runAsTenant(DEFAULT, () => savePaymentSettings(app.db, cipher, { secretKey: "sk_test_dflt7777", webhookSecret: "whsec_dflt8888" }, `${DEFAULT}_admin`));
    expect(await runAsTenant(DEFAULT, () => loadPaymentConfig(app.db, env, cipher))).toMatchObject({ source: "env" });
    // Another organization keeps its own keys, and one without any has none.
    expect(await runAsTenant(A, () => loadPaymentConfig(app.db, env, cipher))).toMatchObject({ source: "settings", secretKey: KEYS[A].secretKey });
    expect(await runAsTenant(C, () => loadPaymentConfig(app.db, env, cipher))).toBeNull();
    expect(await runAsTenant(C, () => paymentsAvailable(app.db, env))).toBe(false);
    expect((await runAsTenant(C, () => paymentSettingsView(app.db, env, cipher))).source).toBeNull();
  });

  it("closes no checkout with another organization's keys when an account is deleted", async () => {
    state.env = ENV_KEYS;
    const forC = await runAsTenant(C, () => deletionPayments(app.db));
    expect(forC.closeCheckout).toBeNull();
    expect(forC.sendRefund).toBeNull();
    expect((await runAsTenant(B, () => deletionPayments(app.db))).sendRefund).not.toBeNull();
  });
});

describe("the webhook per organization", () => {
  it("accepts a body signed with the organization's own secret", async () => {
    await pendingPayment(A, "pay_a");
    expect(await deliver(A, expiredWebhook("pay_a", KEYS[A].webhookSecret))).toEqual({ status: 200, body: { received: true } });
    expect(await statusOf("pay_a")).toBe("expired");
  });

  it("refuses another organization's signature before it looks up any payment", async () => {
    await pendingPayment(B, "pay_b");
    expect(await deliver(B, expiredWebhook("pay_b", KEYS[A].webhookSecret))).toEqual({ status: 400, body: { error: "Invalid signature" } });
    expect(await statusOf("pay_b")).toBe("pending");
    // Correctly signed for A, about B's checkout: A can't see it.
    expect((await deliver(A, expiredWebhook("pay_b", KEYS[A].webhookSecret))).status).toBe(200);
    expect(await statusOf("pay_b")).toBe("pending");
    // B's own secret, at B's path: acted on.
    expect((await deliver(B, expiredWebhook("pay_b", KEYS[B].webhookSecret))).status).toBe(200);
    expect(await statusOf("pay_b")).toBe("expired");
  });

  it("answers an unknown organization, a malformed id and one without payments alike", async () => {
    state.env = ENV_KEYS;
    const answers = await Promise.all(
      ["nobody", C, "Not_An_Id!", "x".repeat(80)].map((org) => deliver(org, expiredWebhook("pay_x", ENV_KEYS.STRIPE_WEBHOOK_SECRET))),
    );
    for (const answer of answers) expect(answer).toEqual({ status: 404, body: { error: "Payments are not configured" } });
  });

  it("refuses a body that is far too large before anything else", async () => {
    const response = await postFor(new Request("https://hooks.meet.test/", { method: "POST", body: "x".repeat(600 * 1024) }), {
      params: Promise.resolve({ organization: A }),
    });
    expect(response.status).toBe(413);
  });

  it("keeps the old path working for `default`, with the environment's secret", async () => {
    state.env = ENV_KEYS;
    await pendingPayment(DEFAULT, "pay_d");
    await pendingPayment(A, "pay_a");
    const legacy = async (request: Request) => {
      const response = await postLegacy(request);
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    expect(await legacy(expiredWebhook("pay_a", KEYS[A].webhookSecret))).toEqual({ status: 400, body: { error: "Invalid signature" } });
    expect(await legacy(expiredWebhook("pay_d", ENV_KEYS.STRIPE_WEBHOOK_SECRET))).toEqual({ status: 200, body: { received: true } });
    expect(await statusOf("pay_d")).toBe("expired");
    expect(await statusOf("pay_a")).toBe("pending");
    // The new path for `default` takes the same secret.
    await pendingPayment(DEFAULT, "pay_d2");
    expect((await deliver(DEFAULT, expiredWebhook("pay_d2", ENV_KEYS.STRIPE_WEBHOOK_SECRET))).status).toBe(200);
    expect(await statusOf("pay_d2")).toBe("expired");
  });
});

describe("payments to check, per organization", () => {
  /** A booking of `org`, hosted by its account, paid at another amount than the price. */
  async function paidOff(org: string) {
    const start = new Date("2026-10-05T10:00:00Z");
    const end = new Date(start.getTime() + 30 * 60_000);
    const host = `${org}_admin`;
    await owner.db.insert(eventType).values({ id: `${org}_et`, organizationId: org, ownerUserId: host, title: "Intro", slug: "intro", durationMinutes: 30 });
    await owner.db.insert(booking).values({
      id: `${org}_bk`,
      organizationId: org,
      uid: `${org}_uid`,
      manageTokenHash: "x",
      icalUid: `${org}@test`,
      eventTypeId: `${org}_et`,
      organizerId: host,
      status: "accepted",
      title: "Intro",
      startAt: start,
      endAt: end,
      timeZone: "UTC",
    });
    await owner.db.insert(bookingHost).values({ organizationId: org, bookingId: `${org}_bk`, userId: host, blockedStart: start, blockedEnd: end });
    await owner.db.insert(payment).values({
      id: `${org}_pay`,
      organizationId: org,
      bookingId: `${org}_bk`,
      provider: "stripe",
      externalId: `cs_${org}`,
      status: "paid",
      amount: 4500,
      currency: "EUR",
      expectedAmount: 5000,
      expectedCurrency: "EUR",
      holdUntil: start,
    });
  }

  it("counts and lists an organization's own only", async () => {
    await paidOff(A);
    await paidOff(B);
    const idsFor = (org: string, host: string) => runAsTenant(org, async () => (await hostPaymentsToReview(app.db, host)).items.map((i) => i.id));
    expect(await idsFor(A, `${A}_admin`)).toEqual([`${A}_pay`]);
    expect(await idsFor(B, `${B}_admin`)).toEqual([`${B}_pay`]);
    // Even asked with the id of another organization's host.
    expect(await idsFor(B, `${A}_admin`)).toEqual([]);
    expect(await runAsTenant(A, () => countPaymentsToReview(app.db))).toBe(1);
    expect(await runAsTenant(C, () => countPaymentsToReview(app.db))).toBe(0);
  });
});

describe("payment jobs", () => {
  it("sends a refund for B with B's keys, never the environment's", async () => {
    await owner.db.insert(payment).values({
      id: "pay_b",
      organizationId: B,
      provider: "stripe",
      externalId: "cs_pay_b",
      externalPaymentId: "pi_pay_b",
      amount: 5000,
      currency: "EUR",
      status: "refunded",
      refundedAmount: 5000,
      holdUntil: new Date(),
    });
    const fake = createFakeStripe();
    const keysUsed: string[] = [];
    const fetch = (url: string, init?: RequestInit) => {
      keysUsed.push(new Headers(init?.headers).get("authorization") ?? "");
      return fake.fetch(url, init);
    };
    const env = { ...ENV_KEYS, APP_URL: "https://meet.test", ENCRYPTION_KEY: KEY } as unknown as Env;
    const handle = asJobOrganization(createPaymentRefundHandler({ db: app.db, cipher, env, fetch, enqueue: async () => {} }));
    await handle([{ id: "job1", data: { paymentId: "pay_b", [JOB_ORGANIZATION]: B } }]);
    expect(keysUsed).toEqual([`Bearer ${KEYS[B].secretKey}`]);
    expect(fake.refunds).toEqual([expect.objectContaining({ payment_intent: "pi_pay_b", amount: 5000 })]);
  });
});
