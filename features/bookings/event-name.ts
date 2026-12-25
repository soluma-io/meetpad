/**
 * Booking titles (EVT-017) and the cancel reasons the app writes itself.
 *
 * The stored `title` and `cancellation_reason` stay in English for the API, webhooks and older
 * versions. When the app made the words (no owner pattern, a system cancel), `booking.wording`
 * keeps what they were made from, and every reader words them again in their own language
 * (`titleIn`, `reasonIn`). Words a person typed, and an owner's own pattern, are never reworded.
 */

import type { BookingWording, MadeTitle, SystemReason } from "@/db/schema/scheduling";

export type { BookingWording, MadeTitle, SystemReason };

/** The English stored on the row, so the API, webhooks and older versions read what they always did. */
export const SYSTEM_REASONS: Record<SystemReason, string> = {
  account_deleted: "The host deleted their account.",
  host_removed: "The host is no longer available.",
};

/** The host's template, or "<event> between <host> and <attendee>". */
export function bookingTitle(
  template: string | null,
  values: { event: string; host: string; attendee: string; location: string | null },
): string {
  return madeTitle(template, values).title;
}

/**
 * The stored (English) title, plus its parts when the app made it: no owner pattern, or the
 * seated default. An owner's own pattern is theirs and has no parts. Seats share one booking, so
 * its title never names one attendee (EVT-012): a pattern that would is replaced by the default.
 */
export function madeTitle(
  template: string | null,
  values: { event: string; host: string; attendee: string; location: string | null },
  options: { seated?: boolean } = {},
): { title: string; made: MadeTitle | null } {
  if (options.seated && (template === null || template.includes("{attendee}"))) {
    // Stored as before 0.56.0: the default went through the pattern path.
    return { title: madeTitle("{event} with {host}", values).title, made: { kind: "with", event: values.event, host: values.host } };
  }
  if (!template) {
    return { title: `${values.event} between ${values.host} and ${values.attendee}`, made: { kind: "between", event: values.event, host: values.host, attendee: values.attendee } };
  }
  const map: Record<string, string> = { event: values.event, host: values.host, attendee: values.attendee, location: values.location ?? "" };
  const title = template.replace(/\{(event|host|attendee|location)\}/g, (_, key: string) => map[key]).replace(/\s+/g, " ").trim();
  return { title: (title || values.event).slice(0, 300), made: null };
}

/** A translator of the `bookings` namespace: next-intl's `t`, or `translator(locale, "bookings")`. */
export type BookingsT = (key: "made.between" | "made.withHost" | "made.reason.accountDeleted" | "made.reason.hostRemoved", values?: Record<string, string>) => string;

type Worded = { wording?: BookingWording | null };

/** A booking's title for one reader: the app's own words in the reader's language, anything else as stored. */
export function titleIn(row: Worded & { title: string }, t: BookingsT): string {
  const made = row.wording?.title;
  if (!made) return row.title;
  return made.kind === "between"
    ? t("made.between", { event: made.event, host: made.host, attendee: made.attendee })
    : // The seated default was stored through the pattern path: spaces folded, at most 300 characters.
      t("made.withHost", { event: made.event, host: made.host }).replace(/\s+/g, " ").trim().slice(0, 300);
}

/**
 * The app's own reason, if it wrote this one. A booking cancelled before `wording` existed is still
 * known when the system cancelled it with the account-deletion words: no person cancels as the system.
 */
export function systemReason(row: Worded & { cancellationReason: string | null; cancelledBy: string | null }): SystemReason | null {
  if (row.wording?.reason) return row.wording.reason;
  return row.cancelledBy === "system" && row.cancellationReason === SYSTEM_REASONS.account_deleted ? "account_deleted" : null;
}

const REASON_KEYS = { account_deleted: "made.reason.accountDeleted", host_removed: "made.reason.hostRemoved" } as const;

/** A cancel reason for one reader: the app's own in the reader's language, a person's as they typed it. */
export function reasonIn(row: Worded & { cancellationReason: string | null; cancelledBy: string | null }, t: BookingsT): string | null {
  const system = systemReason(row);
  return system ? t(REASON_KEYS[system]) : row.cancellationReason;
}

/** `wording` to store with a system cancel, keeping the title's parts. */
export function withReason(wording: BookingWording | null | undefined, reason: SystemReason): BookingWording {
  return { ...wording, reason };
}
