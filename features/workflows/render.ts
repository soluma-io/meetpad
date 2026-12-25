import { formatDateLong, formatTime, type FormatPrefs } from "@/lib/format";
import { yesNo } from "@/lib/i18n/translator";

/**
 * Renders workflow templates (NTF-005). Output is plain text; the email template escapes it, so
 * booker-supplied values (names, answers) can't inject markup. Unknown placeholders stay as-is.
 */

export type TemplateContext = {
  eventName: string;
  hostName: string;
  attendeeName: string;
  attendeeEmail: string;
  start: number;
  end: number;
  location: string | null;
  bookingUrl: string;
  /** The recipient's own links: tokenized for the booker, the dashboard for hosts, "" otherwise. */
  cancelUrl: string;
  rescheduleUrl: string;
  /** `checked`: a yes/no answer, worded in the reader's language (`value` holds it in English). */
  answers: readonly { label: string; value: string; checked?: boolean }[];
  attendeeFirstName: string;
  attendeeLastName: string;
  eventSlug: string;
  /** Booking-question or form-field answers by key, for `{answer:<key>}`; a yes/no answer is a boolean. */
  answersByKey: Record<string, string | boolean>;
};

/** Splits a full name at its first whitespace run; the last name is "" for a single word. */
export function splitName(name: string): { first: string; last: string } {
  const [first = "", ...rest] = name.trim().split(/\s+/);
  return { first, last: rest.join(" ") };
}

/** A fact line: a label, a colon and one variable, as in "Location: {location}". */
const FACT_LINE = /^[^{}\n]*:[ \t]*\{(answer:[a-z][a-z0-9_-]{0,39}|[a-z_]+)\}[ \t]*$/;

export type RenderOptions = {
  /**
   * Leave out each fact line whose variable has nothing to show (no location, say), instead of a
   * dash. Only for a text the app wrote (`isDefaultBody`): a text the person wrote renders as written.
   */
  dropEmptyFacts?: boolean;
};

export function renderTemplate(template: string, ctx: TemplateContext, prefs: FormatPrefs, options: RenderOptions = {}): string {
  const answer = (v: string | boolean) => (typeof v === "boolean" ? yesNo(prefs.locale, v) : v);
  const values: Record<string, string> = {
    event_name: ctx.eventName,
    host_name: ctx.hostName,
    attendee_name: ctx.attendeeName,
    attendee_email: ctx.attendeeEmail,
    attendee_first_name: ctx.attendeeFirstName,
    attendee_last_name: ctx.attendeeLastName,
    event_slug: ctx.eventSlug,
    date: formatDateLong(ctx.start, prefs),
    time: formatTime(ctx.start, prefs),
    end_time: formatTime(ctx.end, prefs),
    timezone: prefs.timeZone,
    location: ctx.location ?? "—",
    booking_url: ctx.bookingUrl,
    cancel_url: ctx.cancelUrl || "—",
    reschedule_url: ctx.rescheduleUrl || "—",
    answers: ctx.answers.map((a) => `${a.label}: ${a.checked === undefined ? a.value : answer(a.checked)}`).join("\n") || "—",
  };
  const empty = (key: string): boolean => {
    if (key.startsWith("answer:")) return !(Object.hasOwn(ctx.answersByKey, key.slice(7)) && ctx.answersByKey[key.slice(7)] !== "");
    if (key === "location") return !ctx.location;
    if (key === "cancel_url") return !ctx.cancelUrl;
    if (key === "reschedule_url") return !ctx.rescheduleUrl;
    if (key === "answers") return ctx.answers.length === 0;
    return Object.hasOwn(values, key) && values[key] === "";
  };
  const text = options.dropEmptyFacts
    ? template
        .replace(/\r\n/g, "\n")
        .split("\n")
        .filter((line) => {
          const fact = FACT_LINE.exec(line);
          return !(fact && empty(fact[1]));
        })
        .join("\n")
        // Lines left out at the end leave no blank paragraph behind.
        .replace(/\n{3,}/g, "\n\n")
        .trimEnd()
    : template;
  return text.replace(/\{(answer:[a-z][a-z0-9_-]{0,39}|[a-z_]+)\}/g, (match, key: string) => {
    if (key.startsWith("answer:")) return Object.hasOwn(ctx.answersByKey, key.slice(7)) && ctx.answersByKey[key.slice(7)] !== "" ? answer(ctx.answersByKey[key.slice(7)]) : "—";
    return Object.hasOwn(values, key) ? values[key] : match;
  });
}

/** Subject lines are single-line: collapse whitespace so answers can't add headers or lines. */
export const renderSubject = (template: string, ctx: TemplateContext, prefs: FormatPrefs) =>
  renderTemplate(template, ctx, prefs).replace(/\s+/g, " ").trim().slice(0, 200);
