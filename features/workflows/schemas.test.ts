import { describe, expect, it } from "vitest";
import { renderTemplate } from "./render";
import { allowsTrigger, FORM_TRIGGERS, scopeTriggers, TEMPLATE_VARIABLES, templateVariables, WORKFLOW_TRIGGERS, isFormTrigger } from "./schemas";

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
