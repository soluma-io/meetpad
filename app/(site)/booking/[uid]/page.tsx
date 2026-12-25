import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getDb } from "@/db/client";
import { CancelBookingForm, HoldNote, LocalTime, PaymentConfirming } from "@/features/bookings/components/manage-booking";
import { mapLink } from "@/features/bookings/location";
import { type PaymentFact, payNowUrl, paymentFact, refundIfCancelledNow, releasedUnpaid } from "@/features/bookings/payment-view";
import { cancelReasonRequired } from "@/features/bookings/cancel-reason";
import { reasonIn, titleIn } from "@/features/bookings/event-name";
import { bookingPagePath } from "@/features/bookings/server/booking-path";
import { attendeeMayCancel, remainingOccurrences } from "@/features/bookings/server/decisions";
import { findBookingForManage } from "@/features/bookings/server/service";
import { bookingPaused } from "@/features/hosted/server/account";
import { googleCalendarUrl, outlookCalendarUrl } from "@/lib/calendar-links";
import { requestTime } from "@/lib/clock";
import { getEnv } from "@/lib/env";
import { withLangParam } from "@/lib/i18n/links";
import { formatMoney } from "@/lib/payments/money";

// The URL carries the manage token: never send it as a referrer, never index it.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("manage.meta");
  return { title: t("title"), robots: { index: false }, referrer: "no-referrer" };
}

/**
 * Confirmation and self-service page (BKG-007/008/009). With a valid manage token the booker
 * sees attendee details and can cancel or reschedule; without it only the basics are shown.
 * A paid booking (PAY-003/005) waits here for its payment: `?paid=1` is the return from the
 * checkout, while the provider's confirmation may still be on its way.
 */
export default async function BookingPage({ params, searchParams }: PageProps<"/booking/[uid]">) {
  const { uid } = await params;
  const { token, new: isNew, lang, paid } = await searchParams;
  const [t, words, locale] = await Promise.all([getTranslations("manage"), getTranslations("bookings"), getLocale()]);
  const langParam = typeof lang === "string" ? lang : null;
  const tokenValue = typeof token === "string" ? token : null;
  const found = await findBookingForManage(getDb(), uid, tokenValue);
  if (!found) notFound();
  const { booking: b, host, eventType, seat, payment } = found;
  // Seat holders (EVT-012) see their own booking details; other seats only if the host allows.
  const canManage = found.canManage || seat !== null;
  const attendees = seat && !eventType.seatsShowAttendees ? [seat] : found.attendees;

  const now = requestTime();
  const start = b.startAt.getTime();
  const end = b.endAt.getTime();
  const cancelled = b.status === "cancelled" || b.status === "rejected";
  const pending = b.status === "pending";
  // PAY-003: the time is held while the booker pays; no calendar entries or new times until then.
  const awaiting = b.status === "awaiting_payment";
  const released = releasedUnpaid(b, payment);
  const upcoming = !cancelled && end > now;
  const selfCancel = attendeeMayCancel(eventType, start, now);
  const selfReschedule = found.canManage && !awaiting && !eventType.disableRescheduling && !b.recurringSeriesId && selfCancel;
  const payUrl = found.canManage && tokenValue ? payNowUrl(b, payment, now) : null;
  const holdUntil = awaiting && payment?.holdUntil && payment.holdUntil.getTime() > now ? payment.holdUntil.getTime() : null;
  // Back from the checkout with the payment's confirmation still on its way.
  const confirming = awaiting && paid === "1" && found.canManage && payment?.status === "pending";
  const fresh = Boolean(isNew) || paid === "1";
  const paymentLabel = found.canManage && payment ? paymentText(paymentFact(payment, locale, !cancelled), t) : null;
  const refund =
    found.canManage && payment && eventType.refundPolicy && !awaiting
      ? refundIfCancelledNow({ payment, policy: eventType.refundPolicy, startAt: start, now })
      : null;
  const refundNote =
    refund === null || !payment ? undefined : refund > 0 ? t("cancelForm.refund", { amount: formatMoney(refund, payment.currency, locale) }) : t("cancelForm.noRefund");
  const series = found.canManage && b.recurringSeriesId ? await remainingOccurrences(getDb(), b.recurringSeriesId, now) : [];
  // Where to book this event type again: /team/{team}/{slug} for team event types, not the
  // organizer's own page (that one 404s for them). Only looked up when a link is shown.
  // None while the organization takes no new bookings (ADR-0024).
  const bookingPath =
    (selfReschedule || cancelled) && !(await bookingPaused(getDb())) ? await bookingPagePath(getDb(), b.eventTypeId, b.organizerId) : null;
  const location = canManage ? b.locationValue : null;
  // The .ics is worded in the page's language: a ?lang the page was opened with goes along.
  const icsUrl = withLangParam(`/api/bookings/${encodeURIComponent(uid)}/ics${tokenValue ? `?token=${encodeURIComponent(tokenValue)}` : ""}`, langParam);
  // Without the manage token nobody learns who booked: show the event type, not the booking title.
  // The app's own title reads in the page's language; an owner's pattern as stored.
  const title = canManage ? titleIn(b, words) : t("title.withHost", { event: eventType.title, host: host.name });
  const calendarEvent = { title, start, end, details: (seat ? seat.notes : found.canManage ? b.notes : null) ?? undefined, location: location ?? undefined };

  return (
    <main className="flex flex-1 flex-col items-center bg-muted medium:px-4 medium:py-12">
      <div data-public-card className="flex w-full max-w-[560px] flex-col gap-4 rounded-xl border border-border bg-card p-6 max-medium:flex-1 max-medium:rounded-none max-medium:border-x-0">
        <Badge variant={cancelled ? "attention" : pending || awaiting ? "warning" : "chip"} className="self-start">
          {cancelled
            ? t("badge.cancelled")
            : awaiting
              ? t("badge.awaitingPayment")
              : pending
                ? t("badge.pending", { host: host.name })
                : t("badge.confirmed")}
        </Badge>
        {awaiting ? (
          confirming ? (
            <PaymentConfirming>
              <AwaitingPayment t={t} holdUntil={holdUntil} payUrl={payUrl} />
            </PaymentConfirming>
          ) : (
            <AwaitingPayment t={t} holdUntil={holdUntil} payUrl={payUrl} />
          )
        ) : (
          <h1 data-type-exception className="text-xl font-semibold">
            {b.status === "rejected"
              ? t("heading.rejected")
              : released
                ? t("heading.paymentNotCompleted")
                : cancelled
                  ? b.rescheduled
                    ? t("heading.rescheduled")
                    : t("heading.cancelled")
                  : pending
                    ? t("heading.pending")
                    : fresh
                      ? t("heading.scheduled")
                      : t("heading.confirmed")}
          </h1>
        )}
        {released && <p className="text-muted-foreground">{t("notes.paymentNotCompleted")}</p>}
        {fresh && !cancelled && !pending && !awaiting && <p className="text-muted-foreground">{t("notes.invitationOnWay")}</p>}
        {pending && <p className="text-muted-foreground">{t("notes.pending", { host: host.name })}</p>}
        {series.length > 1 && <p className="text-muted-foreground">{t("notes.series", { count: series.length })}</p>}
        <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-4 gap-y-2 border-y border-border py-4">
          <dt className="text-muted-foreground">{t("facts.what")}</dt>
          <dd className="font-medium">{title}</dd>
          <dt className="text-muted-foreground">{t("facts.when")}</dt>
          <dd className={cancelled ? "line-through" : ""}>
            <LocalTime start={start} end={end} />
          </dd>
          <dt className="text-muted-foreground">{found.hosts.length > 1 ? t("facts.hosts") : t("facts.host")}</dt>
          <dd>{found.hosts.map((h) => h.name).join(", ")}</dd>
          {canManage && (
            <>
              <dt className="text-muted-foreground">{t("facts.invitees")}</dt>
              <dd>
                <ul>
                  {attendees.map((a) => (
                    <li key={a.id}>
                      {a.isGuest ? a.email : `${a.name} (${a.email})`}
                    </li>
                  ))}
                </ul>
              </dd>
            </>
          )}
          {canManage && b.locationKind && (
            <>
              <dt className="text-muted-foreground">{t("facts.where")}</dt>
              <dd className="break-all">
                <LocationDetails kind={b.locationKind} value={location} t={t} />
              </dd>
            </>
          )}
          {paymentLabel && (
            <>
              <dt className="text-muted-foreground">{t("facts.payment")}</dt>
              <dd>{paymentLabel}</dd>
            </>
          )}
          {canManage && (b.cancellationReason || b.rejectionReason) && cancelled && (
            <>
              <dt className="text-muted-foreground">{t("facts.reason")}</dt>
              {/* A decline's reason is always a person's; the app's own cancel reason reads in the page's language. */}
              <dd>{b.rejectionReason ?? reasonIn(b, words)}</dd>
            </>
          )}
        </dl>

        {upcoming && !pending && !awaiting && (
          <div className="flex flex-col gap-2">
            <p className="font-semibold">{t("calendar.title")}</p>
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline">
                <a href={googleCalendarUrl(calendarEvent)} target="_blank" rel="noopener noreferrer">
                  {t("calendar.google")}
                </a>
              </Button>
              <Button asChild variant="outline">
                <a href={outlookCalendarUrl(calendarEvent)} target="_blank" rel="noopener noreferrer">
                  {t("calendar.outlook")}
                </a>
              </Button>
              <Button asChild variant="outline">
                <a href={icsUrl} download="invite.ics">
                  {t("calendar.apple")}
                </a>
              </Button>
            </div>
          </div>
        )}

        {canManage && upcoming && tokenValue && (selfCancel ? (
          <div className="flex flex-wrap items-start gap-2">
            {selfReschedule && bookingPath && (
              <Button asChild>
                <Link href={withLangParam(`${bookingPath}?reschedule=${encodeURIComponent(uid)}&token=${encodeURIComponent(tokenValue)}`, langParam)}>{t("actions.reschedule")}</Link>
              </Button>
            )}
            <CancelBookingForm
              uid={uid}
              token={tokenValue}
              label={seat ? t("actions.cancelSeat") : pending ? t("actions.withdraw") : t("actions.cancel")}
              series={series.length > 1}
              refundNote={refundNote}
              // A seat holder giving up their seat is asked like any booker (EVT-012).
              reasonRequired={cancelReasonRequired(eventType.cancellationReasonRequired, "attendee")}
            />
          </div>
        ) : (
          <p className="text-muted-foreground">{t("actions.locked", { host: host.name })}</p>
        ))}
        {cancelled && bookingPath && (
          <Alert>
            <AlertDescription>
              {/* A released hold already said the booker can book again. */}
              {!released && <>{t("actions.newTime")} </>}
              <Link className="text-foreground underline underline-offset-4" href={withLangParam(bookingPath, langParam)}>
                {t("actions.bookAgain")}
              </Link>
            </AlertDescription>
          </Alert>
        )}
      </div>
    </main>
  );
}

type Say = Awaited<ReturnType<typeof getTranslations<"manage">>>;

/** The "Payment" fact (PAY-005): what was paid, refunded or is still due. */
function paymentText(fact: PaymentFact, t: Say): string {
  switch (fact.key) {
    case "paid":
      return t("payment.paid", { amount: fact.amount });
    case "refunded":
      return t("payment.refunded", { amount: fact.amount });
    case "partlyRefunded":
      return t("payment.partlyRefunded", { amount: fact.amount, refunded: fact.refunded });
    case "due":
      return t("payment.due", { amount: fact.amount });
    case "notPaid":
      return t("payment.notPaid");
  }
}

/** PAY-003: the booking waits for its payment; the booker can pay while the hold lasts. */
function AwaitingPayment({ t, holdUntil, payUrl }: { t: Say; holdUntil: number | null; payUrl: string | null }) {
  return (
    <>
      <h1 data-type-exception className="text-xl font-semibold">
        {t("heading.awaitingPayment")}
      </h1>
      {holdUntil !== null && <HoldNote until={holdUntil} />}
      {payUrl && (
        <Button asChild className="self-start">
          {/* The provider's hosted checkout: a full page load, and no referrer carrying the manage token. */}
          <a href={payUrl} rel="noreferrer">
            {t("actions.payNow")}
          </a>
        </Button>
      )}
    </>
  );
}

const VIDEO_NAMES: Record<string, string> = { google_meet: "Google Meet", ms_teams: "Microsoft Teams", zoom: "Zoom", jitsi: "Jitsi Meet" };

/** Provider names are product names; the generic two are words, so they are translated. */
const videoName = (kind: string, t: Say): string => {
  if (kind === "meeting_server") return getEnv().meetingServer?.name ?? t("location.videoName.videoCall");
  if (kind === "link") return t("location.videoName.meetingLink");
  return VIDEO_NAMES[kind];
};

const isVideo = (kind: string) => kind in VIDEO_NAMES || kind === "link" || kind === "meeting_server";

/** Location details for participants (INT-010/011). */
function LocationDetails({ kind, value, t }: { kind: string; value: string | null; t: Say }) {
  const anchor = (url: string) =>
    function Anchor(chunks: React.ReactNode) {
      return (
        <a href={url} className="text-foreground underline underline-offset-4" rel="noopener noreferrer" target="_blank">
          {chunks}
        </a>
      );
    };
  if (isVideo(kind)) {
    const name = videoName(kind, t);
    if (value && /^https?:\/\//.test(value)) return <>{t.rich("location.videoLink", { name, url: value, link: anchor(value) })}</>;
    return <>{t("location.videoLater", { name })}</>;
  }
  if (kind === "in_person" && value) return <>{t.rich("location.inPerson", { place: value, link: anchor(mapLink(value)) })}</>;
  if ((kind === "phone_host" || kind === "phone") && value) return <>{t.rich("location.call", { phone: value, link: anchor(`tel:${value}`) })}</>;
  if (kind === "phone_attendee" && value) return <>{t("location.hostCalls", { phone: value })}</>;
  return <>{value}</>;
}
