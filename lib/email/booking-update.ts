import { formatDateTimeRange } from "@/lib/format";
import type { translator } from "@/lib/i18n/translator";
import type { EmailContent } from "@/lib/jobs/queues";

export type BookingUpdate = NonNullable<Extract<EmailContent, { template: "workflow" }>["props"]["update"]>;

/**
 * The mail sent when a booking's location changed or guests were added (BKG-016), in the words of
 * `t` (the email namespace in the reader's language) and the dates of `locale`. The worker writes it
 * for the reader; the booking job writes it in English for a worker older than 0.54.6.
 * `invitation`: a calendar invitation is attached (not for an organizer whose calendar already holds it).
 */
export function bookingUpdateText(t: ReturnType<typeof translator>, u: BookingUpdate, options: { locale: string; invitation: boolean }): { subject: string; body: string } {
  const when = formatDateTimeRange(u.start, u.end, { locale: options.locale, timeZone: u.timeZone, hour12: u.hour12 });
  const lines = [
    t(u.change === "location" ? "bookingUpdated.location" : "bookingUpdated.guests"),
    "",
    u.title,
    when,
    `${t("label.where")} ${u.location ?? t("bookingUpdated.toBeAnnounced")}`,
    ...(options.invitation ? ["", t("bookingUpdated.invitation")] : []),
  ];
  return { subject: `${t("verb.updated")}: ${u.title}`.slice(0, 200), body: lines.join("\n") };
}
