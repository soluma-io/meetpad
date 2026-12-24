import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { paymentChip } from "@/features/payments/host-view";
import { TeamBadge } from "@/features/teams/components/team-badge";
import { cn } from "@/lib/cn";
import { type FormatPrefs, formatTime } from "@/lib/format";
import type { HostBooking } from "../server/service";
import { BulkCheckbox } from "./bulk-select";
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
      {b.status === "pending" && (
        <Badge variant={decidable ? "warning" : "chip"}>
          {decidable ? t("needsConfirmation") : t("neverConfirmed")}
        </Badge>
      )}
      {b.rescheduleRequestedAt && (b.status === "accepted" || b.status === "pending") && (
        <Badge variant="chip">{t("newTimeRequested")}</Badge>
      )}
      {b.recurringSeriesId && <Badge variant="chip">{t("recurring")}</Badge>}
      {guests > 0 && <Badge variant="chip">{t("guests", { count: guests })}</Badge>}
      {b.syncFailed && <Badge variant="attention">{t("syncFailed")}</Badge>}
      {b.teamName && <TeamBadge name={b.teamName} />}
    </>
  );
}

/**
 * The list's columns: the time as wide as the widest in the list (a 12-hour time with two-digit hours is), who, where and
 * the chips. The list sets them once; each day, list and row takes them over (subgrid), so the columns line up.
 */
export const BOOKING_COLUMNS =
  "grid-cols-[auto_minmax(0,1fr)] medium:grid-cols-[max-content_minmax(0,1fr)_180px_200px]";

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
  pick,
}: {
  b: HostBooking;
  href: string;
  selected: boolean;
  prefs: FormatPrefs;
  now: number;
  hosts?: string[];
  /** Selecting several (BKG-015): the row toggles its box instead of opening the sheet; `false`, it has no action for the viewer. */
  pick?: boolean;
}) {
  const t = useTranslations("bookings.row");
  const locationText = useLocationText();
  const primary = b.attendees.find((a) => !a.isGuest) ?? b.attendees[0];
  const name = primary?.name ?? t("invitee");
  const time = t("timeRange", {
    start: formatTime(b.startAt.getTime(), prefs),
    end: formatTime(b.endAt.getTime(), prefs),
  });
  const rowClass =
    "col-span-full grid min-h-12 grid-cols-subgrid items-center gap-y-0.5 border-b border-border p-2 text-left";
  const cells = (
    <>
      <span className="flex items-center gap-3 whitespace-nowrap tabular-nums">
        {pick === true && (
          <BulkCheckbox id={b.id} label={t("pick", { time, booking: t("withInvitee", { title: b.eventTitle, name }) })} />
        )}
        {pick === false && <span aria-hidden className="size-4 shrink-0" />}
        {time}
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
      <span className="hidden truncate text-muted-foreground medium:block">
        {locationText(b.locationKind, b.locationValue)}
      </span>
      <span className="flex flex-wrap justify-end justify-self-end gap-1 medium:justify-start medium:justify-self-start">
        <Chips b={b} now={now} />
      </span>
    </>
  );
  if (pick !== undefined) {
    // While selecting, the whole row toggles its box; a row with no action for the viewer stays as text.
    return (
      <li className="col-span-full grid grid-cols-subgrid">
        {pick ? (
          <label className={cn(rowClass, "cursor-pointer hover:bg-accent/60")}>{cells}</label>
        ) : (
          <div className={cn(rowClass, "text-muted-foreground")}>{cells}</div>
        )}
      </li>
    );
  }
  return (
    <li className="col-span-full grid grid-cols-subgrid">
      <Link
        href={href}
        scroll={false}
        aria-current={selected ? "true" : undefined}
        className={cn(rowClass, "hover:bg-accent/60", selected && "bg-accent")}
      >
        {cells}
      </Link>
    </li>
  );
}
