import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { booking, routingFormResponse, smsOptOut, user } from "@/db/schema";
import { createBooking } from "@/features/bookings/server/service";
import { createEventType, findPublicEventType, findPublicHost } from "@/features/event-types/server/service";
import { routingFormSchema } from "@/features/routing-forms/schemas";
import { createForm, submitResponse } from "@/features/routing-forms/server/service";
import { DEFAULT_FORM_MESSAGE, FORM_TRIGGERS, TEMPLATE_VARIABLES, WORKFLOW_TRIGGERS, isFormTrigger, isTimed, templateVariables, workflowInputSchema, type WorkflowTrigger } from "@/features/workflows/schemas";
import { createWorkflow, saveWorkflowSteps } from "@/features/workflows/server/service";
import { createWorkflowRunHandler, expectedStatus } from "@/jobs/workflow-run";
import { createCipher } from "@/lib/crypto/encryption";
import type { SmsSender } from "@/lib/integrations/sms";
import type { EmailRequest } from "@/lib/jobs/queues";
import type { TeamActor } from "@/features/teams/server/access";
import { resetDatabase, testDatabase } from "./helpers";
import { adminWorld, booker, form, MON, NOW } from "./team-fixtures";

/**
 * Workflow texts to a fixed target or a form submitter are written in the zone, language and clock
 * of the person behind the booking or the form (the host, the form's owner), the same for email
 * and SMS, and `{timezone}` names that zone.
 */

const { db, close } = testDatabase();
afterAll(close);

const who = (id: string): TeamActor => ({ id, role: id === "ada" ? "admin" : "user" });
const cipher = createCipher({ current: Buffer.alloc(32, 9).toString("base64") });
const START = MON("10:00");
const BODY = "{event_name}: {date} {time}-{end_time} {timezone}";
const sms: SmsSender = { provider: "http", send: async () => ({ ok: true, providerId: "m" }) };

/** 10:00 UTC on Monday 5 October 2026 is 23:00 the same day in Auckland and 12:00 in Berlin. */
const AUCKLAND = { timeZone: "Pacific/Auckland", locale: "en", timeFormat: 12 };
const BERLIN = { timeZone: "Europe/Berlin", locale: "de", timeFormat: 24 };

function harness() {
  const emails: EmailRequest[] = [];
  const queued: { key: string; payload: Record<string, unknown> }[] = [];
  let n = 0;
  const handler = createWorkflowRunHandler({
    db,
    appUrl: "https://cal.example.com",
    cipher,
    sms,
    now: () => NOW,
    enqueueEmail: async (email) => void emails.push(email),
    enqueueJob: (async (key: string, payload: Record<string, unknown>) => void queued.push({ key, payload })) as never,
  });
  const run = (payload: Record<string, unknown>) => handler([{ id: `job-${n++}`, data: payload }]);
  /** What each target reads: email bodies by address, SMS bodies by number. */
  const texts = (): Record<string, string> => ({
    ...Object.fromEntries(emails.map((e) => [e.to, (e.props as { body: string }).body])),
    ...Object.fromEntries(queued.filter((j) => j.key === "smsSend").map((j) => [j.payload.to as string, cipher.decrypt(j.payload.sealedBody as string)])),
  });
  return { run, texts };
}

const setPrefs = (id: string, p: typeof AUCKLAND) => db.update(user).set(p).where(eq(user.id, id));

beforeEach(async () => {
  await resetDatabase(db);
  await db.delete(smsOptOut);
  await adminWorld(db);
});

describe("booking workflow texts to a fixed address or number", () => {
  async function bookingTexts(trigger: WorkflowTrigger, body = BODY) {
    const id = await createEventType(db, "ada", form());
    const host = (await findPublicHost(db, "ada"))!;
    const eventType = (await findPublicEventType(db, host.id, "intro"))!;
    const created = await createBooking(db, { host, eventType, start: START, durationMin: 30, booker: booker(), guests: [], now: NOW });
    await db.update(booking).set({ status: expectedStatus(trigger) }).where(eq(booking.id, created.booking.id));
    const steps = [
      { kind: "email", recipient: "address", address: "desk@example.com", subject: "Booking", body },
      { kind: "sms", recipient: "number", number: "+14155550190", body },
    ];
    const input = workflowInputSchema.parse({ name: trigger, trigger, offsetMinutes: isTimed(trigger) ? 60 : 0, enabled: true, steps });
    const wf = await createWorkflow(db, who("ada"), id, input, cipher);
    const h = harness();
    // One run per step: the chain's next step is a queued job of its own.
    await h.run({ workflowId: wf, position: 0, bookingId: created.booking.id, expectedStart: START });
    await h.run({ workflowId: wf, position: 1, bookingId: created.booking.id, expectedStart: START });
    return h.texts();
  }

  it.each(WORKFLOW_TRIGGERS.filter((t) => !isFormTrigger(t)))("%s: the SMS is in the host's zone, language and clock, like the email", async (trigger) => {
    await setPrefs("ada", AUCKLAND);
    expect(await bookingTexts(trigger)).toEqual({
      "desk@example.com": "Intro between Ada and Booker 1: Monday, October 5, 2026 11:00 PM-11:30 PM Pacific/Auckland",
      "+14155550190": "Intro between Ada and Booker 1: Monday, October 5, 2026 11:00 PM-11:30 PM Pacific/Auckland",
    });
  });

  it("a host who reads German on a 24-hour clock gets both in German, 24-hour", async () => {
    await setPrefs("ada", BERLIN);
    expect(await bookingTexts("booking_created")).toEqual({
      // The app's own title too, as the host reads it.
      "desk@example.com": "Intro zwischen Ada und Booker 1: Montag, 5. Oktober 2026 12:00-12:30 Europe/Berlin",
      "+14155550190": "Intro zwischen Ada und Booker 1: Montag, 5. Oktober 2026 12:00-12:30 Europe/Berlin",
    });
  });

  it("a text a customer already wrote keeps its words and variables; only the time's zone, language and clock change", async () => {
    await setPrefs("ada", AUCKLAND);
    const reminder = "Reminder: {event_name} with {host_name} on {date} at {time} ({timezone}). Details: {booking_url}";
    const texts = await bookingTexts("booking_created", reminder);
    expect(texts["+14155550190"]).toMatch(/^Reminder: Intro between Ada and Booker 1 with Ada on Monday, October 5, 2026 at 11:00 PM \(Pacific\/Auckland\)\. Details: https:\/\/cal\.example\.com\/booking\//);
    expect(texts["+14155550190"].replace(/Details: .*$/, "")).toBe(texts["desk@example.com"].replace(/Details: .*$/, ""));
  });

  it("a fixed address and a fixed number get the read-only booking page: no token, no manage, cancel or reschedule link", async () => {
    const id = await createEventType(db, "ada", form());
    const host = (await findPublicHost(db, "ada"))!;
    const eventType = (await findPublicEventType(db, host.id, "intro"))!;
    const created = await createBooking(db, { host, eventType, start: START, durationMin: 30, booker: booker(), guests: [], now: NOW });
    // The booker's manage token is sealed on the booking, as a real booking's is: the workflow can read it.
    await db.update(booking).set({ manageTokenSealed: cipher.encrypt(created.token, created.booking.id) }).where(eq(booking.id, created.booking.id));
    const body = "Page {booking_url} Cancel {cancel_url} Reschedule {reschedule_url}";
    const steps = [
      { kind: "email", recipient: "address", address: "desk@example.com", subject: "Booking {booking_url}", body },
      { kind: "sms", recipient: "number", number: "+14155550190", body },
      { kind: "email", recipient: "attendees", subject: "Booking", body },
    ];
    const wf = await createWorkflow(db, who("ada"), id, workflowInputSchema.parse({ name: "Links", trigger: "booking_created", offsetMinutes: 0, enabled: true, steps }), cipher);
    const emails: EmailRequest[] = [];
    const queued: { key: string; payload: Record<string, unknown> }[] = [];
    const handler = createWorkflowRunHandler({ db, appUrl: "https://cal.example.com", cipher, sms, now: () => NOW, enqueueEmail: async (e) => void emails.push(e), enqueueJob: (async (key: string, payload: Record<string, unknown>) => void queued.push({ key, payload })) as never });
    for (const position of [0, 1, 2]) await handler([{ id: `job-${position}`, data: { workflowId: wf, position, bookingId: created.booking.id, expectedStart: START } }]);

    const page = `https://cal.example.com/booking/${created.booking.uid}`;
    const readOnly = `Page ${page} Cancel — Reschedule —`;
    const desk = emails.find((e) => e.to === "desk@example.com")!;
    const text = cipher.decrypt(queued.find((j) => j.key === "smsSend")!.payload.sealedBody as string);
    expect((desk.props as { body: string }).body).toBe(readOnly);
    expect(text).toBe(readOnly);
    // Nothing in the mail to the address, its subject, body or button, carries the token or a way to change the booking.
    const whole = JSON.stringify(desk);
    expect(whole).not.toContain(created.token);
    expect(whole).not.toMatch(/token=|reschedule=|\/bookings/);
    expect((desk.props as { subject: string; bookingUrl: string }).subject).toBe(`Booking ${page}`);
    expect((desk.props as { bookingUrl: string }).bookingUrl).toBe(page);
    expect(text).not.toContain(created.token);
    // The booker's own mail still carries their manage links: the token was there to leak.
    expect(JSON.stringify(emails.find((e) => e.to !== "desk@example.com"))).toContain(created.token);
  });
});

describe("routing form workflow texts", () => {
  const routingForm = () =>
    routingFormSchema.parse({
      name: "Intake",
      fields: [
        { key: "email", label: "Email", type: "email", required: true },
        { key: "phone", label: "Phone", type: "phone", required: false },
      ],
      rules: [],
      fallback: { kind: "message", message: "Thanks" },
    });

  async function formTexts(trigger: (typeof FORM_TRIGGERS)[number], submitter?: { timeZone?: unknown; locale?: unknown }, body = BODY) {
    const formId = await createForm(db, who("ada"), null, routingForm());
    const steps = [
      { kind: "email", recipient: "address", address: "desk@example.com", subject: "Lead", body },
      { kind: "email", recipient: "attendees", subject: "Thanks", body },
      { kind: "sms", recipient: "number", number: "+14155550190", body },
      { kind: "sms", recipient: "attendees", body },
    ];
    const saved = await saveWorkflowSteps(db, cipher, who("ada"), { kind: "routing_form", id: formId }, null, workflowInputSchema.parse({ name: trigger, trigger, offsetMinutes: 0, enabled: true, steps }));
    const deps = { enqueueWorkflow: (async () => {}) as never, enqueueJob: (async () => {}) as never, enqueueDelivery: async () => {}, now: () => NOW };
    const { responseId } = await submitResponse(db, formId, { email: "lead@example.com", phone: "+1 415 555 0191" }, deps, submitter);
    await db.update(routingFormResponse).set({ createdAt: new Date(START) }).where(eq(routingFormResponse.id, responseId));
    const h = harness();
    for (const position of [0, 1, 2, 3]) await h.run({ workflowId: saved.id, position, responseId });
    return h.texts();
  }

  /**
   * Every variable, each behind its own marker, through one real run to all four targets. The editor
   * offers one for a form trigger only when some text shows something of its own: not empty, not the
   * dash of a missing value, not a copy of `{time}` (a submission has no end). A text saved with any
   * other still renders as before.
   */
  it.each(FORM_TRIGGERS)("%s: the editor offers exactly the variables a submission fills in, for mail and for SMS", async (trigger) => {
    const sent = TEMPLATE_VARIABLES.map((v) => (v === "{answer:<key>}" ? "{answer:email}" : v));
    const texts = await formTexts(trigger, undefined, sent.map((v, i) => `#${i}#${v}`).join(""));
    expect(Object.keys(texts)).toHaveLength(4);
    /** What each variable rendered as, per target. */
    const parts = Object.values(texts).map((text) => Object.fromEntries(text.split(/#(\d+)#/).slice(1).reduce<[number, string][]>((out, v, i, all) => (i % 2 ? out : [...out, [Number(v), all[i + 1]]]), [])));
    const time = TEMPLATE_VARIABLES.indexOf("{time}");
    const held = TEMPLATE_VARIABLES.filter((variable, i) =>
      parts.some((p) => !["", "—"].includes(p[i]) && (i === time || p[i] !== p[time])),
    );
    expect(templateVariables(trigger)).toEqual(held);
  });

  it("{booking_url} shows nothing in every mail and text of a submission, as nothing was booked", async () => {
    const texts = await formTexts("form_submitted", undefined, "[{booking_url}]");
    expect(texts).toEqual({ "desk@example.com": "[]", "lead@example.com": "[]", "+14155550190": "[]", "+14155550191": "[]" });
  });

  it("the editor's first text for a form trigger leaves no gap in any mail or text", async () => {
    await setPrefs("ada", AUCKLAND);
    const line = "Hello,\n\nThese answers to Intake were sent on Monday, October 5, 2026 at 11:00 PM (Pacific/Auckland):\n\nEmail: lead@example.com\nPhone: +1 415 555 0191";
    expect(await formTexts("form_submitted_no_booking", undefined, DEFAULT_FORM_MESSAGE.body)).toEqual({
      "desk@example.com": line,
      "lead@example.com": line,
      "+14155550190": line,
      "+14155550191": line,
    });
  });

  it.each(FORM_TRIGGERS)("%s: with no zone or language of the submitter's, every text is in the form owner's", async (trigger) => {
    await setPrefs("ada", AUCKLAND);
    const line = "Intake: Monday, October 5, 2026 11:00 PM-11:00 PM Pacific/Auckland";
    expect(await formTexts(trigger)).toEqual({ "desk@example.com": line, "lead@example.com": line, "+14155550190": line, "+14155550191": line });
  });

  it("an owner who reads German gets German, 24-hour, in every text", async () => {
    await setPrefs("ada", BERLIN);
    const line = "Intake: Montag, 5. Oktober 2026 12:00-12:00 Europe/Berlin";
    expect(await formTexts("form_submitted")).toEqual({ "desk@example.com": line, "lead@example.com": line, "+14155550190": line, "+14155550191": line });
  });

  /** 10:00 UTC is 06:00 in New York (EDT). */
  it.each(FORM_TRIGGERS)("%s: the submitter reads their own zone and language; a fixed address or number keeps the owner's", async (trigger) => {
    await setPrefs("ada", AUCKLAND);
    const owner = "Intake: Monday, October 5, 2026 11:00 PM-11:00 PM Pacific/Auckland";
    const submitter = "Intake: Montag, 5. Oktober 2026 6:00-6:00 America/New_York";
    expect(await formTexts(trigger, { timeZone: "America/New_York", locale: "de-DE" })).toEqual({
      "desk@example.com": owner,
      "+14155550190": owner,
      "lead@example.com": submitter,
      "+14155550191": submitter,
    });
  });

  it("a submitter with a zone but no language gets their zone in the owner's language and clock", async () => {
    await setPrefs("ada", BERLIN);
    const texts = await formTexts("form_submitted", { timeZone: "America/New_York" });
    expect(texts["lead@example.com"]).toBe("Intake: Montag, 5. Oktober 2026 6:00-6:00 America/New_York");
    expect(texts["+14155550191"]).toBe(texts["lead@example.com"]);
    expect(texts["desk@example.com"]).toBe("Intake: Montag, 5. Oktober 2026 12:00-12:00 Europe/Berlin");
  });

  it("a submitter with a language but no zone gets the owner's zone in their language and its clock", async () => {
    await setPrefs("ada", BERLIN);
    const texts = await formTexts("form_submitted", { locale: "en-US" });
    expect(texts["lead@example.com"]).toBe("Intake: Monday, October 5, 2026 12:00 PM-12:00 PM Europe/Berlin");
    expect(texts["desk@example.com"]).toBe("Intake: Montag, 5. Oktober 2026 12:00-12:00 Europe/Berlin");
  });

  it("an invalid zone or language the page sent falls back to the owner's", async () => {
    await setPrefs("ada", AUCKLAND);
    const line = "Intake: Monday, October 5, 2026 11:00 PM-11:00 PM Pacific/Auckland";
    expect(await formTexts("form_submitted", { timeZone: "Mars/Olympus", locale: "not a tag!" })).toEqual({ "desk@example.com": line, "lead@example.com": line, "+14155550190": line, "+14155550191": line });
  });
});
