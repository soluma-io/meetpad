import { SUPPORTED_LOCALES } from "@/lib/i18n/config";
import { translateServerText } from "@/lib/i18n/server-text";
import { DEFAULT_MESSAGES, type KnownDefaults } from "../schemas";

/**
 * Every subject and message a new workflow may start with, in every language. The sheet counts a
 * text found here as untouched, so When still swaps it, whichever language it was written in.
 */
export function knownDefaults(): KnownDefaults {
  const all = (field: "subject" | "body") => [...new Set(SUPPORTED_LOCALES.flatMap((locale) => DEFAULT_MESSAGES.map((m) => translateServerText(m[field], locale))))];
  return { subject: all("subject"), body: all("body") };
}
