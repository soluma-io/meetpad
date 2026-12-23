"use client";

import { useTranslations } from "next-intl";
import type { SeatBill } from "../server/seat-note";

/**
 * Under a screen that adds an account (an invitation, enabling an account): that it takes a seat and
 * what that does to the bill, only where one more account raises it (`addedSeatBill`). Nothing
 * otherwise, so no screen says it where it isn't true.
 */
export function SeatBillNote({ bill, way }: { bill: SeatBill | null; way: "invite" | "enable" }) {
  const t = useTranslations("billing.seatNote");
  if (!bill) return null;
  const text = !bill.price
    ? t(`${way}NoAmount`)
    : bill.kind === "paying"
      ? t(`${way}Paying`, { price: bill.price, per: bill.per })
      : bill.trialEnds
        ? t(`${way}Trial`, { price: bill.price, per: bill.per, date: bill.trialEnds })
        : t(`${way}TrialUndated`, { price: bill.price, per: bill.per });
  return (
    <p data-testid="seat-bill-note" className="text-xs text-muted-foreground">
      {text}
    </p>
  );
}
