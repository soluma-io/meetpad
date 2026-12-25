import { asc, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { attendee, smsOptOut, user, workflow, workflowStep } from "@/db/schema";
import { cancelByAttendee, createBooking } from "@/features/bookings/server/service";
import { createEventType, findPublicEventType, findPublicHost } from "@/features/event-types/server/service";
import { workflowInputSchema, type WorkflowInput } from "@/features/workflows/schemas";
import {
  createWorkflow,
  listTeamWorkflows,
  listWorkflows,
  saveWorkflowSteps,
  updateWorkflow,
  type WorkflowScope,
} from "@/features/workflows/server/service";
import { createSmsSendHandler } from "@/jobs/sms-send";
import { createWorkflowRunHandler } from "@/jobs/workflow-run";
import { createCipher } from "@/lib/crypto/encryption";
import type { SmsResult, SmsSender } from "@/lib/integrations/sms";
import { stableJobId } from "@/lib/jobs/job-id";
import type { EmailRequest } from "@/lib/jobs/queues";
import { resetDatabase, testDatabase } from "./helpers";
import { booker, code, form, MON, NOW, adminWorld } from "./team-fixtures";
import type { TeamActor } from "@/features/teams/server/access";

/** The person acting, as a signed-in session would carry them ("ada" is a server admin). */
const who = (id: string): TeamActor => ({ id, role: id === "ada" ? "admin" : "user" });

const { db, close } = testDatabase();
afterAll(close);

const cipher = createCipher({ current: Buffer.alloc(32, 7).toString("base64") });
const MIN = 60_000;
const START = MON("10:00");
const appUrl = "https://cal.example.com";

type Queued = { key: string; payload: Record<string, unknown>; options: { id: string; startAfter?: Date } };

/** An in-memory job queue that, like pg-boss, ignores an insert whose id exists. */
function harness(extra: { sms?: SmsSender | null } = {}) {
  const emails: EmailRequest[] = [];
  const queue = new Map<string, Queued>();
  const handler = createWorkflowRunHandler({
    db,
    appUrl,
    cipher,
    now: () => NOW,
    sms: extra.sms ?? null,
    enqueueEmail: async (email) => void emails.push(email),
    enqueueJob: (async (key: string, payload: Record<string, unknown>, options: { id: string; startAfter?: Date }) => {
      if (!queue.has(options.id)) queue.set(options.id, { key, payload, options });
    }) as never,
  });
  const jobs = (key: string) => [...queue.values()].filter((j) => j.key === key);
  const run = (id: string, payload: Record<string, unknown>) => handler([{ id, data: payload }]);
  return { emails, queue, jobs, run };
}

async function setup() {
  await adminWorld(db);
  const id = await createEventType(db, "ada", form(), { defaultReminder: true });
  const host = (await findPublicHost(db, "ada"))!;
  const eventType = (await findPublicEventType(db, host.id, "intro"))!;
  const created = await createBooking(db, { host, eventType, start: START, durationMin: 30, booker: booker(), guests: [], now: NOW });
  return { id, created };
}

const email = (subject: string, extra: Record<string, unknown> = {}) => ({ kind: "email" as const, recipient: "attendees" as const, address: null, subject, body: "Hello {attendee_name}", ...extra });
const input = (steps: unknown[], extra: Record<string, unknown> = {}): WorkflowInput =>
  workflowInputSchema.parse({ name: "Chain", trigger: "booking_created", offsetMinutes: 0, enabled: true, steps, ...extra });

const stepsOf = (workflowId: string) => db.select().from(workflowStep).where(eq(workflowStep.workflowId, workflowId)).orderBy(asc(workflowStep.position));
const eventScope = (id: string): WorkflowScope => ({ kind: "event_type", id });

describe("workflow steps (NTF-011)", () => {
  beforeEach(() => resetDatabase(db));

  it("the default reminder is one email step and sends the reminder as before", async () => {
    const { id, created } = await setup();
    const [reminder] = await listWorkflows(db, "ada", id);
    expect(reminder.steps).toHaveLength(1);
    expect(reminder.steps[0]).toMatchObject({ position: 0, kind: "email", config: { recipient: "attendees", address: null } });
    const h = harness();
    await h.run("job-1", { workflowId: reminder.id, position: 0, bookingId: created.booking.id, expectedStart: START });
    expect(h.emails).toHaveLength(1);
    expect(h.emails[0]).toMatchObject({ to: "b1@example.com", template: "workflow", props: { subject: expect.stringMatching(/^Reminder: Intro/), body: expect.stringContaining("Hi Booker 1") } });
    // A job queued before steps existed (no position) still runs the first step.
    const legacy = harness();
    await legacy.run("job-2", { workflowId: reminder.id, bookingId: created.booking.id, expectedStart: START });
    expect(legacy.emails).toHaveLength(1);
  });

  it("a three-step chain waits in its delay and stops when the booking is cancelled", async () => {
    const { id, created } = await setup();
    const wf = await createWorkflow(
      db,
      who("ada"),
      id,
      input([email("First"), { kind: "delay", minutes: 60 }, email("Second")]),
      cipher,
    );
    const [s0, s1, s2] = await stepsOf(wf);
    const h = harness();
    const base = { workflowId: wf, bookingId: created.booking.id, expectedStart: START };
    await h.run("job-0", { ...base, position: 0 });
    expect(h.emails.map((e) => (e as { props: { subject: string } }).props.subject)).toEqual(["First"]);
    const [next1] = h.jobs("workflowRun");
    expect(next1.payload).toMatchObject({ position: 1, stepId: s1.id });
    expect(next1.options.id).toBe(stableJobId("job-0:next:1"));
    expect(next1.options.startAfter).toBeUndefined();

    await h.run(next1.options.id, next1.payload);
    const next2 = h.jobs("workflowRun")[1];
    expect(next2.payload).toMatchObject({ position: 2, stepId: s2.id });
    expect(next2.options.startAfter?.getTime()).toBe(NOW + 60 * MIN);
    expect(s0.position).toBe(0);

    await cancelByAttendee(db, { uid: created.booking.uid, token: created.token, now: NOW });
    await h.run(next2.options.id, next2.payload);
    expect(h.emails).toHaveLength(1);
  });

  it("a filter that does not match stops the chain", async () => {
    const { id, created } = await setup();
    const wf = await createWorkflow(
      db,
      who("ada"),
      id,
      input([email("First"), { kind: "filter", match: "all", conditions: [{ field: "topic", operator: "equals", value: ["sales"] }] }, email("Second")]),
      cipher,
    );
    const h = harness();
    await h.run("job-0", { workflowId: wf, position: 0, bookingId: created.booking.id, expectedStart: START });
    const [filterJob] = h.jobs("workflowRun");
    await h.run(filterJob.options.id, filterJob.payload);
    expect(h.jobs("workflowRun")).toHaveLength(1);
    expect(h.emails).toHaveLength(1);
  });

  it("retrying the same job enqueues the next position once", async () => {
    const { id, created } = await setup();
    const wf = await createWorkflow(db, who("ada"), id, input([email("First"), email("Second")]), cipher);
    const h = harness();
    const payload = { workflowId: wf, position: 0, bookingId: created.booking.id, expectedStart: START };
    await h.run("job-0", payload);
    await h.run("job-0", payload);
    expect(h.jobs("workflowRun")).toHaveLength(1);
    // The email job id is stable too, so the mailer's queue drops the duplicate.
    expect(new Set(h.emails.map((e) => e.to)).size).toBe(1);
  });

  it("a chain waiting in a delay stops when its next step was replaced", async () => {
    const { id, created } = await setup();
    const wf = await createWorkflow(
      db,
      who("ada"),
      id,
      input([email("First"), { kind: "delay", minutes: 5 }, email("Second")]),
      cipher,
    );
    const h = harness();
    const base = { workflowId: wf, bookingId: created.booking.id, expectedStart: START };
    await h.run("job-0", { ...base, position: 0 });
    const [delayJob] = h.jobs("workflowRun");
    await h.run(delayJob.options.id, delayJob.payload);
    const lastJob = h.jobs("workflowRun")[1];
    // The host replaces the last step (no step id sent) while the chain waits.
    await saveWorkflowSteps(
      db,
      cipher,
      who("ada"),
      eventScope(id),
      wf,
      input([email("First"), { kind: "delay", minutes: 5 }, email("Replaced")]),
    );
    await h.run(lastJob.options.id, lastJob.payload);
    expect(h.emails).toHaveLength(1);
  });
});

describe("{event_name} in each reader's language", () => {
  beforeEach(() => resetDatabase(db));

  /** Mails a booking's title to the attendees, the host and a fixed address, in that order. */
  async function subjects(locales: { host: string; booker: string }, patch: Record<string, unknown> = {}) {
    await adminWorld(db);
    await db.update(user).set({ locale: locales.host }).where(eq(user.id, "ada"));
    const id = await createEventType(db, "ada", form(patch));
    const host = (await findPublicHost(db, "ada"))!;
    const eventType = (await findPublicEventType(db, host.id, "intro"))!;
    const created = await createBooking(db, { host, eventType, start: START, durationMin: 30, booker: { ...booker(), locale: locales.booker }, guests: [], now: NOW });
    const wf = await createWorkflow(
      db,
      who("ada"),
      id,
      input([email("{event_name}"), email("{event_name}", { recipient: "host" }), email("{event_name}", { recipient: "address", address: "desk@example.com" })]),
      cipher,
    );
    const h = harness();
    await h.run("job-0", { workflowId: wf, bookingId: created.booking.id, expectedStart: START, position: 0 });
    for (let i = 0; i < 2; i++) {
      const next = h.jobs("workflowRun")[i];
      await h.run(next.options.id, next.payload);
    }
    return { host: host.name, subjects: h.emails.map((e) => [e.to, (e.props as { subject: string }).subject]) };
  }

  it("a German booker reads the default title in German; the English host and a fixed address in English", async () => {
    const { host, subjects: sent } = await subjects({ host: "en", booker: "de-DE" });
    expect(sent).toEqual([
      ["b1@example.com", `Intro zwischen ${host} und Booker 1`],
      ["ada@example.com", `Intro between ${host} and Booker 1`],
      ["desk@example.com", `Intro between ${host} and Booker 1`],
    ]);
  });

  it("a German host and a fixed address read it in German; an English booker in English", async () => {
    const { host, subjects: sent } = await subjects({ host: "de", booker: "en" });
    expect(sent.map(([, subject]) => subject)).toEqual([`Intro between ${host} and Booker 1`, `Intro zwischen ${host} und Booker 1`, `Intro zwischen ${host} und Booker 1`]);
  });

  it("an owner's own pattern is the same for everyone", async () => {
    const { subjects: sent } = await subjects({ host: "de", booker: "de" }, { eventNameTemplate: "{event} / {attendee}" });
    expect(sent.map(([, subject]) => subject)).toEqual(["Intro / Booker 1", "Intro / Booker 1", "Intro / Booker 1"]);
  });
});

describe("sms steps (NTF-009, NTF-011)", () => {
  beforeEach(async () => {
    await resetDatabase(db);
    await db.delete(smsOptOut);
  });

  const sender = (result: SmsResult = { ok: true, providerId: "m1" }) => {
    const sent: { to: string; body: string }[] = [];
    const sms: SmsSender = { provider: "http", send: async (m) => (sent.push(m), result) };
    return { sent, sms };
  };
  const smsStep = { kind: "sms", recipient: "attendees", number: null, phoneQuestionKey: null, body: "Hi {attendee_name}" };

  async function queueSms(sms: SmsSender, phones: string[]) {
    const { id, created } = await setup();
    await db.update(attendee).set({ phone: phones[0] }).where(eq(attendee.bookingId, created.booking.id));
    const wf = await createWorkflow(db, who("ada"), id, input([smsStep]), cipher);
    const h = harness({ sms });
    await h.run("job-0", { workflowId: wf, position: 0, bookingId: created.booking.id, expectedStart: START });
    return h;
  }

  it("sends to the attendee's phone and skips an opted-out number", async () => {
    const { sent, sms } = sender();
    const h = await queueSms(sms, ["+14155550101"]);
    const [job] = h.jobs("smsSend");
    expect(job.payload.to).toBe("+14155550101");
    const send = createSmsSendHandler({ db, cipher, sms, now: () => NOW });
    await send([{ id: job.options.id, data: job.payload }]);
    expect(sent).toEqual([{ to: "+14155550101", body: "Hi Booker 1" }]);

    await db.insert(smsOptOut).values({ phone: "+14155550101", source: "inbound" });
    await send([{ id: "again", data: job.payload }]);
    expect(sent).toHaveLength(1);
    // The step itself no longer queues a message for an opted-out number.
    const again = harness({ sms });
    const [w] = await db.select().from(workflow);
    await again.run("job-9", { workflowId: w.id, position: 0, bookingId: (await db.select().from(attendee))[0].bookingId, expectedStart: START });
    expect(again.jobs("smsSend")).toEqual([]);
  });

  it("records an opt-out the provider reports", async () => {
    const { sms } = sender({ ok: false, permanent: true, optedOut: true, error: "21610" });
    const h = await queueSms(sms, ["+14155550102"]);
    const [job] = h.jobs("smsSend");
    await createSmsSendHandler({ db, cipher, sms, now: () => NOW })([{ id: job.options.id, data: job.payload }]);
    expect((await db.select().from(smsOptOut)).map((r) => [r.phone, r.source])).toEqual([["+14155550102", "provider"]]);
  });

  it("throws on a failure that is not permanent so the message is retried", async () => {
    const { sms } = sender({ ok: false, permanent: false, optedOut: false, error: "503" });
    const h = await queueSms(sms, ["+14155550103"]);
    const [job] = h.jobs("smsSend");
    await expect(createSmsSendHandler({ db, cipher, sms, now: () => NOW })([{ id: job.options.id, data: job.payload }])).rejects.toThrow(/503/);
  });

  it("drops the sixth message to one number in a day as capped", async () => {
    const { sent, sms } = sender();
    const send = createSmsSendHandler({ db, cipher, sms, now: () => NOW, perNumberDaily: 5 });
    const payload = { to: "+14155550104", sealedBody: cipher.encrypt("Hi") };
    for (let n = 0; n < 6; n++) await send([{ id: `m${n}`, data: payload }]);
    expect(sent).toHaveLength(5);
  });

  it("drops messages past the instance-wide daily limit", async () => {
    const { sent, sms } = sender();
    const send = createSmsSendHandler({ db, cipher, sms, now: () => NOW, dailyLimit: 2 });
    for (const to of ["+14155550105", "+14155550106", "+14155550107"]) await send([{ id: to, data: { to, sealedBody: cipher.encrypt("Hi") } }]);
    expect(sent).toHaveLength(2);
  });
});

describe("saving steps (NTF-011)", () => {
  beforeEach(() => resetDatabase(db));

  const withWebhook = () => input([email("Subject"), { kind: "webhook", url: "https://hooks.example.com/in" }]);

  it("editing an email step leaves the webhook step's id and secret alone", async () => {
    const { id } = await setup();
    const first = await saveWorkflowSteps(db, cipher, who("ada"), eventScope(id), null, withWebhook());
    expect(first.secrets).toHaveLength(1);
    expect(first.secrets[0]).toMatchObject({ position: 1, secret: expect.stringMatching(/^whsec_/) });
    const before = await stepsOf(first.id);

    const edited = input([email("New subject", { id: before[0].id }), { kind: "webhook", id: before[1].id, url: "https://hooks.example.com/other" }]);
    const second = await saveWorkflowSteps(db, cipher, who("ada"), eventScope(id), first.id, edited);
    expect(second.secrets).toEqual([]);
    const after = await stepsOf(first.id);
    expect(after.map((s) => s.id)).toEqual(before.map((s) => s.id));
    expect((after[1].config as { sealedSecret: string }).sealedSecret).toBe((before[1].config as { sealedSecret: string }).sealedSecret);
    expect(after[1].config).toMatchObject({ url: "https://hooks.example.com/other" });
    expect(after[0].config).toMatchObject({ subject: "New subject" });

    // Removing the webhook step and adding another gives a new secret.
    const swapped = await saveWorkflowSteps(
      db,
      cipher,
      who("ada"),
      eventScope(id),
      first.id,
      input([email("New subject", { id: before[0].id }), { kind: "webhook", url: "https://hooks.example.com/new" }]),
    );
    expect(swapped.secrets).toHaveLength(1);
    expect((await stepsOf(first.id))[1].id).not.toBe(before[1].id);
  });

  it("keeps the old single-email columns as a mirror of the first email step", async () => {
    const { id } = await setup();
    const saved = await saveWorkflowSteps(
      db,
      cipher,
      who("ada"),
      eventScope(id),
      null,
      input([email("Mirror me"), { kind: "delay", minutes: 5 }]),
    );
    const [row] = await db.select().from(workflow).where(eq(workflow.id, saved.id));
    expect(row).toMatchObject({ recipient: "attendees", subject: "Mirror me", body: "Hello {attendee_name}" });
  });

  it("a legacy form update edits the first email step and keeps the others", async () => {
    const { id } = await setup();
    const saved = await saveWorkflowSteps(db, cipher, who("ada"), eventScope(id), null, withWebhook());
    const before = await stepsOf(saved.id);
    await updateWorkflow(db, who("ada"), saved.id, {
      name: "Legacy edit",
      trigger: "booking_created",
      offsetMinutes: 0,
      recipient: "host",
      address: null,
      subject: "Legacy",
      body: "Body",
      enabled: true,
    });
    const after = await stepsOf(saved.id);
    expect(after.map((s) => s.id)).toEqual(before.map((s) => s.id));
    expect(after[0].config).toMatchObject({ recipient: "host", subject: "Legacy" });
    expect(after[1].config).toEqual(before[1].config);
  });

  it("lists never carry a sealed secret", async () => {
    const { id } = await setup();
    await saveWorkflowSteps(db, cipher, who("ada"), eventScope(id), null, withWebhook());
    const listed = await listWorkflows(db, "ada", id);
    expect(JSON.stringify(listed)).not.toContain("sealedSecret");
    expect(listed.flatMap((w) => w.steps).find((s) => s.kind === "webhook")?.config).toEqual({ url: "https://hooks.example.com/in" });
  });

  it("only the owner saves steps on an event type; team workflows need a manager, webhook steps an admin", async () => {
    const teamId = await adminWorld(db);
    const id = await createEventType(db, "ada", form(), { defaultReminder: true });
    expect(await code(saveWorkflowSteps(db, cipher, who("eve"), eventScope(id), null, withWebhook()))).toBe(
      "NOT_FOUND",
    );
    expect(
      await code(saveWorkflowSteps(db, cipher, who("cy"), { kind: "team", id: teamId }, null, input([email("x")]))),
    ).toBe("NOT_FOUND");
    expect(
      await code(saveWorkflowSteps(db, cipher, who("bob"), { kind: "team", id: teamId }, null, withWebhook())),
    ).toBe("FORBIDDEN");
    expect(
      await code(saveWorkflowSteps(db, cipher, who("bob"), { kind: "team", id: teamId }, null, input([email("x")]))),
    ).toBe("OK");
    expect(
      await code(saveWorkflowSteps(db, cipher, who("ada"), { kind: "team", id: teamId }, null, withWebhook())),
    ).toBe("OK");
    // A form trigger does not belong on an event type.
    expect(
      await code(
        saveWorkflowSteps(
          db,
          cipher,
          who("ada"),
          eventScope(id),
          null,
          input([email("x")], { trigger: "form_submitted" }),
        ),
      ),
    ).toBe("INVALID_SCOPE");
  });

  it("a new team gets its default reminder as one email step", async () => {
    const teamId = await adminWorld(db);
    const [reminder] = await listTeamWorkflows(db, who("ada"), teamId);
    expect(reminder).toMatchObject({ isDefault: true });
    expect(reminder.steps).toHaveLength(1);
    expect(reminder.steps[0]).toMatchObject({ kind: "email", position: 0 });
  });
});
