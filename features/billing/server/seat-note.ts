import type { DbOrTx } from "@/db/client";
import { loadHostedAccount } from "@/features/hosted/server/account";
import { usedSeats } from "@/lib/entitlements";
import { type Env, getEnv } from "@/lib/env";
import { formatMoney } from "@/lib/payments/money";
import { paidSeatPrice, type SeatNote, seatNote, seatPeriod } from "../plan";

/**
 * The line a screen that adds an account shows about the bill (`seatNote`), ready to say: the price
 * the organization's subscription pays a seat (`paidSeatPrice`; never the server's billing settings,
 * which may have changed since it was bought), in the reader's language, and the trial's end in their
 * time zone. Null where one more account changes nothing.
 */
export type SeatBill = {
  kind: SeatNote["kind"];
  /** "$12.34"; null for someone who may not see the organization's billing, or where the price isn't known. */
  price: string | null;
  per: "month" | "year";
  /** The trial's end, said as a date; null outside a trial or when Stripe gave none. */
  trialEnds: string | null;
};

export async function addedSeatBill(
  db: DbOrTx,
  viewer: { mayOpenBilling: boolean; locale: string; timeZone: string },
): Promise<SeatBill | null> {
  const env = getEnv();
  const account = await loadHostedAccount(db);
  if (!account) return null;
  const note = seatNote(account, { billing: env.billing.stripe !== null, used: await usedSeats(db, account.organizationId), minSeats: env.billing.minSeats });
  if (!note) return null;
  const price = paidSeatPrice(account);
  const date = new Intl.DateTimeFormat(viewer.locale, { dateStyle: "long", timeZone: viewer.timeZone });
  return {
    kind: note.kind,
    // Amounts are for whoever may open Settings > Billing, where they are shown today.
    price: viewer.mayOpenBilling && price ? formatMoney(price.perSeat, price.currency, viewer.locale) : null,
    per: price?.per ?? seatPeriod(account.interval),
    trialEnds: note.kind === "trial" && note.trialEnds !== null ? date.format(note.trialEnds) : null,
  };
}

/**
 * For the operator's command line (`cli add-member`), after an account was added by hand, which takes
 * its seat at once: what that did to the organization's bill, in English as the command line speaks.
 * Null where it did nothing (`seatNote`, asked as of just before the account was added). The amount
 * is the subscription's own (`paidSeatPrice`); where that isn't known the sentence goes without it.
 */
export async function billAfterAdding(db: DbOrTx, organizationId: string, env: Pick<Env, "billing">): Promise<string | null> {
  const account = await loadHostedAccount(db, organizationId);
  if (!account) return null;
  const before = (await usedSeats(db, organizationId)) - 1;
  const note = seatNote(account, { billing: env.billing.stripe !== null, used: before, minSeats: env.billing.minSeats });
  if (!note) return null;
  const price = paidSeatPrice(account);
  const amount = price ? `${formatMoney(price.perSeat, price.currency)} a ${price.per}` : "one seat";
  if (note.kind === "paying") {
    return `It took a seat: the bill goes up by ${amount} once the seats follow (within a quarter of an hour), and the rest of the current billing period is charged pro rata on the next invoice.`;
  }
  const end = note.trialEnds === null ? "" : ` on ${new Date(note.trialEnds).toISOString().slice(0, 10)}`;
  return `It took a seat, which adds ${amount} to the bill from the end of the trial${end}.`;
}
