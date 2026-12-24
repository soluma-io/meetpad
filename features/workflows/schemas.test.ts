import { describe, expect, it } from "vitest";
import { renderTemplate } from "./render";
import { FORM_TRIGGERS, TEMPLATE_VARIABLES, templateVariables, WORKFLOW_TRIGGERS, isFormTrigger } from "./schemas";

describe("templateVariables", () => {
  it.each(WORKFLOW_TRIGGERS.filter((t) => !isFormTrigger(t)))("%s: offers every variable, {end_time} too", (trigger) => {
    expect(templateVariables(trigger)).toEqual(TEMPLATE_VARIABLES);
  });

  it.each(FORM_TRIGGERS)("%s: a submission has no end, so {end_time} is not offered", (trigger) => {
    expect(templateVariables(trigger)).not.toContain("{end_time}");
    expect(templateVariables(trigger)).toEqual(TEMPLATE_VARIABLES.filter((v) => v !== "{end_time}"));
  });

  it("a form text saved with {end_time} still renders it as the submission's time", () => {
    const at = Date.parse("2026-10-05T10:00:00Z");
    const ctx = { eventName: "Intake", hostName: "", attendeeName: "", attendeeEmail: "", attendeeFirstName: "", attendeeLastName: "", eventSlug: "", answersByKey: {}, start: at, end: at, location: null, bookingUrl: "", cancelUrl: "", rescheduleUrl: "", answers: [] };
    expect(renderTemplate("{time}-{end_time}", ctx, { locale: "en", timeZone: "UTC", hour12: false })).toBe("10:00-10:00");
  });
});
