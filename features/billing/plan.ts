import type { HostedAccountRow } from "@/db/schema/hosted";
import { type HostedState, isPaying } from "@/features/hosted/state";
import type { Billing } from "@/lib/env-hosted";
import { isCurrency } from "@/lib/payments/money";

/**
 * The plan people buy (ADR-0024): what it costs, how many seats it bills and what Settings > Billing
 * says about it. Pure, so the page, Checkout and the seats job agree.
 */

export const BILLING_HREF = "/settings/billing";

/**
 * The only plan sold here, as Stripe's Checkout and invoices name it. The Dedicated plan is arranged
 * in person and never bought through this code.
 */
export const PLAN_PRODUCT_NAME = "MeetPad Organization";

/** Each account in use takes a seat, and the plan starts at `minimum` seats. */
export const billableSeats = (used: number, minimum: number): number => Math.max(used, minimum);

type Prices = Pick<Billing, "monthlyPrice" | "yearlyPrice">;
export type Quote = { monthly: { perSeat: number; total: number }; yearly: { perSeat: number; total: number; saving: number } };

/** Both ways to pay for `seats`, in minor units: `perSeat` is per month, `total` what is charged each time. */
export function quote(prices: Prices, seats: number): Quote {
  const yearly = prices.yearlyPrice * 12 * seats;
  return {
    monthly: { perSeat: prices.monthlyPrice, total: prices.monthlyPrice * seats },
    yearly: { perSeat: prices.yearlyPrice, total: yearly, saving: Math.max(0, prices.monthlyPrice * 12 * seats - yearly) },
  };
}

/**
 * Whether Stripe can still collect for a subscription: the paying ones, one it gave up collecting
 * for (`unpaid`) and one on hold (`paused`), which can both start paying again. A second
 * subscription beside any of them could charge twice.
 */
export const isCollectable = (status: string | null): boolean => isPaying(status) || status === "unpaid" || status === "paused";

export type BillingAccount = Pick<
  HostedAccountRow,
  "interval" | "trialEndsAt" | "customerId" | "subscriptionStatus" | "seats" | "currentPeriodEnd" | "cancelAtPeriodEnd" | "endedAt" | "pausedNoticeAt"
>;

export type BillingView = {
  state:
    | { kind: "trial"; endsAt: number; daysLeft: number }
    /** Billing was added during the trial: the first payment is due at `at`. */
    | { kind: "starts"; at: number | null }
    | { kind: "active"; nextAt: number | null }
    | { kind: "payment_failed" }
    | { kind: "ending"; at: number | null }
    | { kind: "paused"; deleteAt: number | null }
    /** Billing is off and the trial is over: it goes on at no charge. */
    | { kind: "free" };
  /** Accounts in use, and the seats billed for them (or that would be). */
  used: number;
  billed: number;
  canAdd: boolean;
  canManage: boolean;
};

export function billingView(account: BillingAccount, state: HostedState, input: { billing: boolean; used: number; minSeats: number }): BillingView {
  const paying = isPaying(account.subscriptionStatus);
  return {
    state: stateOf(account, state, paying),
    used: input.used,
    billed: paying && account.seats !== null ? account.seats : billableSeats(input.used, input.minSeats),
    canAdd: input.billing && !isCollectable(account.subscriptionStatus),
    canManage: input.billing && account.customerId !== null,
  };
}

function stateOf(account: BillingAccount, state: HostedState, paying: boolean): BillingView["state"] {
  if (state.kind === "trial") return state;
  if (state.kind === "paused") return { kind: "paused", deleteAt: state.deleteAt };
  if (!paying) return { kind: "free" };
  const periodEnd = account.currentPeriodEnd?.getTime() ?? null;
  if (account.subscriptionStatus === "past_due") return { kind: "payment_failed" };
  if (account.cancelAtPeriodEnd) return { kind: "ending", at: periodEnd };
  return account.subscriptionStatus === "trialing" ? { kind: "starts", at: periodEnd } : { kind: "active", nextAt: periodEnd };
}

/**
 * What one more account does to the organization's bill, for the screens that add one (an
 * invitation, enabling an account). Null where it changes nothing: billing is off, the organization
 * doesn't pay and its trial doesn't lead to paying (no subscription, or one set to end), or the
 * accounts in use are still within the seats the plan starts at.
 *
 * When it does, the seats job sets the subscription's seats to the accounts in use within a quarter
 * of an hour of the account being made (`reconcileBilling`). Stripe prorates that change (its
 * default; nothing here asks otherwise): the rest of the current period is charged pro rata on the
 * next invoice, then each seat costs `perSeat` (minor units) a `per` period. During a subscription's
 * trial nothing is charged until it ends at `trialEnds`.
 */
export type SeatNote = { kind: "paying" } | { kind: "trial"; trialEnds: number | null };
export type SeatPrice = { perSeat: number; per: "month" | "year"; currency: string };

export function seatNote(
  account: Pick<BillingAccount, "subscriptionStatus" | "cancelAtPeriodEnd" | "currentPeriodEnd"> | null,
  input: { billing: boolean; used: number; minSeats: number },
): SeatNote | null {
  if (!account || !input.billing || !isPaying(account.subscriptionStatus) || account.cancelAtPeriodEnd) return null;
  if (billableSeats(input.used + 1, input.minSeats) <= billableSeats(input.used, input.minSeats)) return null;
  return account.subscriptionStatus === "trialing" ? { kind: "trial", trialEnds: account.currentPeriodEnd?.getTime() ?? null } : { kind: "paying" };
}

/** The period a seat's price is for: a month, or a year on a yearly plan. */
export const seatPeriod = (interval: string): SeatPrice["per"] => (interval === "yearly" ? "year" : "month");

/**
 * A seat's price as the organization's subscription pays it, stored from Stripe on every sync: never
 * the server's billing settings, which may have changed since it was bought. Null where it isn't
 * known: Stripe's price doesn't say what is paid, or it is for another period than the plan's.
 */
export function paidSeatPrice(account: Pick<HostedAccountRow, "interval" | "seatAmount" | "seatCurrency" | "seatInterval">): SeatPrice | null {
  const { seatAmount, seatCurrency, seatInterval, interval } = account;
  if (seatAmount === null || seatCurrency === null || !isCurrency(seatCurrency) || seatInterval !== interval) return null;
  return { perSeat: seatAmount, per: seatPeriod(interval), currency: seatCurrency };
}
