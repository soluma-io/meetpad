import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookingsT } from "@/features/bookings/event-name";
import { MESSAGES } from "@/lib/i18n/messages";
import { translator } from "@/lib/i18n/translator";
import { idle } from "@/lib/actions";
import { DEFAULT_EVENT_TYPE, type EventTypeFormInput } from "../schemas";
import { ConfirmationFields } from "./fields/booking";
import { sampleTitle } from "./preview";
import { type EditorConfig, EditorStateProvider } from "./state";

/**
 * A booking's default title is worded in each reader's language (EVT-017): the editor shows the
 * default in the editor's language and says so; an owner's own pattern is theirs, as typed.
 */

const CONFIG: EditorConfig = {
  team: false,
  isNew: false,
  profileUrl: "https://meet.example.com/mona",
  hostName: "Mona",
  schedules: [],
  calendars: [],
  connections: [],
  meetingServerName: null,
  paymentsAvailable: false,
  weekStart: 1,
  bookingTarget: null,
  captcha: false,
};
const FORM: EventTypeFormInput = { ...DEFAULT_EVENT_TYPE, title: "Site visit", slug: "site-visit" };

const fields = (locale: "en" | "de") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} timeZone="UTC" messages={MESSAGES[locale]}>
      <EditorStateProvider initial={FORM} calendarSettings={{ conflictCalendarIds: [], destinationCalendarId: null }} action={async () => idle} config={CONFIG}>
        <ConfirmationFields />
      </EditorStateProvider>
    </NextIntlClientProvider>,
  );

const words = (locale: "en" | "de") => translator(locale, "bookings") as unknown as BookingsT;
const values = { event: "Site visit", host: "Mona", attendee: "Alex", location: null };

describe("the calendar event's name in the editor", () => {
  it("shows the default pattern in the editor's language and says each reader gets their own", () => {
    const en = fields("en");
    expect(en).toContain("Variables: {event} {host} {attendee} {location}. Leave empty for &quot;{event} between {host} and {attendee}&quot;, in each reader&#x27;s language.");
    expect(en).toContain('placeholder="{event} between {host} and {attendee}"');
    const de = fields("de");
    expect(de).toContain("Variablen: {event} {host} {attendee} {location}. Leer lassen für „{event} zwischen {host} und {attendee}“, in der Sprache jedes Lesers.");
    expect(de).toContain('placeholder="{event} zwischen {host} und {attendee}"');
  });
});

describe("the confirmation preview's sample title", () => {
  it("is the default in the editor's language when there is no pattern", () => {
    expect(sampleTitle(FORM, values, words("en"))).toBe("Site visit between Mona and Alex");
    expect(sampleTitle(FORM, values, words("de"))).toBe("Site visit zwischen Mona und Alex");
    expect(sampleTitle({ ...FORM, seatsPerSlot: 5 }, values, words("de"))).toBe("Site visit mit Mona");
  });

  it("is the owner's own pattern as typed, in any language", () => {
    const own = { ...FORM, eventNameTemplate: "{event} · {attendee}" };
    expect(sampleTitle(own, values, words("en"))).toBe("Site visit · Alex");
    expect(sampleTitle(own, values, words("de"))).toBe("Site visit · Alex");
  });
});
