import { describe, expect, it } from "vitest";
import { renderTemplate } from "./render";
import { translateServerText } from "@/lib/i18n/server-text";
import { bookingTitle } from "@/features/bookings/event-name";
import { isDefaultBody, knownDefaults } from "./server/defaults";
import {
  allowsTrigger,
  changeTrigger,
  DEFAULT_FORM_MESSAGE,
  DEFAULT_MESSAGES,
  defaultMessage,
  DEFAULT_REMINDER,
  FORM_TRIGGERS,
  scopeTriggers,
  TEMPLATE_VARIABLES,
  templateVariables,
  WORKFLOW_TRIGGERS,
  isFormTrigger,
  withTrigger,
} from "./schemas";

describe("templateVariables", () => {
  it.each(WORKFLOW_TRIGGERS.filter((t) => !isFormTrigger(t)))("%s: offers every variable, {end_time} too", (trigger) => {
    expect(templateVariables(trigger)).toEqual(TEMPLATE_VARIABLES);
  });

  it.each(FORM_TRIGGERS)("%s: only what a submission fills in: no end, host, booking, place or links", (trigger) => {
    expect(templateVariables(trigger)).toEqual(["{event_name}", "{attendee_email}", "{answer:<key>}", "{date}", "{time}", "{timezone}", "{answers}"]);
  });

  it("a form text saved with {end_time} still renders it as the submission's time", () => {
    const at = Date.parse("2026-10-05T10:00:00Z");
    const ctx = { eventName: "Intake", hostName: "", attendeeName: "", attendeeEmail: "", attendeeFirstName: "", attendeeLastName: "", eventSlug: "", answersByKey: {}, start: at, end: at, location: null, bookingUrl: "", cancelUrl: "", rescheduleUrl: "", answers: [] };
    expect(renderTemplate("{time}-{end_time}", ctx, { locale: "en", timeZone: "UTC", hour12: false })).toBe("10:00-10:00");
  });
});

describe("scopeTriggers", () => {
  it("an event type's workflow has no form to be submitted", () => {
    expect(scopeTriggers("event_type")).toEqual(WORKFLOW_TRIGGERS.filter((t) => !isFormTrigger(t)));
  });

  it("a team's workflow may use every trigger", () => {
    expect(scopeTriggers("team")).toEqual(WORKFLOW_TRIGGERS);
  });

  it("a routing form's workflow runs on its submissions only", () => {
    expect(scopeTriggers("routing_form")).toEqual(FORM_TRIGGERS);
  });

  it("is the list allowsTrigger accepts", () => {
    for (const scope of ["event_type", "team", "routing_form"] as const)
      expect(scopeTriggers(scope)).toEqual(WORKFLOW_TRIGGERS.filter((t) => allowsTrigger(scope, t)));
  });
});

describe("a form trigger's first text", () => {
  const english = (text: string) => text;
  const german = (text: string) => translateServerText(text, "de");
  const variables = (text: string) => text.match(/\{[^}]+\}/g) ?? [];
  const fresh = (translate: (text: string) => string) => ({ ...DEFAULT_REMINDER, subject: translate(DEFAULT_REMINDER.subject), body: translate(DEFAULT_REMINDER.body) });

  it.each(FORM_TRIGGERS)("%s: uses only variables a submission fills in, in English and German", (trigger) => {
    for (const translate of [english, german])
      for (const text of [DEFAULT_FORM_MESSAGE.subject, DEFAULT_FORM_MESSAGE.body])
        for (const variable of variables(translate(text))) expect(templateVariables(trigger)).toContain(variable);
  });

  it("is in German too, with the same variables", () => {
    for (const text of [DEFAULT_FORM_MESSAGE.subject, DEFAULT_FORM_MESSAGE.body]) {
      expect(german(text)).not.toBe(text);
      expect(variables(german(text)).sort()).toEqual(variables(text).sort());
    }
  });

  it.each([["English", english], ["German", german]] as const)("%s: When set to a form trigger swaps the reminder's text for the form's", (_, translate) => {
    for (const trigger of FORM_TRIGGERS) {
      const next = withTrigger(fresh(translate), trigger, translate);
      expect(next).toMatchObject({ trigger, subject: translate(DEFAULT_FORM_MESSAGE.subject), body: translate(DEFAULT_FORM_MESSAGE.body) });
    }
  });

  it("back to a booking trigger brings that trigger's text; between two form triggers it stays", () => {
    const form = withTrigger(fresh(german), "form_submitted", german);
    expect(withTrigger(form, "form_submitted_no_booking", german)).toEqual({ ...form, trigger: "form_submitted_no_booking" });
    expect(withTrigger(form, "before_start", german)).toEqual({ ...fresh(german), trigger: "before_start" });
    expect(withTrigger(form, "booking_created", german)).toMatchObject({ subject: german(defaultMessage("booking_created").subject), body: german(defaultMessage("booking_created").body) });
  });

  it("never touches a text the person edited: an edited subject or message stays as it is", () => {
    const edited = { ...fresh(english), body: "My own words {attendee_name}" };
    expect(withTrigger(edited, "form_submitted", english)).toMatchObject({ subject: DEFAULT_FORM_MESSAGE.subject, body: "My own words {attendee_name}" });
    const subject = { ...fresh(english), subject: "Reminder: {event_name} on {date}!" };
    expect(withTrigger(subject, "form_submitted", english)).toMatchObject({ subject: "Reminder: {event_name} on {date}!", body: DEFAULT_FORM_MESSAGE.body });
    const form = { ...withTrigger(fresh(english), "form_submitted", english), body: "Thanks {answers}" };
    expect(withTrigger(form, "before_start", english)).toMatchObject({ subject: DEFAULT_REMINDER.subject, body: "Thanks {answers}" });
  });

  it("counts a default in English or German as unedited, whatever the reader's language", () => {
    expect(withTrigger(fresh(english), "form_submitted", german)).toMatchObject({ subject: german(DEFAULT_FORM_MESSAGE.subject), body: german(DEFAULT_FORM_MESSAGE.body) });
    expect(withTrigger(fresh(german), "form_submitted", english, knownDefaults())).toMatchObject({ subject: DEFAULT_FORM_MESSAGE.subject, body: DEFAULT_FORM_MESSAGE.body });
  });

  it("keeps the other fields", () => {
    const start = { ...fresh(english), name: "Lead", recipient: "address" as const, address: "desk@example.com" };
    expect(withTrigger(start, "form_submitted", english)).toMatchObject({ name: "Lead", recipient: "address", address: "desk@example.com", offsetMinutes: start.offsetMinutes });
  });
});

describe("a booking trigger's first text", () => {
  const english = (text: string) => text;
  const german = (text: string) => translateServerText(text, "de");
  const variables = (text: string) => text.match(/\{[^}]+\}/g) ?? [];
  const fresh = (translate: (text: string) => string) => ({ ...DEFAULT_REMINDER, subject: translate(DEFAULT_REMINDER.subject), body: translate(DEFAULT_REMINDER.body) });
  const bookingTriggers = WORKFLOW_TRIGGERS.filter((t) => !isFormTrigger(t));
  const LINKS = ["{booking_url}", "{cancel_url}", "{reschedule_url}"];

  it("only 'Before the event starts' is a reminder", () => {
    expect(defaultMessage("before_start")).toMatchObject({ subject: DEFAULT_REMINDER.subject, body: DEFAULT_REMINDER.body });
    for (const trigger of bookingTriggers.filter((t) => t !== "before_start")) {
      const { subject, body } = defaultMessage(trigger);
      for (const text of [subject, body, german(subject), german(body)]) expect(text, trigger).not.toMatch(/remind|erinner/i);
    }
  });

  it.each(bookingTriggers)("%s: uses only variables the editor offers, in English and German", (trigger) => {
    const { subject, body } = defaultMessage(trigger);
    for (const translate of [english, german])
      for (const text of [subject, body]) for (const variable of variables(translate(text))) expect(templateVariables(trigger)).toContain(variable);
  });

  it.each(bookingTriggers)("%s: renders whole for a booking, in English and German", (trigger) => {
    const at = Date.parse("2026-10-05T10:00:00Z");
    const ctx = {
      eventName: "Intro", hostName: "Ada", attendeeName: "Bob Booker", attendeeEmail: "bob@example.com", attendeeFirstName: "Bob", attendeeLastName: "Booker",
      eventSlug: "intro", answersByKey: {}, start: at, end: at + 1_800_000, location: "Room 1", bookingUrl: "https://cal.example.com/booking/u1", cancelUrl: "", rescheduleUrl: "", answers: [],
    };
    for (const translate of [english, german])
      for (const text of [defaultMessage(trigger).subject, defaultMessage(trigger).body]) {
        const out = renderTemplate(translate(text), ctx, { locale: "en", timeZone: "UTC", hour12: false });
        expect(out).not.toMatch(/[{}—]/);
        expect(out).toContain("Intro");
      }
  });

  // {event_name} is the booking's own name, as calendars show it: by default "<event type> between <host> and <attendee>".
  it.each(bookingTriggers)("%s: names the host once in a sentence, also when the booking's name already does, in English and German", (trigger) => {
    const at = Date.parse("2026-10-05T10:00:00Z");
    const ctx = {
      eventName: "", hostName: "Hana Host", attendeeName: "Bob Booker", attendeeEmail: "bob@example.com", attendeeFirstName: "Bob", attendeeLastName: "Booker",
      eventSlug: "intro", answersByKey: {}, start: at, end: at + 1_800_000, location: "Room 1", bookingUrl: "https://cal.example.com/booking/u1", cancelUrl: "", rescheduleUrl: "", answers: [],
    };
    const titles = [bookingTitle(null, { event: "Intro call", host: "Hana Host", attendee: "Bob Booker", location: null }), bookingTitle("{event}", { event: "Intro call", host: "Hana Host", attendee: "Bob Booker", location: null })];
    for (const eventName of titles)
      for (const translate of [english, german])
        for (const text of [defaultMessage(trigger).subject, defaultMessage(trigger).body]) {
          const out = renderTemplate(translate(text), { ...ctx, eventName }, { locale: "en", timeZone: "UTC", hour12: false });
          for (const sentence of out.split(/\n|(?<=[.!?])\s+/)) expect(sentence.split("Hana Host").length - 1, sentence).toBeLessThanOrEqual(1);
        }
  });

  it.each(["before_start", "booking_created", "booking_rescheduled", "booking_reassigned", "booking_requested"] as const)(
    "%s: still names the host when the booking's name is only the event type's",
    (trigger) => {
      for (const translate of [english, german]) expect(translate(defaultMessage(trigger).body)).toContain("{host_name}");
    },
  );

  it.each(["booking_cancelled", "booking_rejected"] as const)("%s: has no link to a booking that is gone", (trigger) => {
    const { subject, body } = defaultMessage(trigger);
    for (const text of [subject, body, german(subject), german(body)]) for (const link of LINKS) expect(text).not.toContain(link);
  });

  it("each text is in German too, with the same variables, and shared where it is true for several triggers", () => {
    for (const { subject, body } of DEFAULT_MESSAGES)
      for (const text of [subject, body]) {
        expect(german(text)).not.toBe(text);
        expect(variables(german(text)).sort()).toEqual(variables(text).sort());
      }
    expect(new Set(DEFAULT_MESSAGES.map((m) => m.subject)).size).toBe(DEFAULT_MESSAGES.length);
    expect(DEFAULT_MESSAGES.length).toBeLessThan(WORKFLOW_TRIGGERS.length);
    for (const trigger of WORKFLOW_TRIGGERS) expect(DEFAULT_MESSAGES).toContain(defaultMessage(trigger));
  });

  it.each([["English", english], ["German", german]] as const)("%s: When swaps the reminder's untouched text for the trigger's own", (_, translate) => {
    for (const trigger of WORKFLOW_TRIGGERS) {
      const next = withTrigger(fresh(translate), trigger, translate);
      expect(next).toMatchObject({ trigger, subject: translate(defaultMessage(trigger).subject), body: translate(defaultMessage(trigger).body) });
    }
  });

  it("follows When from one booking trigger to the next, and back to the reminder", () => {
    let form = withTrigger(fresh(german), "booking_created", german);
    expect(form.subject).toBe(german(defaultMessage("booking_created").subject));
    form = withTrigger(form, "booking_cancelled", german);
    expect(form).toMatchObject({ subject: german(defaultMessage("booking_cancelled").subject), body: german(defaultMessage("booking_cancelled").body) });
    form = withTrigger(form, "form_submitted", german);
    expect(form.body).toBe(german(DEFAULT_FORM_MESSAGE.body));
    expect(withTrigger(form, "before_start", german)).toEqual({ ...fresh(german), trigger: "before_start" });
  });

  it("counts any trigger's default in English or German as unedited, also for an English reader", () => {
    const known = knownDefaults();
    for (const from of WORKFLOW_TRIGGERS)
      for (const translate of [english, german]) {
        const start = { ...DEFAULT_REMINDER, trigger: from, subject: translate(defaultMessage(from).subject), body: translate(defaultMessage(from).body) };
        expect(withTrigger(start, "booking_rescheduled", english, known), `${from} ${translate === german ? "de" : "en"}`).toMatchObject({
          subject: defaultMessage("booking_rescheduled").subject,
          body: defaultMessage("booking_rescheduled").body,
        });
      }
  });

  it("never touches a text the person edited", () => {
    const edited = { ...withTrigger(fresh(english), "booking_created", english), body: "See you soon, {attendee_name}" };
    expect(withTrigger(edited, "after_end", english, knownDefaults())).toMatchObject({ subject: defaultMessage("after_end").subject, body: "See you soon, {attendee_name}" });
    const subject = { ...fresh(english), subject: `${defaultMessage("booking_created").subject} ` };
    expect(withTrigger(subject, "booking_cancelled", english, knownDefaults()).subject).toBe(subject.subject);
  });
});

describe("knownDefaults", () => {
  it("holds every default in every language, subject and message apart", () => {
    const known = knownDefaults();
    for (const { subject, body } of DEFAULT_MESSAGES) {
      for (const lang of ["en", "de"] as const) {
        expect(known.subject).toContain(translateServerText(subject, lang));
        expect(known.body).toContain(translateServerText(body, lang));
      }
      expect(known.subject).not.toContain(body);
    }
  });
});

describe("isDefaultBody", () => {
  // The reminder every event type got from 1.0.0, and 0.54.4's confirmation, as saved then.
  const REMINDER = "Hi {attendee_name},\n\nThis is a reminder of {event_name} with {host_name} on {date} at {time} ({timezone}).\n\nLocation: {location}\nDetails: {booking_url}";
  const REMINDER_DE = "Guten Tag {attendee_name},\n\nhiermit erinnern wir Sie an {event_name} mit {host_name} am {date} um {time} ({timezone}).\n\nOrt: {location}\nDetails: {booking_url}";
  const CONFIRMED = "Hi {attendee_name},\n\n{event_name} with {host_name} on {date} at {time} ({timezone}) is confirmed.\n\nLocation: {location}\nDetails: {booking_url}";

  it("knows every message a workflow starts with today, in every language", () => {
    for (const { body } of DEFAULT_MESSAGES) for (const lang of ["en", "de"] as const) expect(isDefaultBody(translateServerText(body, lang))).toBe(true);
  });

  it("knows the messages saved by earlier versions, the 24-hour reminder above all", () => {
    for (const body of [REMINDER, REMINDER_DE, CONFIRMED]) expect(isDefaultBody(body)).toBe(true);
    expect(isDefaultBody(REMINDER.replace(/\n/g, "\r\n"))).toBe(true);
  });

  it("never counts a message the person changed", () => {
    expect(isDefaultBody(`${REMINDER}\nSee you!`)).toBe(false);
    expect(isDefaultBody(REMINDER.replace("Location", "Where"))).toBe(false);
    expect(isDefaultBody("Location: {location}")).toBe(false);
  });
});

describe("changeTrigger", () => {
  const english = (text: string) => text;
  const timed = ["before_start", "after_end"] as const;
  // A saved workflow on a trigger without an offset is stored with 0 (the form drops it).
  const savedConfirmed = { ...DEFAULT_REMINDER, trigger: "booking_created" as const, offsetMinutes: 0, subject: "Thanks {attendee_name}", body: "See you" };

  it.each(timed)("a saved workflow moved to %s starts at a new workflow's first offset, not 0, and keeps its words", (trigger) => {
    expect(changeTrigger(savedConfirmed, trigger, true, english)).toEqual({ ...savedConfirmed, trigger, offsetMinutes: DEFAULT_REMINDER.offsetMinutes });
  });

  it.each(timed)("an offset the person set stays when moving to %s", (trigger) => {
    const set = { ...savedConfirmed, trigger: "after_end" as const, offsetMinutes: 90 };
    expect(changeTrigger(set, trigger, true, english).offsetMinutes).toBe(90);
    expect(changeTrigger(set, trigger, false, english).offsetMinutes).toBe(90);
  });

  it("a saved workflow's subject and message never change, whatever When becomes", () => {
    const savedDefault = { ...DEFAULT_REMINDER, offsetMinutes: 0, trigger: "booking_created" as const, subject: defaultMessage("booking_created").subject, body: defaultMessage("booking_created").body };
    for (const trigger of WORKFLOW_TRIGGERS) expect(changeTrigger(savedDefault, trigger, true, english)).toMatchObject({ subject: savedDefault.subject, body: savedDefault.body, trigger });
  });

  it("a new workflow at 0 gets the first offset too, and its untouched text still follows When", () => {
    const fresh = { ...DEFAULT_REMINDER, trigger: "booking_created" as const, offsetMinutes: 0 };
    expect(changeTrigger(fresh, "after_end", false, english)).toMatchObject({ offsetMinutes: DEFAULT_REMINDER.offsetMinutes, subject: defaultMessage("after_end").subject });
  });
});
