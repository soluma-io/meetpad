import { describe, expect, it } from "vitest";
import { renderEmail } from "@/lib/email/templates";
import { emailContent, type EmailRequest } from "@/lib/jobs/queues";
import type { WorkflowRow, WorkflowStepRow } from "../server/service";
import { translateServerText } from "@/lib/i18n/server-text";
import { defaultMessage } from "../schemas";
import { runEmailStep } from "./email";
import type { StepDeps, StepSubject } from "./types";

const START = Date.parse("2026-10-05T10:00:00Z");

const person = (id: string, name: string, isGuest = false) => ({ id, name, email: `${name}@example.com`, isGuest, firstName: null, lastName: null, responses: null, notes: null, locale: "en", timeZone: "UTC" });
const host = { id: "h1", name: "Ada", email: "ada@example.com", locale: "en", timeZone: "UTC", timeFormat: 24 };

const subject = (eventType: Record<string, unknown> = {}) =>
  ({
    kind: "booking",
    details: {
      booking: {
        id: "b1",
        uid: "u1",
        icalUid: "ical1",
        sequence: 0,
        title: "Intro",
        status: "accepted",
        startAt: new Date(START),
        endAt: new Date(START + 1_800_000),
        locationValue: null,
        notes: "Please call my mobile",
        responses: {},
        manageTokenSealed: null,
      },
      attendees: [person("a1", "grace"), person("a2", "guest", true)],
      eventType: { slug: "intro", questions: [], seatsPerSlot: null, seatsShowAttendees: false, hideOrganizerEmail: false, ...eventType },
      host,
      hosts: [host],
    },
  }) as unknown as StepSubject;

const step = (config: unknown) => ({ id: "s1", workflowId: "w1", position: 0, kind: "email", config }) as WorkflowStepRow;
const run = { jobId: "job-1", workflow: { id: "w1" } as WorkflowRow };

async function send(recipient: "attendees" | "host", eventType: Record<string, unknown> = {}, attachIcs = false, body = "See you"): Promise<EmailRequest[]> {
  const sent: EmailRequest[] = [];
  const deps = { db: {}, appUrl: "https://cal.example.com", now: () => START, enqueueEmail: async (email: EmailRequest) => void sent.push(email) } as unknown as StepDeps;
  await runEmailStep(step({ recipient, address: null, subject: "Reminder", body, attachIcs }), subject(eventType), run, deps);
  return sent;
}

const replyTos = (emails: EmailRequest[]) => Object.fromEntries(emails.map((e) => [e.to, e.replyTo ?? null]));

describe("email step Reply-To", () => {
  it("attendee mail replies to the host by default", async () => {
    expect(replyTos(await send("attendees"))).toEqual({ "grace@example.com": "ada@example.com", "guest@example.com": "ada@example.com" });
  });

  it("attendee mail replies to the event type's reply-to address when set", async () => {
    expect(replyTos(await send("attendees", { replyToEmail: "team@example.com" }))).toEqual({ "grace@example.com": "team@example.com", "guest@example.com": "team@example.com" });
  });

  it("the reply-to address applies even when the organizer's address is hidden", async () => {
    expect(replyTos(await send("attendees", { hideOrganizerEmail: true }))).toEqual({ "grace@example.com": null, "guest@example.com": null });
    expect(replyTos(await send("attendees", { hideOrganizerEmail: true, replyToEmail: "team@example.com" }))).toEqual({ "grace@example.com": "team@example.com", "guest@example.com": "team@example.com" });
  });

  it("host mail still replies to the booker", async () => {
    expect(replyTos(await send("host", { replyToEmail: "team@example.com" }))).toEqual({ "ada@example.com": "grace@example.com" });
  });
});

describe("email step invitation", () => {
  const ics = (emails: EmailRequest[]) => ((emails[0].props as { ics?: { content: string } }).ics?.content ?? "").replace(/\r\n[ \t]/g, "");

  it("carries the booker's notes, unless the event type hides them from calendars", async () => {
    expect(ics(await send("attendees", {}, true))).toContain("DESCRIPTION:Please call my mobile");
    const hidden = ics(await send("attendees", { hideCalendarNotes: true }, true));
    expect(hidden).toContain("BEGIN:VEVENT");
    expect(hidden).not.toContain("DESCRIPTION");
    expect(hidden).not.toContain("mobile");
  });
});

describe("email step without a location", () => {
  const body = (emails: EmailRequest[]) => (emails[0].props as { body: string }).body;
  const REMINDER = "Hi {attendee_name},\n\nThis is a reminder of {event_name} with {host_name} on {date} at {time} ({timezone}).\n\nLocation: {location}\nDetails: {booking_url}";

  it("leaves the default text's Location line out, also in the reminder saved by an earlier version", async () => {
    for (const text of [REMINDER, defaultMessage("booking_created").body, translateServerText(defaultMessage("booking_created").body, "de")]) {
      const out = body(await send("attendees", {}, false, text));
      expect(out).not.toMatch(/Location|Ort:|—/);
      expect(out).toContain("Details: https://cal.example.com/booking/u1");
    }
  });

  it("keeps a text the person wrote as it is, with its dash", async () => {
    expect(body(await send("attendees", {}, false, `${REMINDER}\nSee you!`))).toContain("Location: —\n");
  });
});

describe("email step in the reader's language (NTF-008)", () => {
  it("the button speaks the attendee's language, not the instance's", async () => {
    const german = { ...subject(), details: { ...(subject() as { details: object }).details } } as unknown as { details: { attendees: { locale: string }[] } };
    german.details.attendees = german.details.attendees.map((a) => ({ ...a, locale: "de-DE" }));
    const sent: EmailRequest[] = [];
    const deps = { db: {}, appUrl: "https://cal.example.com", now: () => START, enqueueEmail: async (email: EmailRequest) => void sent.push(email) } as unknown as StepDeps;
    await runEmailStep(step({ recipient: "attendees", address: null, subject: "Reminder", body: "See you", attachIcs: false }), german as unknown as StepSubject, run, deps);
    expect(sent.map((e) => (e.props as { locale?: string }).locale)).toEqual(["de-DE", "de-DE"]);
    const mail = await renderEmail(emailContent.parse(sent[0]), undefined, { locale: "en" });
    expect(mail.text).toContain("Buchung ansehen");
  });

  it("the host's mail carries the host's language", async () => {
    expect((await send("host")).map((e) => (e.props as { locale?: string }).locale)).toEqual(["en"]);
  });

  it("a fixed address has no language of its own here: the worker finds its account's, or the instance's", async () => {
    const sent: EmailRequest[] = [];
    const deps = { db: {}, appUrl: "https://cal.example.com", now: () => START, enqueueEmail: async (email: EmailRequest) => void sent.push(email) } as unknown as StepDeps;
    await runEmailStep(step({ recipient: "address", address: "desk@example.com", subject: "Reminder", body: "See you", attachIcs: false }), subject(), run, deps);
    expect(sent).toHaveLength(1);
    expect((sent[0].props as { locale?: string }).locale).toBeUndefined();
  });
});


describe("email step: {event_name} and the invitation in the reader's language", () => {
  const MADE = { kind: "between", event: "Intro", host: "Ada", attendee: "grace" };
  const worded = (hostLocale: string, attendeeLocale: string, booking: Record<string, unknown> = { title: "Intro between Ada and grace", wording: { title: MADE } }) => {
    const s = subject() as unknown as { details: { booking: object; host: object; hosts: object[]; attendees: { locale: string }[] } };
    const h = { ...host, locale: hostLocale };
    return {
      ...s,
      details: { ...s.details, booking: { ...s.details.booking, ...booking }, host: h, hosts: [h], attendees: s.details.attendees.map((a) => ({ ...a, locale: attendeeLocale })) },
    } as unknown as StepSubject;
  };
  async function sendTo(recipient: "attendees" | "host" | "address", at: StepSubject): Promise<EmailRequest[]> {
    const sent: EmailRequest[] = [];
    const deps = { db: {}, appUrl: "https://cal.example.com", now: () => START, enqueueEmail: async (email: EmailRequest) => void sent.push(email) } as unknown as StepDeps;
    await runEmailStep(step({ recipient, address: recipient === "address" ? "desk@example.com" : null, subject: "About {event_name}", body: "{event_name}", attachIcs: true }), at, run, deps);
    return sent;
  }
  const subjectOf = (e: EmailRequest) => (e.props as { subject: string }).subject;
  const summary = (e: EmailRequest) => ((e.props as { ics?: { content: string } }).ics?.content ?? "").replace(/\r\n[ \t]/g, "").match(/^SUMMARY:(.*)$/m)?.[1];

  it("a German host reads it in German, the English attendees in English", async () => {
    const at = worded("de", "en");
    const [host] = await sendTo("host", at);
    expect(subjectOf(host)).toBe("About Intro zwischen Ada und grace");
    expect(summary(host)).toBe("Intro zwischen Ada und grace");
    const attendees = await sendTo("attendees", at);
    expect(attendees.map(subjectOf)).toEqual(["About Intro between Ada and grace", "About Intro between Ada and grace"]);
    expect(attendees.map(summary)).toEqual(["Intro between Ada and grace", "Intro between Ada and grace"]);
  });

  it("an English host, German attendees: the other way round", async () => {
    const at = worded("en", "de-DE");
    expect(subjectOf((await sendTo("host", at))[0])).toBe("About Intro between Ada and grace");
    const attendees = await sendTo("attendees", at);
    expect(attendees.map((e) => (e.props as { body: string }).body)).toEqual(["Intro zwischen Ada und grace", "Intro zwischen Ada und grace"]);
    expect(summary(attendees[0])).toBe("Intro zwischen Ada und grace");
  });

  it("a fixed address reads it as it reads the times: as the host does", async () => {
    expect(subjectOf((await sendTo("address", worded("de", "en")))[0])).toBe("About Intro zwischen Ada und grace");
  });

  it("an owner's own pattern is the same for everyone", async () => {
    const at = worded("de", "de", { title: "Intro – grace", wording: null });
    for (const e of [...(await sendTo("host", at)), ...(await sendTo("attendees", at))]) {
      expect(subjectOf(e)).toBe("About Intro – grace");
      expect(summary(e)).toBe("Intro – grace");
    }
  });
});
