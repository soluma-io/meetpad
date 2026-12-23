import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { paymentChip } from "@/features/payments/host-view";
import { TeamBadge } from "@/features/teams/components/team-badge";
import { cn } from "@/lib/cn";
import { type FormatPrefs, formatTime } from "@/lib/format";
import type { HostBooking } from "../server/service";
import { useLocationText } from "./host-booking-row";

function Chips({ b, now }: { b: HostBooking; now: number }) {
  const t = useTranslations("bookings.row");
  const guests = b.attendees.filter((a) => a.isGuest).length;
  const decidable = b.status === "pending" && b.endAt.getTime() > now;
  const paid = paymentChip(b.payment, useLocale());
  return (
    <>
      {paid && (
        <Badge variant={paid.state === "paid" ? "success" : paid.state === "awaitingPayment" ? "warning" : "chip"}>
          {paid.state === "paid" ? t("payment.paid", { amount: paid.amount }) : t(`payment.${paid.state}`)}
        </Badge>
      )}
      {paid?.review && <Badge variant="attention">{t("payment.checkPayment")}</Badge>}
      {b.status === "pending" && <Badge variant={decidable ? "warning" : "chip"}>{decidable ? t("needsConfirmation") : t("neverConfirmed")}</Badge>}
      {b.rescheduleRequestedAt && (b.status === "accepted" || b.status === "pending") && <Badge variant="chip">{t("newTimeRequested")}</Badge>}
      {b.recurringSeriesId && <Badge variant="chip">{t("recurring")}</Badge>}
      {guests > 0 && <Badge variant="chip">{t("guests", { count: guests })}</Badge>}
      {b.syncFailed && <Badge variant="attention">{t("syncFailed")}</Badge>}
      {b.teamName && <TeamBadge name={b.teamName} />}
    </>
  );
}

/**
 * One booking in the list: time, who, where and its chips. The row is a link that opens the booking's sheet.
 * `hosts`, in a team's view of every host: who hosts it, a quiet line under the invitee.
 */
export function BookingListRow({
  b,
  href,
  selected,
  prefs,
  now,
  hosts,
}: {
  b: HostBooking;
  href: string;
  selected: boolean;
  prefs: FormatPrefs;
  now: number;
  hosts?: string[];
}) {
  const t = useTranslations("bookings.row");
  const locationText = useLocationText();
  const primary = b.attendees.find((a) => !a.isGuest) ?? b.attendees[0];
  const name = primary?.name ?? t("invitee");
  return (
    <li>
      <Link
        href={href}
        scroll={false}
        aria-current={selected ? "true" : undefined}
        className={cn(
          "grid min-h-12 w-full items-center gap-x-3 gap-y-0.5 border-b border-border p-2 text-left hover:bg-accent/60",
          "grid-cols-[auto_minmax(0,1fr)] medium:grid-cols-[120px_minmax(0,1fr)_180px_200px]",
          selected && "bg-accent",
        )}
      >
        <span className="whitespace-nowrap tabular-nums">
          {t("timeRange", { start: formatTime(b.startAt.getTime(), prefs), end: formatTime(b.endAt.getTime(), prefs) })}
        </span>
        <span className="order-3 col-span-2 flex min-w-0 flex-col gap-0.5 medium:order-none medium:col-span-1">
          <span className="truncate font-medium">{t("withInvitee", { title: b.eventTitle, name })}</span>
          <span title={primary?.email} className="truncate text-xs text-muted-foreground">
            {primary?.email}
          </span>
          {hosts && hosts.length > 0 && (
            <span className="truncate text-xs text-muted-foreground">{t("hostedBy", { names: hosts.join(", ") })}</span>
          )}
        </span>
        <span className="hidden truncate text-muted-foreground medium:block">{locationText(b.locationKind, b.locationValue)}</span>
        <span className="flex flex-wrap justify-end justify-self-end gap-1 medium:justify-start medium:justify-self-start">
          <Chips b={b} now={now} />
        </span>
      </Link>
    </li>
  );
}
