import { describe, expect, it } from "vitest";
import { renderTemplate } from "./render";
import { translateServerText } from "@/lib/i18n/server-text";
import {
  allowsTrigger,
  DEFAULT_FORM_MESSAGE,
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

  it("back to a booking trigger brings the reminder's text back; between two form triggers it stays", () => {
    const form = withTrigger(fresh(german), "form_submitted", german);
    expect(withTrigger(form, "form_submitted_no_booking", german)).toEqual({ ...form, trigger: "form_submitted_no_booking" });
    expect(withTrigger(form, "booking_created", german)).toEqual({ ...fresh(german), trigger: "booking_created" });
  });

  it("never touches a text the person edited: an edited subject or message stays as it is", () => {
    const edited = { ...fresh(english), body: "My own words {attendee_name}" };
    expect(withTrigger(edited, "form_submitted", english)).toMatchObject({ subject: DEFAULT_FORM_MESSAGE.subject, body: "My own words {attendee_name}" });
    const subject = { ...fresh(english), subject: "Reminder: {event_name} on {date}!" };
    expect(withTrigger(subject, "form_submitted", english)).toMatchObject({ subject: "Reminder: {event_name} on {date}!", body: DEFAULT_FORM_MESSAGE.body });
    const form = { ...withTrigger(fresh(english), "form_submitted", english), body: "Thanks {answers}" };
    expect(withTrigger(form, "before_start", english)).toMatchObject({ subject: DEFAULT_REMINDER.subject, body: "Thanks {answers}" });
  });

  it("leaves a text written in another language than the reader's alone", () => {
    expect(withTrigger(fresh(english), "form_submitted", german)).toMatchObject({ subject: DEFAULT_REMINDER.subject, body: DEFAULT_REMINDER.body });
  });

  it("keeps the other fields", () => {
    const start = { ...fresh(english), name: "Lead", recipient: "address" as const, address: "desk@example.com" };
    expect(withTrigger(start, "form_submitted", english)).toMatchObject({ name: "Lead", recipient: "address", address: "desk@example.com", offsetMinutes: start.offsetMinutes });
  });
});
