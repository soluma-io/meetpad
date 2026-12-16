import { z } from "zod";

/**
 * Custom request headers on a webhook subscription (API-014). Pure validation; the values are
 * stored sealed (`server/options.ts`) because they are usually API keys.
 */

export const MAX_CUSTOM_HEADERS = 10;
export const MAX_HEADER_VALUE_LENGTH = 1024;

/** Names the sender owns or that undici rejects or mishandles (hop-by-hop and framing headers). */
const REFUSED_NAMES: ReadonlySet<string> = new Set([
  "host",
  "content-length",
  "content-type",
  "transfer-encoding",
  "connection",
  "user-agent",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
  "expect",
]);

/** Refusal reason for a header name, or null when it is allowed. */
export function refusedHeaderName(name: string): string | null {
  const lower = name.toLowerCase();
  if (REFUSED_NAMES.has(lower) || lower.startsWith("proxy-")) return `${name} is set by MeetPad or the HTTP client and cannot be overridden`;
  if (lower.startsWith("x-meetpad-") || lower.startsWith("x-opencalendar-")) return "Headers starting with X-Meetpad- or X-OpenCalendar- are reserved for the signature";
  return null;
}

const nameSchema = z
  .string()
  .regex(/^[A-Za-z0-9-]{1,64}$/, "Use 1 to 64 letters, digits or hyphens")
  .superRefine((name, ctx) => {
    const reason = refusedHeaderName(name);
    if (reason) ctx.addIssue({ code: "custom", message: reason });
  });

const valueSchema = z
  .string()
  .max(MAX_HEADER_VALUE_LENGTH, `Use at most ${MAX_HEADER_VALUE_LENGTH} characters`)
  // eslint-disable-next-line no-control-regex -- NUL, CR and LF must never reach the wire
  .refine((v) => !/[\r\n\0]/.test(v), "A header value cannot contain line breaks");

export const customHeadersSchema = z
  .record(nameSchema, valueSchema)
  .refine((h) => Object.keys(h).length <= MAX_CUSTOM_HEADERS, `Use at most ${MAX_CUSTOM_HEADERS} headers`)
  .refine((h) => new Set(Object.keys(h).map((k) => k.toLowerCase())).size === Object.keys(h).length, "Each header name can only appear once");

export type CustomHeaders = z.infer<typeof customHeadersSchema>;
