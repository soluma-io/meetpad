/**
 * Who a change to a booking mails, said before it is made (BKG-016): everyone on the booking, attendees and
 * guests, and every host on it (`buildBookingEmails`' recipients for an "updated" event). Pure, so the sheet
 * says exactly what the job will send.
 */

type Person = { id: string; name: string; email: string; isGuest: boolean };
type Host = { id: string; name: string };

/** A name to show for each person a change to `b` mails: an attendee by name (a guest by address), a host by name, the viewer as `you`. */
export function changeRecipients(b: { attendees: readonly Person[]; mailedHosts: readonly Host[] }, viewerId: string | undefined, you: string): string[] {
  const people = b.attendees.map((a) => (a.isGuest ? a.email : a.name));
  const hosts = b.mailedHosts.map((h) => (h.id === viewerId ? you : h.name));
  return [...people, ...hosts];
}

type Mailable = { status: string; attendees: readonly { isGuest: boolean }[]; mailedHosts: readonly unknown[] };

/**
 * How many emails an action on several bookings sends: a cancel mails everyone on each booking (none for one
 * still awaiting payment: it was confirmed to no one), asking for a new time mails each booker, a no-show mark
 * mails nobody.
 */
export function bulkMailCount(bookings: readonly Mailable[], action: "cancel" | "reschedule" | "noShow"): number {
  if (action === "noShow") return 0;
  if (action === "reschedule") return bookings.filter((b) => b.attendees.some((a) => !a.isGuest)).length;
  return bookings.filter((b) => b.status !== "awaiting_payment").reduce((sum, b) => sum + b.attendees.length + b.mailedHosts.length, 0);
}
