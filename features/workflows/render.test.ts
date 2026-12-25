import { describe, expect, it } from "vitest";
import { renderSubject, renderTemplate, splitName, type TemplateContext } from "./render";
import { TEMPLATE_VARIABLES } from "./schemas";

const ctx: TemplateContext = {
  eventName: "Intro",
  hostName: "Ada",
  attendeeName: "Grace",
  attendeeEmail: "grace@x.test",
  start: Date.parse("2026-10-05T09:00:00Z"),
  end: Date.parse("2026-10-05T09:30:00Z"),
  location: null,
  bookingUrl: "https://cal.example.com/booking/U1",
  cancelUrl: "https://cal.example.com/booking/U1?token=t",
  rescheduleUrl: "",
  answers: [{ label: "Company", value: "ACME" }],
  attendeeFirstName: "Grace",
  attendeeLastName: "Hopper",
  eventSlug: "intro",
  answersByKey: { company: "ACME" },
};

describe("workflow templates (NTF-005)", () => {
  it("fills variables in the recipient's zone and clock", () => {
    const text = renderTemplate("{event_name} with {host_name} on {date} at {time}–{end_time} ({timezone}) {location}\n{answers}", ctx, {
      locale: "en-US",
      timeZone: "America/New_York",
      hour12: true,
    });
    expect(text).toBe("Intro with Ada on Monday, October 5, 2026 at 5:00 AM–5:30 AM (America/New_York) —\nCompany: ACME");
  });

  describe("a default text's fact line whose variable is empty", () => {
    const text = "Hi {attendee_name},\n\nIntro is confirmed.\n\nHost: {host_name}\nLocation: {location}\nDetails: {booking_url}\nAnswers: {answer:missing}";
    const prefs = { locale: "en", timeZone: "UTC", hour12: false };

    it("is left out: no 'Location: —' without a location", () => {
      expect(renderTemplate(text, ctx, prefs, { dropEmptyFacts: true })).toBe("Hi Grace,\n\nIntro is confirmed.\n\nHost: Ada\nDetails: https://cal.example.com/booking/U1");
      expect(renderTemplate(text, { ...ctx, location: "Room 1", bookingUrl: "" }, prefs, { dropEmptyFacts: true })).toBe("Hi Grace,\n\nIntro is confirmed.\n\nHost: Ada\nLocation: Room 1");
    });

    it("stays in a text the person wrote, as a dash", () => {
      expect(renderTemplate(text, ctx, prefs)).toContain("Location: —\n");
      expect(renderTemplate(text, ctx, prefs)).toContain("Answers: —");
    });

    it("leaves no blank paragraph behind when every fact is empty", () => {
      const none = { ...ctx, hostName: "", bookingUrl: "" };
      expect(renderTemplate(text, none, prefs, { dropEmptyFacts: true })).toBe("Hi Grace,\n\nIntro is confirmed.");
    });

    it("only a label and its one variable: other lines stay whole", () => {
      expect(renderTemplate("Where: {location} today\n{answers}\nAt {location}: {booking_url}", { ...ctx, answers: [] }, prefs, { dropEmptyFacts: true })).toBe("Where: — today\n—\nAt —: https://cal.example.com/booking/U1");
    });
  });

  it("fills cancel/reschedule links, or a dash when the recipient has none", () => {
    expect(renderTemplate("{cancel_url} {reschedule_url}", ctx, { locale: "en", timeZone: "UTC", hour12: false })).toBe("https://cal.example.com/booking/U1?token=t —");
  });

  it("leaves unknown placeholders and keeps subjects on one line", () => {
    expect(renderTemplate("{nope} {attendee_email}", ctx, { locale: "en", timeZone: "UTC", hour12: false })).toBe("{nope} grace@x.test");
    expect(renderTemplate("{constructor} {__proto__} {toString}", ctx, { locale: "en", timeZone: "UTC", hour12: false })).toBe("{constructor} {__proto__} {toString}");
    const evil = { ...ctx, attendeeName: "Bob\r\nBcc: x@evil.test" };
    expect(renderSubject("Hi {attendee_name}", evil, { locale: "en", timeZone: "UTC", hour12: false })).toBe("Hi Bob Bcc: x@evil.test");
  });

  it("splits the attendee name and fills the slug and answers by key", () => {
    const prefs = { locale: "en", timeZone: "UTC", hour12: false };
    expect(renderTemplate("{attendee_first_name}|{attendee_last_name}|{event_slug}|{answer:company}|{answer:size}", ctx, prefs)).toBe("Grace|Hopper|intro|ACME|—");
  });

  it("derives first and last name at the first whitespace", () => {
    expect(splitName("Ada Lovelace")).toEqual({ first: "Ada", last: "Lovelace" });
    expect(splitName("Ada  King Lovelace")).toEqual({ first: "Ada", last: "King Lovelace" });
    expect(splitName("Cher")).toEqual({ first: "Cher", last: "" });
    expect(splitName("")).toEqual({ first: "", last: "" });
  });

  it("lists every variable it can fill", () => {
    for (const v of ["{attendee_first_name}", "{attendee_last_name}", "{event_slug}", "{answer:<key>}"]) expect(TEMPLATE_VARIABLES).toContain(v);
  });
});

describe("yes/no answers in the reader's language (NTF-008)", () => {
  const answered: TemplateContext = {
    ...ctx,
    answers: [{ label: "Newsletter", value: "Yes", checked: true }, { label: "NDA", value: "No", checked: false }],
    answersByKey: { newsletter: true, nda: false, company: "ACME" },
  };
  const prefs = (locale: string) => ({ locale, timeZone: "Europe/Berlin", hour12: false });

  it("words {answers} and {answer:key} for a German reader", () => {
    expect(renderTemplate("{answers}\n{answer:newsletter} {answer:nda} {answer:company}", answered, prefs("de-DE"))).toBe("Newsletter: Ja\nNDA: Nein\nJa Nein ACME");
  });

  it("keeps Yes and No for an English reader, and one MeetPad doesn't speak", () => {
    expect(renderTemplate("{answers}\n{answer:newsletter}", answered, prefs("en-GB"))).toBe("Newsletter: Yes\nNDA: No\nYes");
    expect(renderTemplate("{answer:nda}", answered, prefs("tr"))).toBe("No");
  });

  it("a false answer is an answer, not an empty fact", () => {
    expect(renderTemplate("NDA: {answer:nda}", answered, prefs("de"), { dropEmptyFacts: true })).toBe("NDA: Nein");
  });
});

