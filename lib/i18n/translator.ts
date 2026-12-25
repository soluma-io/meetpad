import { createTranslator } from "use-intl/core";
import type { Locale, Namespace } from "./config";
import { MESSAGES } from "./messages";
import { matchLocale } from "./resolve";

/** A translator for code outside React and Next (the pg-boss worker renders emails with it). */
export function translator(locale: Locale, namespace: Namespace) {
  return createTranslator({ locale, messages: MESSAGES[locale], namespace });
}

/** A yes/no answer (a checkbox question) in the reader's language; English for one MeetPad doesn't speak. */
export function yesNo(locale: string | null | undefined, value: boolean): string {
  return translator(matchLocale(locale) ?? "en", "bookings")(value ? "details.yes" : "details.no");
}
