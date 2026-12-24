/** A public slot list (POST /api/public/slots), as the booking page and the email embed read it. */
export type SlotsAnswer = { slots: { start: number; end: number; seats?: number }[] };

/** The organization stopped taking bookings (ADR-0024): the page shows `message` in place of its times. */
export class SlotsRefused extends Error {
  constructor(readonly text: string) {
    super(text);
  }
}

/**
 * Reads a slot answer. Every answer's body is read or cancelled: a body left unread keeps the request open in the
 * browser (pending for good, its connection held), so a 404 for a team type with no hosts never finished.
 */
export async function readSlots(res: Response): Promise<SlotsAnswer> {
  if (res.ok) return (await res.json()) as SlotsAnswer;
  if (res.status === 403) {
    const message = ((await res.json().catch(() => ({}))) as { message?: string }).message;
    if (message) throw new SlotsRefused(message);
  } else {
    await res.body?.cancel().catch(() => {});
  }
  throw new Error(String(res.status));
}
