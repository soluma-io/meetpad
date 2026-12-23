/**
 * Why an event type was not deleted, as the list's address carries it (`/event-types?error=<code>`).
 * The list shows only the text of a code it knows, in the reader's language: text that someone
 * puts in the address is never shown.
 */
const KEYS = { upcoming: "upcomingBookings", managed: "managedCopy", gone: "gone" } as const;

export type DeleteErrorCode = keyof typeof KEYS;
/** The message's key in `eventTypes.server`. */
export type DeleteErrorKey = (typeof KEYS)[DeleteErrorCode];

/**
 * The code of a refusal (`EventTypeError`'s): upcoming bookings, a team's managed copy (refused to
 * delete or duplicate), or the event type is not there (any more).
 */
export function deleteErrorCode(failure: string): DeleteErrorCode {
  if (failure === "HAS_UPCOMING_BOOKINGS") return "upcoming";
  return failure === "MANAGED_COPY" ? "managed" : "gone";
}

export function deleteErrorKey(param: string | undefined): DeleteErrorKey | null {
  return param !== undefined && Object.hasOwn(KEYS, param) ? KEYS[param as DeleteErrorCode] : null;
}
