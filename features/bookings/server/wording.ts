import { matchLocale } from "@/lib/i18n/resolve";
import { translator } from "@/lib/i18n/translator";
import { type BookingsT, type BookingWording, reasonIn, systemReason, titleIn } from "../event-name";

/** The `bookings` words in one language; English for a language MeetPad doesn't speak. */
export function bookingsT(locale: string | null | undefined): BookingsT {
  return translator(matchLocale(locale) ?? "en", "bookings") as unknown as BookingsT;
}

type Row = { title: string; wording?: BookingWording | null; cancellationReason: string | null; cancelledBy: string | null };

/** A booking's title for a reader in `locale` (server code, the worker). */
export function titleFor(row: Pick<Row, "title" | "wording">, locale: string | null | undefined): string {
  return titleIn(row, bookingsT(locale));
}

/** A booking's cancel reason for a reader in `locale` (server code, the worker). */
export function reasonFor(row: Omit<Row, "title">, locale: string | null | undefined): string | null {
  return reasonIn(row, bookingsT(locale));
}

/**
 * What a mail carries so the worker words the app's own texts in the language it writes the mail in:
 * the title's parts, and the reason's key when the reason shown is the booking's own system reason.
 * Undefined when there is nothing to word.
 */
export function mailWording(row: Row, options: { reason?: boolean } = {}): BookingWording | undefined {
  const reason = options.reason ? systemReason(row) : null;
  const wording: BookingWording = { ...(row.wording?.title && { title: row.wording.title }), ...(reason && { reason }) };
  return wording.title || wording.reason ? wording : undefined;
}
