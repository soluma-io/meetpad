import { eq } from "drizzle-orm";
import type { Database } from "@/db/client";
import { user } from "@/db/schema";
import { answerList, manageUrl } from "@/features/bookings/server/notifications";
import type { BookingDetails } from "@/features/bookings/server/service";
import { titleFor } from "@/features/bookings/server/wording";
import { prefers12Hour, type FormatPrefs } from "@/lib/format";
import { splitName, type TemplateContext } from "../render";
import type { StepSubject } from "./types";

/** How someone with an account reads times: their language, zone and 12 or 24 hour clock. */
export const accountPrefs = (p: { locale: string; timeZone: string; timeFormat: number }): FormatPrefs => ({ locale: p.locale, timeZone: p.timeZone, hour12: p.timeFormat === 12 });

/** An attendee has no clock setting: the clock their language uses. */
export const attendeePrefs = (a: { locale: string; timeZone: string }): FormatPrefs => ({ locale: a.locale, timeZone: a.timeZone, hour12: prefers12Hour(a.locale) });

/** Only when the form's owner can't be read. */
const NO_OWNER: FormatPrefs = { locale: "en", timeZone: "UTC", hour12: false };

/** A form's owner (for a team form, its creator), with how they read times; null once the account is gone. */
export async function formOwner(
  db: Database,
  subject: Extract<StepSubject, { kind: "form" }>,
): Promise<{ id: string; email: string; role: "admin" | "user"; disabled: boolean; prefs: FormatPrefs } | null> {
  const [owner] = await db
    .select({ id: user.id, email: user.email, role: user.role, disabledAt: user.disabledAt, locale: user.locale, timeZone: user.timeZone, timeFormat: user.timeFormat })
    .from(user)
    .where(eq(user.id, subject.form.ownerUserId))
    .limit(1);
  return owner ? { id: owner.id, email: owner.email, role: owner.role, disabled: Boolean(owner.disabledAt), prefs: accountPrefs(owner) } : null;
}

/**
 * How a text to someone with no zone of their own here (a fixed address or number) writes times:
 * the host's way for a booking, the form owner's for a submission. Email and SMS both use it, so
 * the same text reads the same in each.
 */
export async function ownerPrefs(db: Database, subject: StepSubject): Promise<FormatPrefs> {
  if (subject.kind === "booking") return accountPrefs(subject.details.host);
  return (await formOwner(db, subject))?.prefs ?? NO_OWNER;
}

/**
 * How a form's submitter reads times: the zone and language their page sent at submit (attendee
 * style: the clock of their language), each one they didn't send as the form owner reads it.
 * Submissions stored before 0.54.0 have neither, so they read as the owner's.
 */
export async function submitterPrefs(db: Database, subject: Extract<StepSubject, { kind: "form" }>): Promise<FormatPrefs> {
  const { timeZone, locale } = subject.response;
  if (timeZone && locale) return attendeePrefs({ timeZone, locale });
  const owner = await ownerPrefs(db, subject);
  return locale ? attendeePrefs({ timeZone: owner.timeZone, locale }) : { ...owner, timeZone: timeZone ?? owner.timeZone };
}

/** The answers a filter step can test: booking answers or form answers, plus a few fixed facts. */
export function facts(subject: StepSubject): Record<string, string | string[] | number> {
  if (subject.kind === "form") return { ...subject.response.answers };
  const { details } = subject;
  const answers: Record<string, string | string[] | number> = {};
  for (const [key, value] of Object.entries(details.booking.responses)) answers[key] = typeof value === "boolean" ? (value ? "true" : "false") : value;
  const booker = details.attendees.find((a) => !a.isGuest) ?? details.attendees[0];
  return { ...answers, attendee_email: booker?.email ?? "", event_type_slug: details.eventType.slug };
}

/** First answer to an `email`-typed field of the form, "" when none. */
export function formEmail(subject: Extract<StepSubject, { kind: "form" }>): string {
  for (const field of subject.form.fields) {
    if (field.type !== "email") continue;
    const answer = subject.response.answers[field.key];
    if (typeof answer === "string" && answer.trim()) return answer.trim().toLowerCase();
  }
  return "";
}

/** An answer as the text shows it; a yes/no one stays a boolean, for renderTemplate to word in the reader's language. */
const asText = (v: unknown): string | boolean => (Array.isArray(v) ? v.join(", ") : typeof v === "boolean" ? v : String(v));

/** Answers by question key, empty ones left out (they render as a dash). */
export function answersByKey(details: BookingDetails, responses?: BookingDetails["booking"]["responses"] | null): Record<string, string | boolean> {
  const values = responses ?? details.booking.responses;
  const out: Record<string, string | boolean> = {};
  for (const q of details.eventType.questions) if (values[q.key] !== undefined && values[q.key] !== "") out[q.key] = asText(values[q.key]);
  return out;
}

/** The name parts a recipient's own view overrides along with `attendeeName`. */
export const nameParts = (name: string, stored?: { firstName: string | null; lastName: string | null }): Pick<TemplateContext, "attendeeFirstName" | "attendeeLastName"> => {
  if (stored?.firstName && stored.lastName) return { attendeeFirstName: stored.firstName, attendeeLastName: stored.lastName };
  const { first, last } = splitName(name);
  return { attendeeFirstName: first, attendeeLastName: last };
};

/**
 * `{event_name}` for one reader: a booking's title with the app's own words in `locale` (the language
 * the text writes its times in), an owner's pattern as stored; a form's name as it is.
 */
export function eventNameFor(subject: StepSubject, locale: string): Partial<Pick<TemplateContext, "eventName">> {
  return subject.kind === "booking" ? { eventName: titleFor(subject.details.booking, locale) } : {};
}

export function templateContext(subject: StepSubject, appUrl: string): TemplateContext {
  if (subject.kind === "form") {
    const at = subject.response.createdAt.getTime();
    return {
      eventName: subject.form.name,
      hostName: "",
      attendeeName: "",
      attendeeEmail: formEmail(subject),
      ...nameParts(""),
      eventSlug: "",
      answersByKey: Object.fromEntries(
        subject.form.fields
          .filter((f) => subject.response.answers[f.key] !== undefined && subject.response.answers[f.key] !== "")
          .map((f) => [f.key, asText(subject.response.answers[f.key])]),
      ),
      start: at,
      end: at,
      location: null,
      // A submission has no booking: its mail and its texts show nothing for {booking_url}.
      bookingUrl: "",
      cancelUrl: "",
      rescheduleUrl: "",
      answers: subject.form.fields
        .filter((f) => subject.response.answers[f.key] !== undefined && subject.response.answers[f.key] !== "")
        .map((f) => {
          const v = subject.response.answers[f.key];
          return { label: f.label, value: Array.isArray(v) ? v.join(", ") : String(v) };
        }),
    };
  }
  const { details } = subject;
  const booker = details.attendees.find((a) => !a.isGuest) ?? details.attendees[0];
  return {
    eventName: details.booking.title,
    hostName: details.host.name,
    attendeeName: booker?.name ?? "",
    attendeeEmail: booker?.email ?? "",
    ...nameParts(booker?.name ?? "", booker),
    eventSlug: details.eventType.slug,
    answersByKey: answersByKey(details),
    start: details.booking.startAt.getTime(),
    end: details.booking.endAt.getTime(),
    location: details.booking.locationValue,
    bookingUrl: manageUrl(appUrl, details.booking.uid),
    cancelUrl: "",
    rescheduleUrl: "",
    answers: answerList(details),
  };
}
