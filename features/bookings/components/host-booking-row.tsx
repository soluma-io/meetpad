import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import type { ReactNode } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { CALENDARS_PATH } from "@/features/calendars/components/display";
import { locationMessage, meetingJoinUrl } from "@/features/dashboard/overview";
import { paymentLine, paymentReview } from "@/features/payments/host-view";
import { type FormatPrefs, formatDateLong, formatTime } from "@/lib/format";
import { reasonIn } from "../event-name";
import type { HostBooking } from "../server/service";
import { NameParts } from "@/components/name-parts";

type LocationKey =
  | "location.videoCall"
  | "location.phoneCall"
  | "location.phoneCallValue"
  | "location.inPerson"
  | "location.inPersonValue"
  | "location.meetingLink"
  | "location.noLocation";

/** The booking's location as text: a brand name as it is, everything else from this area's messages. */
export function useLocationText(): (kind: HostBooking["locationKind"], value: string | null) => string {
  const t = useTranslations("bookings");
  return (kind, value) => {
    const { message } = locationMessage(kind, value);
    return "label" in message ? message.label : t(message.key as LocationKey, message.values);
  };
}

/** The details grid's row: a muted label beside its value, 96 px / 1fr. */
function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-3">
      {/* The hidden colon keeps "Company: ACME" readable as one phrase for screen readers. */}
      <dt className="text-muted-foreground">
        {label}
        <span className="sr-only">{": "}</span>
      </dt>
      <dd className="m-0 min-w-0 break-words">{children}</dd>
    </div>
  );
}

const STATUSES = ["pending", "accepted", "awaiting_payment", "cancelled", "rejected"] as const;
const SOURCES = ["web", "embed", "api", "reschedule"] as const;
const isOneOf = <T extends string>(list: readonly T[], value: string): value is T => (list as readonly string[]).includes(value);

/**
 * The booking sheet's body: when, who, where, the answers and the notes. `reviewAction`: the
 * "Mark as checked" shown under a payment charged at another amount than the price. `isHost`: the
 * viewer hosts the booking, so a failed calendar sync is about their calendars.
 */
export function HostBookingDetails({ b, prefs, isHost, hosts, reviewAction }: { b: HostBooking; prefs: FormatPrefs; isHost: boolean; hosts?: string[]; reviewAction?: ReactNode }) {
  const t = useTranslations("bookings.details");
  const words = useTranslations("bookings");
  const locationText = useLocationText();
  const locale = useLocale();
  const startAt = b.startAt.getTime();
  const endAt = b.endAt.getTime();
  const primary = b.attendees.find((a) => !a.isGuest) ?? b.attendees[0];
  const others = b.attendees.filter((a) => !a.isGuest && a !== primary);
  const guests = b.attendees.filter((a) => a.isGuest);
  const minutes = Math.round((endAt - startAt) / 60_000);
  const locationUrl = meetingJoinUrl(b.locationValue);
  const answers = Object.entries(b.responses);
  const withReason = (label: string, reason: string | null) => (reason ? `${label}: ${reason}` : label);
  const ended =
    b.status === "rejected"
      ? withReason(t("ended.rejected"), b.rejectionReason)
      : b.status === "cancelled"
        ? withReason(b.rescheduled ? t("ended.rescheduled") : t("ended.cancelledBy", { by: b.cancelledBy ?? "system" }), reasonIn(b, words))
        : null;
  const review = b.payment ? paymentReview(b.payment, locale) : null;
  const utm = Object.entries(b.utm ?? {}).map(([k, v]) => `${k}=${v}`);
  const sourceName = isOneOf(SOURCES, b.source) ? t(`sources.${b.source}`) : b.source;
  const source = b.source === "web" && utm.length === 0 ? null : [sourceName, ...utm].join(" · ");
  const answerText = (value: string | string[] | boolean | number) =>
    Array.isArray(value) ? value.join(", ") : typeof value === "boolean" ? (value ? t("yes") : t("no")) : String(value);

  return (
    <div className="flex flex-col gap-4 text-sm">
      <dl className="flex flex-col gap-2.5">
        <Detail label={t("when")}>
          <span className="tabular-nums">
            {t("whenValue", { date: formatDateLong(startAt, prefs), start: formatTime(startAt, prefs), end: formatTime(endAt, prefs), minutes })}
          </span>
        </Detail>
        <Detail label={t("eventType")}>{b.eventTitle}</Detail>
        {hosts && hosts.length > 0 && <Detail label={t("hosts", { count: hosts.length })}>{hosts.join(", ")}</Detail>}
        {/* A name and its address as parts: the address wraps whole onto its own line or is cut with its title. */}
        {primary && (
          <Detail label={t("attendee")}>
            <NameParts parts={[primary.name, primary.email]} />
          </Detail>
        )}
        {others.length > 0 && (
          <Detail label={t("attendees")}>
            {others.map((a) => (
              <NameParts key={a.id} parts={[a.name, a.email]} />
            ))}
          </Detail>
        )}
        {guests.length > 0 && (
          <Detail label={t("guests")}>
            <NameParts parts={guests.map((g) => g.email)} />
          </Detail>
        )}
        <Detail label={t("where")}>
          {locationUrl ? (
            <a href={locationUrl} target="_blank" rel="noreferrer" className="break-all text-foreground underline underline-offset-4">
              {b.locationValue}
            </a>
          ) : (
            (b.locationValue ?? locationText(b.locationKind, b.locationValue))
          )}
        </Detail>
        {source && <Detail label={t("source")}>{source}</Detail>}
        <Detail label={t("status")}>{isOneOf(STATUSES, b.status) ? t(`statuses.${b.status}`) : b.status}</Detail>
        {b.payment && <Detail label={t("payment")}>{t("paymentValue", paymentLine(b.payment, locale))}</Detail>}
      </dl>
      {review && (
        <Alert data-testid="payment-review">
          <AlertDescription className="flex flex-col gap-2">
            <span>{review.known ? t("paymentReview", { charged: review.charged, price: review.price }) : t("paymentReviewUnknown", { price: review.price })}</span>
            {reviewAction}
          </AlertDescription>
        </Alert>
      )}
      {ended && <p className="text-destructive">{ended}</p>}
      {answers.length > 0 && (
        <section aria-label={t("answers")} className="flex flex-col">
          <h3 className="flex h-8 items-center text-xs font-medium text-muted-foreground">{t("answers")}</h3>
          <dl className="flex flex-col gap-2.5">
            {answers.map(([key, value]) => (
              <Detail key={key} label={b.questionLabels[key] ?? key}>
                {answerText(value)}
              </Detail>
            ))}
          </dl>
        </section>
      )}
      {b.notes && (
        <section className="flex flex-col">
          <h3 className="flex h-8 items-center text-xs font-medium text-muted-foreground">{t("notes")}</h3>
          <p className="rounded-lg bg-muted px-3 py-2.5 leading-relaxed">{`“${b.notes}”`}</p>
        </section>
      )}
      {b.syncFailed && !isHost && <p className="text-destructive">{t("syncFailedOther")}</p>}
      {b.syncFailed && isHost && (
        <p className="text-destructive">
          {t.rich("syncFailed", {
            link: (chunks) => (
              <Link href={CALENDARS_PATH} className="underline underline-offset-4">
                {chunks}
              </Link>
            ),
          })}
        </p>
      )}
    </div>
  );
}
