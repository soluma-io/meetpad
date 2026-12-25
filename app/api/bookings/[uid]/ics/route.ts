import { getDb } from "@/db/client";
import { bookingIcs } from "@/features/bookings/server/notifications";
import { findBookingForManage } from "@/features/bookings/server/service";
import { titleFor } from "@/features/bookings/server/wording";
import type { Locale } from "@/lib/i18n/config";
import { translator } from "@/lib/i18n/translator";
import { errorSummary, logger } from "@/lib/logger";
import { organizationAppUrl } from "@/lib/tenant/origin";

export const dynamic = "force-dynamic";

/** .ics download for the confirmation page (BKG-007). Participant details need the token. */
export async function GET(request: Request, ctx: RouteContext<"/api/bookings/[uid]/ics">) {
  const { uid } = await ctx.params;
  const token = new URL(request.url).searchParams.get("token");
  const found = await findBookingForManage(getDb(), uid, token);
  if (!found) return new Response("Not found", { status: 404 });
  const cancelled = found.booking.status === "cancelled" || found.booking.status === "rejected";
  // A seat token sees its own seat (and others only if the host allows it, EVT-012).
  const participant = found.canManage || found.seat !== null;
  // The SUMMARY in the request's language (?lang, the person's, the browser's): the app's own title
  // worded again, an owner's pattern as stored. `wording` goes with it, so nothing words it twice.
  // Loaded when asked: it reads the session, which only a request has (English outside one).
  const locale: Locale = await import("@/lib/i18n/request").then((m) => m.requestLocale()).catch((error: unknown) => {
      logger.warn("booking.ics_locale_failed", errorSummary(error));
      return "en" as const;
    });
  const title = participant
    ? titleFor(found.booking, locale)
    : translator(locale, "manage")("title.withHost", { event: found.eventType.title, host: found.host.name });
  const details = participant
    ? { ...found, booking: { ...found.booking, title, wording: null } }
    : {
        ...found,
        attendees: [],
        booking: { ...found.booking, title, wording: null, notes: null, locationValue: null },
      };
  const ics = bookingIcs(details, cancelled ? "CANCEL" : "REQUEST", await organizationAppUrl(), Date.now(), {
    anonymous: !participant,
    viewer: found.seat ?? undefined,
  });
  return new Response(ics, {
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": 'attachment; filename="invite.ics"',
      "cache-control": "private, no-store",
    },
  });
}
