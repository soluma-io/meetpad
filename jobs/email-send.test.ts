import { describe, expect, it, vi } from "vitest";
import { createCipher } from "@/lib/crypto/encryption";
import type { Mailer, OutgoingEmail } from "@/lib/email/transport";
import { emailJobPayload, openEmail, QUEUES, sealEmail } from "@/lib/jobs/queues";
import { DEFAULT_EMAIL_BRANDING } from "@/features/instance/email-branding";
import { createEmailSendHandler } from "./email-send";

const cipher = createCipher({ current: Buffer.alloc(32, 4).toString("base64") });
const job = (data: unknown, id = "job-1", metadata: { retryCount?: number; retryLimit?: number } = {}) => ({ id, data, ...metadata }) as never;
const magic = (url = "https://x.test/m?token=secret-token") =>
  sealEmail(cipher, { to: "a@b.test", template: "magic-link", props: { url } });

describe("sealEmail / openEmail", () => {
  it("round-trips the request and hides the props", () => {
    const sealed = magic();
    expect(emailJobPayload.parse(sealed)).toEqual(sealed);
    expect(JSON.stringify(sealed)).not.toContain("secret-token");
    expect(openEmail(cipher, sealed)).toEqual({
      to: "a@b.test",
      template: "magic-link",
      props: { url: "https://x.test/m?token=secret-token" },
    });
  });

  it("keeps Reply-To beside the recipient, and leaves it out when unset (Soluma)", () => {
    const sealed = sealEmail(cipher, { to: "a@b.test", replyTo: "host@b.test", template: "magic-link", props: { url: "https://x.test/m" } });
    expect(sealed.replyTo).toBe("host@b.test");
    expect(openEmail(cipher, sealed)).toMatchObject({ to: "a@b.test", replyTo: "host@b.test" });
    expect("replyTo" in magic()).toBe(false);
    expect("replyTo" in openEmail(cipher, magic())).toBe(false);
    expect(() => sealEmail(cipher, { to: "a@b.test", replyTo: "not an address", template: "magic-link", props: { url: "https://x" } })).toThrow();
  });

  it("rejects invalid recipients and content before sealing", () => {
    expect(() => sealEmail(cipher, { to: "nope", template: "magic-link", props: { url: "https://x" } })).toThrow();
    expect(() => sealEmail(cipher, { to: "a@b.test", template: "magic-link", props: { url: "not a url" } })).toThrow();
    expect(() =>
      sealEmail(cipher, { to: "a@b.test", template: "verify-email", props: { name: "x".repeat(201), url: "https://x" } }),
    ).toThrow();
  });

  it("refuses payloads whose template does not match the sealed props", () => {
    const sealed = magic();
    expect(() => openEmail(cipher, { ...sealed, template: "verify-email" })).toThrow();
  });

  it("refuses payloads sealed with another key", () => {
    const other = createCipher({ current: Buffer.alloc(32, 8).toString("base64") });
    expect(() => openEmail(other, magic())).toThrow();
  });
});

describe("createEmailSendHandler", () => {
  it("opens, renders and sends each job with the configured sender", async () => {
    const sent: OutgoingEmail[] = [];
    const mailer: Mailer = { send: async (m) => void sent.push(m) };
    const handler = createEmailSendHandler({ mailer, from: "MeetPad <no-reply@x.test>", cipher });

    await handler([job(magic("https://x.test/m"))]);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "a@b.test", from: "MeetPad <no-reply@x.test>" });
    expect(sent[0].html).toContain("https://x.test/m");
  });

  it("passes Reply-To to the mailer only when the job has one (Soluma)", async () => {
    const sent: OutgoingEmail[] = [];
    const mailer: Mailer = { send: async (m) => void sent.push(m) };
    const handler = createEmailSendHandler({ mailer, from: "Soluma Meet <no-reply@x.test>", cipher });
    await handler([job(sealEmail(cipher, { to: "a@b.test", replyTo: "host@b.test", template: "magic-link", props: { url: "https://x.test/m" } })), job(magic(), "job-2")]);
    expect(sent[0]).toMatchObject({ from: "Soluma Meet <no-reply@x.test>", to: "a@b.test", replyTo: "host@b.test" });
    expect("replyTo" in sent[1]).toBe(false);
  });

  it("sends from the workflow's sender name with the configured address", async () => {
    const sent: OutgoingEmail[] = [];
    const mailer: Mailer = { send: async (m) => void sent.push(m) };
    const request = { to: "a@b.test", fromName: "Acme Support", template: "magic-link" as const, props: { url: "https://x.test/m" } };
    expect(openEmail(cipher, sealEmail(cipher, request))).toMatchObject({ fromName: "Acme Support" });
    expect(() => sealEmail(cipher, { ...request, fromName: "x".repeat(61) })).toThrow();
    await createEmailSendHandler({ mailer, from: "MeetPad <no-reply@cal.test>", cipher })([job(sealEmail(cipher, request))]);
    await createEmailSendHandler({ mailer, from: "no-reply@cal.test", cipher })([job(sealEmail(cipher, request))]);
    expect(sent.map((m) => m.from)).toEqual(['"Acme Support" <no-reply@cal.test>', '"Acme Support" <no-reply@cal.test>']);
  });

  it("sends through the organization's mailer and names it on a server with several (ADR-0023)", async () => {
    const shared: Mailer = { send: vi.fn() };
    const sent: OutgoingEmail[] = [];
    const own: Mailer = { send: async (m) => void sent.push(m) };
    const request = { to: "a@b.test", fromName: "Acme Support", template: "magic-link" as const, props: { url: "https://x.test/m" } };
    await createEmailSendHandler({ mailer: shared, from: "x@x.test", cipher, mailerFor: async () => ({ mailer: own, from: "MeetPad <no-reply@cal.test>", multiTenant: true, organizationName: "Acme" }) })([
      job(magic()),
      job(sealEmail(cipher, request), "job-2"),
    ]);
    expect(shared.send).not.toHaveBeenCalled();
    expect(sent.map((m) => m.from)).toEqual(['"Acme via MeetPad" <no-reply@cal.test>', '"Acme Support via MeetPad" <no-reply@cal.test>']);
  });

  it("fails the job when the organization's sender can't be resolved", async () => {
    const mailer: Mailer = { send: vi.fn() };
    const handler = createEmailSendHandler({ mailer, from: "x@x.test", cipher, mailerFor: () => Promise.reject(new Error("Unable to decrypt value")) });
    expect(await handler([job(magic())])).toEqual([{ id: "job-1", status: "failed", output: expect.objectContaining({ message: "Unable to decrypt value" }) }]);
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it("attaches a workflow's .ics as the calendar part", async () => {
    const sent: OutgoingEmail[] = [];
    const mailer: Mailer = { send: async (m) => void sent.push(m) };
    const ics = { method: "REQUEST" as const, content: "BEGIN:VCALENDAR\r\nEND:VCALENDAR" };
    const handler = createEmailSendHandler({ mailer, from: "x@x.test", cipher });
    await handler([
      job(sealEmail(cipher, { to: "a@b.test", template: "workflow", props: { subject: "S", body: "B", bookingUrl: "https://x.test/b", ics } })),
      job(sealEmail(cipher, { to: "a@b.test", template: "workflow", props: { subject: "S", body: "B", bookingUrl: "https://x.test/b" } }), "job-2"),
    ]);
    expect(sent[0].calendar).toEqual(ics);
    expect("calendar" in sent[1]).toBe(false);
  });

  it("renders with the instance branding when one is provided", async () => {
    const sent: OutgoingEmail[] = [];
    const mailer: Mailer = { send: async (m) => void sent.push(m) };
    const branding = vi.fn().mockResolvedValue({ ...DEFAULT_EMAIL_BRANDING, appName: "Acme Meet" });
    const handler = createEmailSendHandler({ mailer, from: "x@x.test", cipher, branding });

    await handler([job(magic())]);

    expect(branding).toHaveBeenCalledOnce();
    expect(sent[0].html).toContain("Sign in to Acme Meet");
  });

  describe("language (NTF-008)", () => {
    const reset = () => sealEmail(cipher, { to: "a@b.test", template: "reset-password", props: { name: "Ada", url: "https://x.test/r" } });
    const run = async (deps: { localeFor?: () => Promise<string | null>; defaultLocale?: () => Promise<"en" | "de"> }, sealed = reset()) => {
      const sent: OutgoingEmail[] = [];
      const mailer: Mailer = { send: async (m) => void sent.push(m) };
      await createEmailSendHandler({ mailer, from: "x@x.test", cipher, ...deps })([job(sealed)]);
      return sent[0];
    };

    it("renders in the recipient's stored language", async () => {
      expect((await run({ localeFor: async () => "de" })).subject).toBe("Passwort zurücksetzen");
    });

    it("falls back to the instance default when the recipient has no account", async () => {
      expect((await run({ localeFor: async () => null, defaultLocale: async () => "de" })).subject).toBe("Passwort zurücksetzen");
      expect((await run({ localeFor: async () => null, defaultLocale: async () => "en" })).subject).toBe("Reset your password");
    });

    it("keeps a booking's own locale over the recipient's", async () => {
      const sealed = sealEmail(cipher, {
        to: "a@b.test",
        template: "booking-requested",
        props: {
          audience: "attendee",
          title: "Intro",
          start: Date.parse("2030-01-07T10:00:00Z"),
          end: Date.parse("2030-01-07T10:30:00Z"),
          timeZone: "UTC",
          locale: "en-US",
          hour12: false,
          hostName: "Ada",
          attendeeName: "Grace",
          attendeeEmail: "grace@example.com",
          manageUrl: "https://x.test/booking/u1",
        },
      });
      expect((await run({ localeFor: async () => "de" }, sealed)).subject).toMatch(/^Booking requested: Intro/);
    });
  });

  it("fails the job on a transport failure so pg-boss retries it", async () => {
    const mailer: Mailer = { send: vi.fn().mockRejectedValue(Object.assign(new Error("SMTP down"), { code: "ECONNECTION" })) };
    const handler = createEmailSendHandler({ mailer, from: "x@x.test", cipher });
    expect(await handler([job(magic())])).toEqual([{ id: "job-1", status: "failed", output: { message: "SMTP down", error: "Error", code: "ECONNECTION" } }]);
  });

  describe("SMTP replies", () => {
    /** An error as nodemailer reports a refused RCPT TO, with the server's reply code. */
    const refused = (responseCode: number) =>
      Object.assign(new Error(`Can't send mail - all recipients were rejected: ${responseCode} try again later`), { code: "EENVELOPE", responseCode });
    /**
     * The shortest and the longest time a job spends waiting for its retries, from pg-boss's own
     * backoff (`failJobsBody` in pg-boss's plans.js): the retry after a failure with retry_count k
     * waits min(retryDelayMax, retryDelay · 2^min(16, k+1) / 2 · (1 + random)) seconds.
     */
    const retryWindowSeconds = ({ retryLimit, retryDelay, retryDelayMax }: { retryLimit: number; retryDelay: number; retryDelayMax: number }) => {
      let shortest = 0;
      let longest = 0;
      for (let k = 0; k < retryLimit; k++) {
        const base = (Math.max(retryDelay, 1) * 2 ** Math.min(16, k + 1)) / 2;
        shortest += Math.min(retryDelayMax, base);
        longest += Math.min(retryDelayMax, 2 * base);
      }
      return { shortest, longest };
    };
    const HOUR = 3600;

    it("tries a temporary refusal (452) again through the queue, for hours but not forever", async () => {
      const mailer: Mailer = { send: vi.fn().mockRejectedValue(refused(452)) };
      const handler = createEmailSendHandler({ mailer, from: "x@x.test", cipher });
      const { retryLimit } = QUEUES.emailSend.options;

      // The handler doesn't wait: it hands the job back as failed and pg-boss schedules the retry,
      // so the next job in the queue (someone else's mail) goes out meanwhile.
      const results = await handler([job(magic(), "job-1", { retryCount: 0, retryLimit })]);
      expect(results).toEqual([{ id: "job-1", status: "failed", output: expect.objectContaining({ responseCode: 452 }) }]);
      expect(mailer.send).toHaveBeenCalledOnce();

      // The last try fails the same way: pg-boss moves the job to the dead-letter queue.
      const last = await handler([job(magic(), "job-1", { retryCount: retryLimit, retryLimit })]);
      expect(last).toEqual([expect.objectContaining({ id: "job-1", status: "failed" })]);
    });

    it("keeps a refused mail's retries going for hours, between 30 and 60 minutes apart at most, and then stops", () => {
      // A refusal "for now" (rate limit, greylisting, a full mailbox) can last that long.
      const { shortest, longest } = retryWindowSeconds(QUEUES.emailSend.options);
      expect(shortest).toBeGreaterThan(5 * HOUR);
      expect(longest).toBeLessThan(7 * HOUR);
      expect(QUEUES.emailSend.options.retryDelayMax).toBeGreaterThanOrEqual(HOUR / 2);
      expect(QUEUES.emailSend.options.retryDelayMax).toBeLessThanOrEqual(HOUR);
    });

    it("ends a permanent refusal (550) at once, in the dead-letter queue", async () => {
      const mailer: Mailer = { send: vi.fn().mockRejectedValue(refused(550)) };
      const handler = createEmailSendHandler({ mailer, from: "x@x.test", cipher });
      const results = await handler([job(magic(), "job-1", { retryCount: 0, retryLimit: QUEUES.emailSend.options.retryLimit })]);
      expect(results).toEqual([{ id: "job-1", status: "deadletter", output: expect.objectContaining({ responseCode: 550 }) }]);
      expect(mailer.send).toHaveBeenCalledOnce();
    });

    it("tries a 5xx about the sender's side again: a daily limit, a policy, a connection to secure first", async () => {
      for (const error of [
        Object.assign(new Error("Message failed: 550 5.4.5 Daily user sending limit exceeded"), { code: "EMESSAGE", responseCode: 550 }),
        Object.assign(new Error("Can't send mail - all recipients were rejected: 554 5.7.1 Relay access denied"), { code: "EENVELOPE", responseCode: 554 }),
        Object.assign(new Error("530 Must issue a STARTTLS command first"), { code: "EPROTOCOL", responseCode: 530 }),
      ]) {
        const mailer: Mailer = { send: vi.fn().mockRejectedValue(error) };
        const results = await createEmailSendHandler({ mailer, from: "x@x.test", cipher })([job(magic())]);
        expect(results, error.message).toEqual([expect.objectContaining({ id: "job-1", status: "failed" })]);
      }
    });

    it("tries a failed login (535) again: it is the server's settings, not the message", async () => {
      const mailer: Mailer = { send: vi.fn().mockRejectedValue(Object.assign(new Error("Invalid login: 535 Authentication failed"), { code: "EAUTH", responseCode: 535 })) };
      const results = await createEmailSendHandler({ mailer, from: "x@x.test", cipher })([job(magic())]);
      expect(results).toEqual([expect.objectContaining({ id: "job-1", status: "failed" })]);
    });

    it("never sends a mail twice when another in its batch is refused for now", async () => {
      const accepted: string[] = [];
      let busy = true;
      const mailer: Mailer = {
        send: async (m) => {
          if (m.to === "later@b.test" && busy) throw refused(452);
          accepted.push(m.to);
        },
      };
      const handler = createEmailSendHandler({ mailer, from: "x@x.test", cipher });
      const later = sealEmail(cipher, { to: "later@b.test", template: "magic-link", props: { url: "https://x.test/m" } });

      const results = await handler([job(magic(), "job-1"), job(later, "job-2")]);
      // Each job is settled on its own: the accepted one is complete, only the refused one is retried.
      expect(results).toEqual([
        { id: "job-1", status: "completed" },
        expect.objectContaining({ id: "job-2", status: "failed" }),
      ]);

      // pg-boss runs again only the jobs that failed.
      busy = false;
      const failed = results.filter((r) => r.status === "failed").map((r) => r.id);
      const retry = await handler([job(magic(), "job-1"), job(later, "job-2")].filter((j: { id: string }) => failed.includes(j.id)));
      expect(retry).toEqual([{ id: "job-2", status: "completed" }]);
      expect(accepted).toEqual(["a@b.test", "later@b.test"]);
    });
  });

  it("fails fast on an invalid payload", async () => {
    const mailer: Mailer = { send: vi.fn() };
    const handler = createEmailSendHandler({ mailer, from: "x@x.test", cipher });
    expect(await handler([job({ to: "bad" })])).toEqual([expect.objectContaining({ id: "job-1", status: "failed" })]);
    expect(mailer.send).not.toHaveBeenCalled();
  });
});

describe("email job payload templates", () => {
  it("accepts every template the content schema knows", async () => {
    const { emailContent, emailJobPayload } = await import("@/lib/jobs/queues");
    for (const option of emailContent.options) {
      expect(emailJobPayload.safeParse({ to: "a@b.test", template: option.shape.template.value, sealed: "x" }).success).toBe(true);
    }
  });
});
