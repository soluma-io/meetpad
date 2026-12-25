import { eq } from "drizzle-orm";
import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Card } from "@/components/ui/card";
import { type Database, getDb } from "@/db/client";
import { user } from "@/db/schema";
import { BookingWidget } from "@/features/bookings/components/booking-widget";
import { publicLocationLabel } from "@/features/bookings/location";
import { prefillAnswers, utmFrom } from "@/features/bookings/responses";
import { findBookingForManage } from "@/features/bookings/server/service";
import type { BookingTarget } from "@/features/bookings/server/targets";
import { isUsablePrivateLink } from "@/features/event-types/server/private-links";
import { durationsOf } from "@/features/event-types/server/service";
import { BookingPaused } from "@/features/hosted/components/booking-paused";
import { bookingPaused } from "@/features/hosted/server/account";
import { AwayNotice } from "@/features/out-of-office/components/away-notice";
import { forwardFor } from "@/features/out-of-office/server/forward";
import { resolveCaptcha } from "@/features/instance/defaults";
import { getInstanceSettings } from "@/features/instance/server/service";
import { brandStyle } from "@/features/instance/theme/brand-style";
import { cn } from "@/lib/cn";
import { requestTime } from "@/lib/clock";
import { parseBookingLinkParams } from "@/lib/embed/booking-link";
import { parseEmbedOptions } from "@/lib/embed/protocol";
import { getEnv } from "@/lib/env";
import { withLangParam } from "@/lib/i18n/links";

type Query = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The host's first day of the week (0 = Sunday) for the week layout. */
async function hostWeekStart(db: Database, userId: string): Promise<number | undefined> {
  const [row] = await db.select({ weekStart: user.weekStart }).from(user).where(eq(user.id, userId));
  return row?.weekStart;
}

/**
 * Whether a booking page opens for this request, and as what: as the new time of one of its bookings
 * (`?reschedule=<uid>&token=<t>`, BKG-009), or plainly. A link-only type (EVT-015) opens only with a
 * usable single-use link or as such a new time; otherwise it is null, and the page answers exactly as
 * one that does not exist: its title (generateMetadata) asks this too, so not even the page's source
 * names the event type or its host.
 */
export async function openBookingPage(db: Database, eventType: BookingTarget["eventType"], query: Query) {
  const reschedule = one(query.reschedule);
  const token = one(query.token);
  const link = one(query.link);
  let rescheduleProps;
  if (reschedule && token) {
    const manage = await findBookingForManage(db, reschedule, token);
    const primary = manage?.attendees.find((a) => !a.isGuest);
    const active = manage && ["accepted", "pending"].includes(manage.booking.status);
    const movable = !eventType.disableRescheduling && !manage?.booking.recurringSeriesId;
    if (manage?.canManage && active && movable && manage.booking.eventTypeId === eventType.id && primary) {
      rescheduleProps = {
        uid: reschedule,
        token,
        name: primary.name,
        firstName: primary.firstName ?? undefined,
        lastName: primary.lastName ?? undefined,
        email: primary.email,
        previousStart: manage.booking.startAt.getTime(),
      };
    }
  }
  if (eventType.linkOnly && !rescheduleProps && !(await isUsablePrivateLink(db, eventType.id, link, requestTime()))) return null;
  return { reschedule: rescheduleProps };
}

/**
 * Public booking page body (BKG-002/003) for any target: a personal event type, a team event type
 * (TEAM-001) or a dynamic group (TEAM-009). `?reschedule=<uid>&token=<t>` books a new time
 * (BKG-009), `?link=<token>` is a single-use link (EVT-015), `?routing=<id>` links a routing-form
 * response (RTE-004), other parameters prefill the form (BKG-014), `?embed=1` renders the
 * compact embed variant (EMB-004), and the booking-link parameters `date`, `duration`, `slot` and
 * `layout` (features/embed/target.ts) pick the day, duration, time and calendar layout.
 */
export async function BookingPageView({ target, query }: { target: BookingTarget; query: Query }) {
  const db = getDb();
  const { eventType } = target;
  const link = one(query.link);
  const lang = one(query.lang);

  const opening = await openBookingPage(db, eventType, query);
  if (!opening) notFound();
  const rescheduleProps = opening.reschedule;

  const embed = parseEmbedOptions(query);
  if (await bookingPaused(db)) return <BookingPaused embed={embed} />;
  const linkParams = parseBookingLinkParams(query);
  // The event type's own first day of the week wins over the host's.
  const weekStart = eventType.weekStart ?? (await hostWeekStart(db, target.host.id));
  const routing = one(query.routing);
  const theme = embed?.theme === "dark" ? "dark" : embed?.theme === "light" ? "light" : undefined;
  const brandColor = embed?.brand ?? target.team?.brandColor ?? undefined;
  const brand = brandStyle(brandColor);
  // A personal page whose host is away now names the teammate they chose (AVL-009); a team's page books whoever is in.
  const away = target.kind === "user" ? await forwardFor(db, target.host.id, eventType.slug, requestTime()) : null;

  return (
    <main
      className={cn(
        "flex w-full flex-1 flex-col",
        embed ? "bg-background text-foreground" : "bg-muted medium:px-4 medium:py-10",
        theme,
      )}
      style={brand}
    >
      {/* On a phone the card is the page: it reaches down to the footer, leaving no empty ground under it. */}
      <div className={cn("mx-auto flex w-full flex-col gap-3", embed ? "max-w-5xl" : "max-w-[1000px] max-medium:flex-1")}>
        {/* Back to the host's page at every width (on a phone above the card, on the ground); a
            dynamic group (several hosts) has none. */}
        {!embed && target.kind !== "group" && (
          <Link
            href={withLangParam(target.basePath, lang)}
            data-public-back
            className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground max-medium:mx-4 max-medium:mt-3 pointer-coarse:min-h-11"
          >
            <ChevronLeft className="size-4" aria-hidden /> {target.displayName}
          </Link>
        )}
        {/* overflow-clip, not the card's overflow-hidden: it still rounds the corners but creates no
            scroll container, so the form's sticky confirm button sticks to the screen on phones. */}
        <Card
          data-public-card={embed ? undefined : true}
          className={cn(
            "gap-0 overflow-clip py-0 shadow-none ring-0",
            embed
              ? "rounded-none border-0"
              : "max-medium:flex-1 max-medium:rounded-none max-medium:border-x-0 max-medium:border-b-0 max-medium:border-t max-medium:border-border medium:rounded-xl medium:border medium:border-border",
          )}
        >
          {away && <AwayNotice hostName={target.displayName} notice={away} timeZone={target.host.timeZone} lang={lang} />}
          <BookingWidget
            title={eventType.title}
            hostName={target.displayName}
            description={eventType.description}
            durations={durationsOf(eventType)}
            seated={eventType.seatsPerSlot !== null}
            lockTimeZone={eventType.lockTimeZone}
            initialDuration={linkParams.duration}
            initialDate={linkParams.date}
            initialMonth={linkParams.month}
            initialSlot={linkParams.slot}
            initialLayout={linkParams.layout ?? eventType.defaultLayout ?? undefined}
            weekStart={weekStart}
            hideDetails={embed?.hideDetails}
            form={{
              username: target.kind === "team" ? "" : target.basePath.slice(1),
              ...(target.team && { team: target.team.slug }),
              slug: eventType.slug,
              ...(routing && /^[A-Za-z0-9_-]{1,64}$/.test(routing) && { routing }),
              locations: eventType.locations.map((l) => ({
                kind: l.kind,
                label: publicLocationLabel(l, getEnv().meetingServer?.name),
              })),
              maxGuests: eventType.seatsPerSlot ? 0 : eventType.maxGuests,
              questions: eventType.questions,
              recurring:
                eventType.recurringFrequency && eventType.recurringMaxCount
                  ? { frequency: eventType.recurringFrequency, maxCount: eventType.recurringMaxCount }
                  : null,
              requiresConfirmation: eventType.requiresConfirmation,
              splitName: eventType.splitName,
              emailVerification: eventType.requiresBookerEmailVerification,
              // PAY-002: a new booking of a paid event type goes on to the checkout; a reschedule keeps its payment.
              ...(eventType.priceAmount && eventType.priceCurrency && !rescheduleProps && {
                price: { amount: eventType.priceAmount, currency: eventType.priceCurrency, holdMinutes: getEnv().PAYMENT_HOLD_MINUTES },
              }),
              reschedule: rescheduleProps,
              prefill: {
                name: one(query.name)?.slice(0, 100),
                firstName: one(query.firstName)?.slice(0, 60),
                lastName: one(query.lastName)?.slice(0, 60),
                email: one(query.email)?.slice(0, 254),
                notes: one(query.notes)?.slice(0, 2000),
                answers: prefillAnswers(eventType.questions, query),
              },
              utm: utmFrom(query),
              link: eventType.linkOnly ? link : undefined,
              embed: Boolean(embed),
              lang,
              captcha: resolveCaptcha(await getInstanceSettings(db), getEnv().CAPTCHA) === "altcha",
            }}
          />
        </Card>
      </div>
    </main>
  );
}
