import { describe, expect, it } from "vitest";
import { hostedState } from "@/features/hosted/state";
import { type BillingAccount, billableSeats, billingView, paidSeatPrice, quote, seatNote } from "./plan";

const DAY = 86_400_000;
const NOW = Date.UTC(2030, 2, 10, 12);
const PRICES = { currency: "USD", monthlyPrice: 1000, yearlyPrice: 800, minSeats: 3 };

describe("billableSeats", () => {
  it.each([
    [0, 3],
    [2, 3],
    [3, 3],
    [4, 4],
  ])("%i accounts bill %i seats of a plan that starts at 3", (used, billed) => {
    expect(billableSeats(used, 3)).toBe(billed);
  });
});

describe("quote", () => {
  it("is what Checkout charges: by the month, or twelve months at once with what that saves", () => {
    expect(quote(PRICES, 4)).toEqual({
      monthly: { perSeat: 1000, total: 4000 },
      yearly: { perSeat: 800, total: 38_400, saving: 9600 },
    });
  });

  it("names no saving when a year costs as much", () => {
    expect(quote({ ...PRICES, yearlyPrice: 1200 }, 3).yearly.saving).toBe(0);
  });
});

describe("billingView", () => {
  const account = (over: Partial<BillingAccount> = {}): BillingAccount => ({
    interval: "yearly",
    trialEndsAt: new Date(NOW + 5 * DAY),
    customerId: null,
    subscriptionStatus: null,
    seats: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    endedAt: null,
    pausedNoticeAt: null,
    ...over,
  });
  const view = (over: Partial<BillingAccount> = {}, env: { stripe?: boolean; retentionDays?: number } = {}) => {
    const a = account(over);
    const billing = env.stripe !== false;
    return billingView(a, hostedState(a, { billing, retentionDays: env.retentionDays ?? 30 }, NOW), { billing, used: 2, minSeats: 3 });
  };
  const PAID = { customerId: "cus_1", subscriptionStatus: "active", seats: 3, currentPeriodEnd: new Date(NOW + 20 * DAY) };

  it("a trial: the days left, and Add billing for the seats it would bill", () => {
    expect(view()).toEqual({ state: { kind: "trial", endsAt: NOW + 5 * DAY, daysLeft: 5 }, used: 2, billed: 3, canAdd: true, canManage: false });
  });

  it("an active plan: the next date, the seats Stripe bills, and nothing to add", () => {
    expect(view(PAID)).toEqual({ state: { kind: "active", nextAt: NOW + 20 * DAY }, used: 2, billed: 3, canAdd: false, canManage: true });
  });

  it("billing added during the trial: when the first payment is due", () => {
    expect(view({ ...PAID, subscriptionStatus: "trialing" }).state).toEqual({ kind: "starts", at: NOW + 20 * DAY });
  });

  it("a failed payment", () => {
    expect(view({ ...PAID, subscriptionStatus: "past_due" })).toMatchObject({ state: { kind: "payment_failed" }, canAdd: false, canManage: true });
  });

  it("ending with the period, whatever else it is", () => {
    for (const subscriptionStatus of ["active", "trialing"]) {
      expect(view({ ...PAID, subscriptionStatus, cancelAtPeriodEnd: true }).state).toEqual({ kind: "ending", at: NOW + 20 * DAY });
    }
  });

  it("paused: since when, the date of the deletion, and Add billing again", () => {
    const over = { trialEndsAt: new Date(NOW - 3 * DAY), customerId: "cus_1", subscriptionStatus: "canceled", endedAt: new Date(NOW - DAY), pausedNoticeAt: new Date(NOW - DAY) };
    expect(view(over)).toMatchObject({ state: { kind: "paused", deleteAt: NOW + 29 * DAY }, billed: 3, canAdd: true, canManage: true });
    expect(view(over, { retentionDays: 0 }).state).toEqual({ kind: "paused", deleteAt: null });
  });

  it.each(["unpaid", "paused"])("a subscription that is %s is settled in the portal, never bought twice", (subscriptionStatus) => {
    const over = { trialEndsAt: new Date(NOW - 3 * DAY), customerId: "cus_1", subscriptionStatus, endedAt: new Date(NOW - DAY) };
    expect(view(over)).toMatchObject({ canAdd: false, canManage: true });
  });

  it("billing off: no buttons, and the plan never ends", () => {
    expect(view({ trialEndsAt: new Date(NOW - DAY) }, { stripe: false })).toMatchObject({ state: { kind: "free" }, canAdd: false, canManage: false });
    expect(view({}, { stripe: false })).toMatchObject({ state: { kind: "trial" }, canAdd: false });
  });
});

describe("seatNote: whether one more account raises the bill", () => {
  const paying = { subscriptionStatus: "active", cancelAtPeriodEnd: false, currentPeriodEnd: new Date(NOW + 20 * DAY) };
  const on = { billing: true, minSeats: 3 };

  it("says so once the accounts in use fill the seats the plan starts at", () => {
    expect(seatNote(paying, { ...on, used: 2 })).toBeNull();
    expect(seatNote(paying, { ...on, used: 3 })).toEqual({ kind: "paying" });
    expect(seatNote(paying, { ...on, used: 9 })).toEqual({ kind: "paying" });
    expect(seatNote({ ...paying, subscriptionStatus: "past_due" }, { ...on, used: 3 })).toEqual({ kind: "paying" });
  });

  it("names the trial's end when billing was added during the trial", () => {
    expect(seatNote({ ...paying, subscriptionStatus: "trialing" }, { ...on, used: 3 })).toEqual({ kind: "trial", trialEnds: NOW + 20 * DAY });
  });

  it("says nothing where the bill doesn't move", () => {
    const used = 5;
    expect(seatNote(null, { ...on, used }), "an organization that did not sign itself up").toBeNull();
    expect(seatNote(paying, { ...on, billing: false, used }), "billing off on this server").toBeNull();
    expect(seatNote({ ...paying, subscriptionStatus: null }, { ...on, used }), "a trial without billing").toBeNull();
    for (const status of ["canceled", "unpaid", "paused", "incomplete"]) {
      expect(seatNote({ ...paying, subscriptionStatus: status }, { ...on, used }), status).toBeNull();
    }
    expect(seatNote({ ...paying, cancelAtPeriodEnd: true }, { ...on, used }), "set to end").toBeNull();
  });
});

describe("paidSeatPrice: what a seat costs the subscription, as Stripe last said", () => {
  const monthly = { interval: "monthly", seatAmount: 1234, seatCurrency: "USD", seatInterval: "monthly" };

  it("is the price the subscription pays a seat, per its period", () => {
    expect(paidSeatPrice(monthly)).toEqual({ perSeat: 1234, per: "month", currency: "USD" });
    expect(paidSeatPrice({ ...monthly, interval: "yearly", seatAmount: 9600, seatInterval: "yearly" })).toEqual({ perSeat: 9600, per: "year", currency: "USD" });
  });

  it("is not known without an amount, without a currency it can say, or for another period than the plan's", () => {
    expect(paidSeatPrice({ ...monthly, seatAmount: null }), "no amount").toBeNull();
    expect(paidSeatPrice({ ...monthly, seatCurrency: null }), "no currency").toBeNull();
    expect(paidSeatPrice({ ...monthly, seatCurrency: "XTS" }), "a currency it doesn't know").toBeNull();
    expect(paidSeatPrice({ ...monthly, seatInterval: null }), "no period").toBeNull();
    expect(paidSeatPrice({ ...monthly, interval: "yearly" }), "a monthly price for a yearly plan").toBeNull();
  });
});
