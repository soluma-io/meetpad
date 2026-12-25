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

/**
 * Messages earlier versions started a workflow with, as they were saved: the 24-hour reminder every
 * event type and team got up to 0.54.4, and 0.54.4's text for each trigger, in English and German.
 * A saved workflow keeps them word for word; they are listed so it is still known as the app's text.
 */
const EARLIER_BODIES: readonly string[] = [
  "Hi {attendee_name},\n\nThis is a reminder of {event_name} with {host_name} on {date} at {time} ({timezone}).\n\nLocation: {location}\nDetails: {booking_url}",
  "Hi {attendee_name},\n\n{event_name} with {host_name} on {date} at {time} ({timezone}) is confirmed.\n\nLocation: {location}\nDetails: {booking_url}",
  "Hi {attendee_name},\n\n{event_name} was updated. It is now with {host_name} on {date} at {time} ({timezone}).\n\nLocation: {location}\nDetails: {booking_url}",
  "Hi {attendee_name},\n\n{event_name} with {host_name} on {date} at {time} ({timezone}) was cancelled.",
  "Hi {attendee_name},\n\nThe request for {event_name} with {host_name} on {date} at {time} ({timezone}) was declined.",
  "Hi {attendee_name},\n\nThe request for {event_name} with {host_name} on {date} at {time} ({timezone}) was received. {host_name} will confirm or decline it.\n\nDetails: {booking_url}",
  "Hi {attendee_name},\n\nThis is a follow-up to {event_name} with {host_name} on {date} at {time} ({timezone}).",
  "Guten Tag {attendee_name},\n\nhiermit erinnern wir Sie an {event_name} mit {host_name} am {date} um {time} ({timezone}).\n\nOrt: {location}\nDetails: {booking_url}",
  "Guten Tag {attendee_name},\n\n{event_name} mit {host_name} am {date} um {time} ({timezone}) ist bestätigt.\n\nOrt: {location}\nDetails: {booking_url}",
  "Guten Tag {attendee_name},\n\n{event_name} wurde aktualisiert. Der Termin findet jetzt am {date} um {time} ({timezone}) mit {host_name} statt.\n\nOrt: {location}\nDetails: {booking_url}",
  "Guten Tag {attendee_name},\n\n{event_name} mit {host_name} am {date} um {time} ({timezone}) wurde abgesagt.",
  "Guten Tag {attendee_name},\n\ndie Anfrage zu {event_name} mit {host_name} am {date} um {time} ({timezone}) wurde abgelehnt.",
  "Guten Tag {attendee_name},\n\ndie Anfrage zu {event_name} mit {host_name} am {date} um {time} ({timezone}) ist eingegangen. {host_name} wird sie bestätigen oder ablehnen.\n\nDetails: {booking_url}",
  "Guten Tag {attendee_name},\n\nwir melden uns im Anschluss an {event_name} mit {host_name} am {date} um {time} ({timezone}).",
];

let defaultBodies: Set<string> | null = null;

/**
 * Whether a saved message is one the app wrote (now or in an earlier version, in any language),
 * not one the person wrote or changed. Line ends as a browser may send them count the same.
 */
export function isDefaultBody(body: string): boolean {
  defaultBodies ??= new Set([...knownDefaults().body, ...EARLIER_BODIES]);
  return defaultBodies.has(body.replace(/\r\n/g, "\n"));
}
