import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedAccount, organization, user } from "@/db/schema";
import { runAsTenant } from "@/db/tenant";
import { clearHostedCache } from "@/features/hosted/server/account";
import { resetDatabase, testDatabase } from "./helpers";
import { removeOtherOrganizations } from "./tenant-helpers";

/**
 * The line under every screen that adds an account (`addedSeatBill`) and the operator's command line
 * (`billAfterAdding`): said only where one more account raises the bill, with the price from the
 * server's billing settings, and without amounts for someone who may not open Settings > Billing.
 */

const ORG = "acme";
const BILLING = { currency: "USD", monthlyPrice: 1234, yearlyPrice: 1111, minSeats: 3, stripe: { secretKey: "sk_test_seat", webhookSecret: "whsec_seat" } };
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
  });
});

describe("the line on a screen that adds an account", () => {
  it("is said once the seats in use reach the plan's minimum, with the monthly price from the settings", async () => {
    await people(3);
    expect(await bill()).toEqual({ kind: "paying", price: "$12.34", per: "month", trialEnds: null });
  });

  it("gives the yearly price for a yearly subscription", async () => {
    await people(4);
    await account({ interval: "yearly" });
    expect(await bill()).toMatchObject({ kind: "paying", price: "$133.32", per: "year" });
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

  it("says nothing when the new account stayed within the minimum", async () => {
    await people(3);
    expect(await billAfterAdding(owner.db, ORG, ENV)).toBeNull();
  });
});
