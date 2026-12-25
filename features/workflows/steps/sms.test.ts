import { describe, expect, it } from "vitest";
import { createCipher } from "@/lib/crypto/encryption";
import type { WorkflowRow, WorkflowStepRow } from "../server/service";
import { runSmsStep } from "./sms";
import type { StepDeps, StepSubject } from "./types";

const cipher = createCipher({ current: Buffer.alloc(32, 3).toString("base64") });
const START = Date.parse("2026-10-05T10:00:00Z");

const attendee = (name: string, phone: string | null, responses: Record<string, string> | null = null) => ({ name, email: `${name}@example.com`, phone, isGuest: false, responses, locale: "en", timeZone: "UTC" });
const subject = {
  kind: "booking",
  details: {
    booking: { id: "b1", uid: "u1", title: "Intro", startAt: new Date(START), endAt: new Date(START + 1_800_000), locationValue: null, responses: { mobile: "+1 415 555 0102" } },
    attendees: [attendee("ann", "+14155550101"), attendee("bob", null)],
    eventType: { slug: "intro", questions: [], seatsPerSlot: null },
    host: { name: "Ada", email: "ada@example.com" },
    hosts: [],
  },
} as unknown as StepSubject;

const step = (config: unknown) => ({ id: "s1", workflowId: "w1", position: 0, kind: "sms", config }) as WorkflowStepRow;
const run = { jobId: "job-1", workflow: { id: "w1" } as WorkflowRow };
const noOptOuts = { select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }) };

function deps() {
  const jobs: { key: string; payload: { to: string; sealedBody: string }; id: string }[] = [];
  const d = {
    db: noOptOuts,
    appUrl: "https://cal.example.com",
    cipher,
    sms: { provider: "http", send: async () => ({ ok: true, providerId: "p" }) },
    enqueueJob: async (key: string, payload: { to: string; sealedBody: string }, options: { id: string }) => void jobs.push({ key, payload, id: options.id }),
  } as unknown as StepDeps;
  return { jobs, d };
}

describe("sms step (NTF-011)", () => {
  it("enqueues one smsSend job per recipient, with distinct stable ids", async () => {
    const { jobs, d } = deps();
    const config = { recipient: "attendees", number: null, phoneQuestionKey: "mobile", body: "Hi {attendee_name}" };
    expect(await runSmsStep(step(config), subject, run, d)).toEqual({ next: "now" });
    expect(jobs.map((j) => [j.key, j.payload.to])).toEqual([
      ["smsSend", "+14155550101"],
      ["smsSend", "+14155550102"],
    ]);
    expect(new Set(jobs.map((j) => j.id)).size).toBe(2);
  });

  it("running the step twice gives the same ids", async () => {
    const a = deps();
    const b = deps();
    const config = { recipient: "attendees", number: null, phoneQuestionKey: "mobile", body: "Hi" };
    await runSmsStep(step(config), subject, run, a.d);
    await runSmsStep(step(config), subject, run, b.d);
    expect(b.jobs.map((j) => j.id)).toEqual(a.jobs.map((j) => j.id));
  });

  it("sends nothing and continues when SMS is off", async () => {
    const { jobs, d } = deps();
    expect(await runSmsStep(step({ recipient: "number", number: "+14155550199", phoneQuestionKey: null, body: "x" }), subject, run, { ...d, sms: null })).toEqual({ next: "now" });
    expect(jobs).toEqual([]);
  });

  it("a fixed number reads the time as the host does, and {timezone} names that zone", async () => {
    const { jobs, d } = deps();
    const host = { name: "Ada", email: "ada@example.com", locale: "de", timeZone: "Pacific/Auckland", timeFormat: 24 };
    const at = { ...subject, details: { ...(subject as { details: object }).details, host } } as unknown as StepSubject;
    const config = { recipient: "number", number: "+14155550199", phoneQuestionKey: null, body: "{date} {time} {timezone}" };
    await runSmsStep(step(config), at, run, d);
    expect(jobs.map((j) => cipher.decrypt(j.payload.sealedBody))).toEqual(["Montag, 5. Oktober 2026 23:00 Pacific/Auckland"]);
  });

  it("the host's clock setting wins over their language's usual clock", async () => {
    const { jobs, d } = deps();
    const host = { name: "Ada", email: "ada@example.com", locale: "en", timeZone: "America/Los_Angeles", timeFormat: 24 };
    const at = { ...subject, details: { ...(subject as { details: object }).details, host } } as unknown as StepSubject;
    await runSmsStep(step({ recipient: "number", number: "+14155550199", phoneQuestionKey: null, body: "{time} {timezone}" }), at, run, d);
    expect(jobs.map((j) => cipher.decrypt(j.payload.sealedBody))).toEqual(["03:00 America/Los_Angeles"]);
  });

  it("a form's submitter reads the time as the form's owner does", async () => {
    const { jobs, d } = deps();
    const owner = [{ email: "ada@example.com", locale: "en", timeZone: "Pacific/Auckland", timeFormat: 12 }];
    // The owner lookup asks for a time zone; the opt-out lookup only for a phone, and finds none.
    const db = { select: (cols: object) => ({ from: () => ({ where: () => ({ limit: async () => ("timeZone" in cols ? owner : []) }) }) }) };
    const submitted = {
      kind: "form",
      form: { name: "Intake", ownerUserId: "ada", fields: [{ key: "phone", label: "Phone", type: "phone" }] },
      response: { answers: { phone: "+1 415 555 0191" }, createdAt: new Date(START) },
    } as unknown as StepSubject;
    await runSmsStep(step({ recipient: "attendees", number: null, phoneQuestionKey: null, body: "{time} {timezone}" }), submitted, run, { ...d, db: db as never });
    expect(jobs.map((j) => [j.payload.to, cipher.decrypt(j.payload.sealedBody)])).toEqual([["+14155550191", "11:00 PM Pacific/Auckland"]]);
  });

  it("a form's {booking_url} shows nothing, as in its mail: a submission has no booking", async () => {
    const { jobs, d } = deps();
    const owner = [{ email: "ada@example.com", locale: "en", timeZone: "UTC", timeFormat: 24 }];
    const db = { select: (cols: object) => ({ from: () => ({ where: () => ({ limit: async () => ("timeZone" in cols ? owner : []) }) }) }) };
    const submitted = {
      kind: "form",
      form: { name: "Intake", ownerUserId: "ada", fields: [{ key: "phone", label: "Phone", type: "phone" }] },
      response: { answers: { phone: "+1 415 555 0191" }, createdAt: new Date(START) },
    } as unknown as StepSubject;
    for (const config of [
      { recipient: "attendees", number: null, phoneQuestionKey: null, body: "[{booking_url}]" },
      { recipient: "number", number: "+14155550199", phoneQuestionKey: null, body: "[{booking_url}]" },
    ])
      await runSmsStep(step(config), submitted, run, { ...d, db: db as never });
    expect(jobs.map((j) => cipher.decrypt(j.payload.sealedBody))).toEqual(["[]", "[]"]);
  });
});

describe("sms step: {event_name} in the reader's language", () => {
  const worded = (hostLocale: string, attendeeLocale: string, booking: Record<string, unknown> = { title: "Intro between Ada and ann", wording: { title: { kind: "between", event: "Intro", host: "Ada", attendee: "ann" } } }) => {
    const s = subject as unknown as { details: { booking: object; attendees: object[] } };
    return {
      ...s,
      details: {
        ...s.details,
        booking: { ...s.details.booking, ...booking },
        host: { name: "Ada", email: "ada@example.com", locale: hostLocale, timeZone: "UTC", timeFormat: 24 },
        attendees: [{ ...attendee("ann", "+14155550101"), locale: attendeeLocale }],
      },
    } as unknown as StepSubject;
  };
  const texts = async (at: StepSubject, recipient: "attendees" | "number") => {
    const { jobs, d } = deps();
    await runSmsStep(step({ recipient, number: recipient === "number" ? "+14155550199" : null, phoneQuestionKey: null, body: "{event_name}" }), at, run, d);
    return jobs.map((j) => cipher.decrypt(j.payload.sealedBody));
  };

  it("a German attendee reads the default title in German; a fixed number as the English host does", async () => {
    expect(await texts(worded("en", "de-DE"), "attendees")).toEqual(["Intro zwischen Ada und ann"]);
    expect(await texts(worded("en", "de-DE"), "number")).toEqual(["Intro between Ada and ann"]);
  });

  it("an English attendee reads English; a fixed number as the German host does", async () => {
    expect(await texts(worded("de", "en"), "attendees")).toEqual(["Intro between Ada and ann"]);
    expect(await texts(worded("de", "en"), "number")).toEqual(["Intro zwischen Ada und ann"]);
  });

  it("an owner's own pattern is sent as stored", async () => {
    expect(await texts(worded("de", "de", { title: "Intro – ann", wording: null }), "attendees")).toEqual(["Intro – ann"]);
  });

  it("a form's {event_name} is still its name", async () => {
    const { jobs, d } = deps();
    const owner = [{ email: "ada@example.com", locale: "de", timeZone: "UTC", timeFormat: 24 }];
    const db = { select: (cols: object) => ({ from: () => ({ where: () => ({ limit: async () => ("timeZone" in cols ? owner : []) }) }) }) };
    const submitted = {
      kind: "form",
      form: { name: "Intake", ownerUserId: "ada", fields: [{ key: "phone", label: "Phone", type: "phone" }] },
      response: { answers: { phone: "+1 415 555 0191" }, createdAt: new Date(START) },
    } as unknown as StepSubject;
    await runSmsStep(step({ recipient: "number", number: "+14155550199", phoneQuestionKey: null, body: "{event_name}" }), submitted, run, { ...d, db: db as never });
    expect(jobs.map((j) => cipher.decrypt(j.payload.sealedBody))).toEqual(["Intake"]);
  });
});
