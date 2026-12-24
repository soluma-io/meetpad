import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedAccount, organization, user } from "@/db/schema";
import { runAsTenant } from "@/db/tenant";
import { clearHostedCache } from "@/features/hosted/server/account";
import { resetDatabase, testDatabase } from "./helpers";
import { removeOtherOrganizations } from "./tenant-helpers";

/**
 * The line under every screen that adds an account (`addedSeatBill`) and the operator's command line
 * (`billAfterAdding`): said only where one more account raises the bill, with the price the
 * organization's subscription pays as Stripe last said (never the server's billing settings, which may
 * have changed since), and without amounts for someone who may not open Settings > Billing or where
 * that price isn't known.
 */

const ORG = "acme";
// The settings' prices now, which differ from the price the subscription was bought at.
const BILLING = { currency: "USD", monthlyPrice: 2000, yearlyPrice: 1500, minSeats: 3, stripe: { secretKey: "sk_test_seat", webhookSecret: "whsec_seat" } };
const ENV = {
  selfServe: { url: "https://meetpad.test/start", host: "meetpad.test", offer: null, baseDomain: "meetpad.test", trialDays: 7, retentionDays: 30 },
  billing: BILLING,
};
const state = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ getEnv: () => state.env }));

const { addedSeatBill, billAfterAdding } = await import("@/features/billing/server/seat-note");

let owner: ReturnType<typeof testDatabase>;
const viewer = { mayOpenBilling: true, locale: "en", timeZone: "UTC" };
const bill = (v: Partial<typeof viewer> = {}) => runAsTenant(ORG, () => addedSeatBill(owner.db, { ...viewer, ...v }));

async function people(n: number, disabled = 0) {
  for (let i = 0; i < n + disabled; i++) {
    await owner.db.insert(user).values({ id: `p${i}`, organizationId: ORG, name: `P${i}`, email: `p${i}@acme.example`, emailVerified: true, disabledAt: i >= n ? new Date() : null });
  }
}
const account = (values: Partial<typeof hostedAccount.$inferInsert>) => owner.db.update(hostedAccount).set(values).where(eq(hostedAccount.organizationId, ORG));

beforeAll(() => {
  vi.stubEnv("MULTI_TENANT", "true");
  owner = testDatabase();
});
afterAll(async () => {
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  await owner.close();
  vi.unstubAllEnvs();
});
beforeEach(async () => {
  state.env = ENV;
  clearHostedCache();
  await resetDatabase(owner.db);
  await removeOtherOrganizations(owner.db);
  await owner.db.insert(organization).values({ id: ORG, name: "ACME", slug: ORG });
  await owner.db.insert(hostedAccount).values({
    id: "ha_acme",
    organizationId: ORG,
    plan: "organization",
    trialEndsAt: new Date("2027-01-10T00:00:00Z"),
    subscriptionStatus: "active",
    currentPeriodEnd: new Date("2027-01-10T00:00:00Z"),
    seatAmount: 1234,
    seatCurrency: "USD",
    seatInterval: "monthly",
  });
});

describe("the line on a screen that adds an account", () => {
  it("is said once the seats in use reach the plan's minimum, with the monthly price the subscription pays", async () => {
    await people(3);
    expect(await bill()).toEqual({ kind: "paying", price: "$12.34", per: "month", trialEnds: null });
  });

  it("gives the yearly price for a yearly subscription", async () => {
    await people(4);
    await account({ interval: "yearly", seatAmount: 13332, seatInterval: "yearly" });
    expect(await bill()).toMatchObject({ kind: "paying", price: "$133.32", per: "year" });
  });

  it("never gives the settings' price, which is not what the subscription pays", async () => {
    await people(3);
    state.env = { ...ENV, billing: { ...BILLING, monthlyPrice: 999, currency: "EUR" } };
    expect(await bill()).toMatchObject({ price: "$12.34", per: "month" });
  });

  it("leaves out the amount where the subscription's price isn't known", async () => {
    await people(3);
    await account({ seatAmount: null });
    expect(await bill(), "no amount (a discount, a tiered price)").toEqual({ kind: "paying", price: null, per: "month", trialEnds: null });
    await account({ seatAmount: 1234, seatCurrency: null });
    expect(await bill(), "no currency").toMatchObject({ price: null });
    await account({ seatCurrency: "USD", seatInterval: null });
    expect(await bill(), "no period").toMatchObject({ price: null });
    await account({ seatInterval: "monthly", interval: "yearly" });
    expect(await bill(), "a monthly price on a yearly plan").toMatchObject({ price: null, per: "year" });
    await account({ seatAmount: null, interval: "monthly", subscriptionStatus: "trialing" });
    expect(await bill(), "during a trial").toEqual({ kind: "trial", price: null, per: "month", trialEnds: "January 10, 2027" });
  });

  it("is not said while one more account stays within the minimum, and disabled accounts take no seat", async () => {
    await people(2, 3);
    expect(await bill()).toBeNull();
  });

  it("names the trial's end during a trial", async () => {
    await people(3);
    await account({ subscriptionStatus: "trialing" });
    expect(await bill()).toEqual({ kind: "trial", price: "$12.34", per: "month", trialEnds: "January 10, 2027" });
    expect(await bill({ locale: "de", timeZone: "Europe/Berlin" })).toMatchObject({ price: "12,34\u00a0$", trialEnds: "10. Januar 2027" });
  });

  it("leaves out the amounts for someone who may not open billing", async () => {
    await people(3);
    expect(await bill({ mayOpenBilling: false })).toEqual({ kind: "paying", price: null, per: "month", trialEnds: null });
  });

  it("is not said without a subscription, after it is cancelled or set to end, or with billing off", async () => {
    await people(3);
    await account({ subscriptionStatus: null });
    expect(await bill()).toBeNull();
    await account({ subscriptionStatus: "canceled" });
    expect(await bill()).toBeNull();
    await account({ subscriptionStatus: "active", cancelAtPeriodEnd: true });
    expect(await bill()).toBeNull();
    await account({ cancelAtPeriodEnd: false });
    state.env = { ...ENV, billing: { ...BILLING, stripe: null } };
    expect(await bill()).toBeNull();
  });

  it("is not said for an organization that did not sign itself up", async () => {
    await people(3);
    await owner.db.delete(hostedAccount).where(eq(hostedAccount.organizationId, ORG));
    expect(await bill()).toBeNull();
  });

  it("is another organization's only for that organization", async () => {
    await people(3);
    await owner.db.insert(organization).values({ id: "beta", name: "BETA", slug: "beta" });
    expect(await runAsTenant("beta", () => addedSeatBill(owner.db, viewer))).toBeNull();
  });
});

describe("the command line, after adding an account by hand", () => {
  it("says the bill went up when the new account went past the seats billed", async () => {
    await people(4); // The fourth was just added.
    expect(await billAfterAdding(owner.db, ORG, ENV)).toBe(
      "It took a seat: the bill goes up by $12.34 a month once the seats follow (within a quarter of an hour), and the rest of the current billing period is charged pro rata on the next invoice.",
    );
    await account({ subscriptionStatus: "trialing" });
    expect(await billAfterAdding(owner.db, ORG, ENV)).toBe("It took a seat, which adds $12.34 a month to the bill from the end of the trial on 2027-01-10.");
  });

  it("says it without an amount where the subscription's price isn't known", async () => {
    await people(4);
    await account({ seatAmount: null });
    expect(await billAfterAdding(owner.db, ORG, ENV)).toBe(
      "It took a seat: the bill goes up by one seat once the seats follow (within a quarter of an hour), and the rest of the current billing period is charged pro rata on the next invoice.",
    );
    await account({ subscriptionStatus: "trialing" });
    expect(await billAfterAdding(owner.db, ORG, ENV)).toBe("It took a seat, which adds one seat to the bill from the end of the trial on 2027-01-10.");
    await account({ currentPeriodEnd: null });
    expect(await billAfterAdding(owner.db, ORG, ENV)).toBe("It took a seat, which adds one seat to the bill from the end of the trial.");
  });

  it("says nothing when the new account stayed within the minimum", async () => {
    await people(3);
    expect(await billAfterAdding(owner.db, ORG, ENV)).toBeNull();
  });
});
