import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { paymentReview } from "@/features/payments/host-view";
import type { HostPaymentsToReview } from "@/features/payments/server/review";
import { NeedsRow, ROW_ACTION_CLASS } from "./needs-row";

const moreThanListed = (mine: HostPaymentsToReview) => Math.max(0, mine.total - mine.items.length);

/** How many rows `PaymentsToCheck` draws. */
export const paymentRowCount = (mine: HostPaymentsToReview, others: number): number => mine.items.length + (moreThanListed(mine) > 0 ? 1 : 0) + (others > 0 ? 1 : 0);

/**
 * "Needs you" rows for payments charged at another amount than the price: one per payment of a booking
 * the person hosts, which opens that booking (it is marked as checked there), a last one for those not
 * listed, and for an administrator one with how many `others` there are, listed in Settings > Payments.
 */
export function PaymentsToCheck({ mine, others }: { mine: HostPaymentsToReview; others: number }) {
  const t = useTranslations("shell.home.needs");
  const tp = useTranslations("payments.review");
  const locale = useLocale();
  const more = moreThanListed(mine);
  return (
    <>
      {mine.items.map((p) => {
        const money = paymentReview({ ...p, reviewedAt: null }, locale);
        return (
          <NeedsRow
            key={p.id}
            id="payment"
            title={p.bookerName ? t("payment", { name: p.bookerName }) : t("paymentNoName")}
            subline={money && (money.known ? tp("charged", { charged: money.charged, price: money.price }) : tp("chargedUnknown", { price: money.price }))}
            action={
              <Button asChild variant="outline" className={ROW_ACTION_CLASS}>
                <Link href={`/bookings?booking=${encodeURIComponent(p.bookingUid)}`} aria-label={p.bookerName ? t("openBookingWith", { name: p.bookerName }) : undefined}>
                  {tp("openBooking")}
                </Link>
              </Button>
            }
          />
        );
      })}
      {more > 0 && (
        <NeedsRow
          id="payments-more"
          title={t("paymentsMore", { count: more })}
          action={
            <Button asChild variant="outline" className={ROW_ACTION_CLASS}>
              <Link href="/bookings">{t("allBookings")}</Link>
            </Button>
          }
        />
      )}
      {others > 0 && (
        <NeedsRow
          id="payments-all"
          title={t("payments", { count: others })}
          subline={t("paymentsHint")}
          action={
            <Button asChild variant="outline" className={ROW_ACTION_CLASS}>
              <Link href="/settings/payments">{t("openPayments")}</Link>
            </Button>
          }
        />
      )}
    </>
  );
}
