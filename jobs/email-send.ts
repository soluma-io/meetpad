import type { JobResult } from "pg-boss";
import type { EmailBranding } from "@/features/instance/email-branding";
import type { MailSender } from "@/features/mail/server/mailers";
import type { Cipher } from "@/lib/crypto/encryption";
import { fromHeader } from "@/lib/email/sender";
import { renderEmail } from "@/lib/email/templates";
import type { Mailer } from "@/lib/email/transport";
import type { Locale } from "@/lib/i18n/config";
import { recipientLocale } from "@/lib/i18n/recipient";
import { matchLocale } from "@/lib/i18n/resolve";
import { emailJobPayload, openEmail } from "@/lib/jobs/queues";
import { errorSummary, logger } from "@/lib/logger";

/** The pg-boss job fields this handler reads (`includeMetadata: true` supplies the retry counts). */
export type EmailSendJob = { id: string; data: unknown; retryCount?: number; retryLimit?: number };

/**
 * A reply the server would give again however often it is asked: a 5xx to a recipient (no such
 * mailbox) or to the message itself (content refused). A 5xx about the sender's side is the
 * server's or its settings' (a failed login, a daily sending limit "5.4.5", a policy "5.7.x", a
 * connection that must be secured first): it is tried again like a 4xx ("not now").
 */
export function isPermanentRefusal(error: unknown): boolean {
  const { code, responseCode, response } = (error ?? {}) as { code?: unknown; responseCode?: unknown; response?: unknown };
  if (typeof responseCode !== "number" || responseCode < 500 || responseCode >= 600) return false;
  if (code !== "EENVELOPE" && code !== "EMESSAGE") return false;
  const text = typeof response === "string" ? response : error instanceof Error ? error.message : "";
  return !/\b5\.(4|7)\.\d{1,3}\b/.test(text);
}

/** What a failed job keeps as its output: the error and the server's reply code, if any. */
function failure(error: unknown) {
  return { message: error instanceof Error ? error.message.slice(0, 500) : String(error), ...errorSummary(error) };
}

/**
 * Consumer for `email.send` (NTF-001), run with `perJobResults`: each job of a batch is settled on
 * its own, so a mail the server accepted is complete even when another of the batch fails, and is
 * never sent again with it.
 *
 * A job that fails ("failed") is tried again by pg-boss after the queue's backoff (lib/jobs/queues.ts),
 * which spans hours: a server that refuses for now (4xx) or can't be reached is asked again later,
 * while the worker goes on with other jobs (nothing waits here). After the retry limit pg-boss moves
 * the job to the dead-letter queue, which is how failures are recorded. A permanent refusal (5xx)
 * goes there at once ("deadletter"): asking again would only get the same answer.
 */
export function createEmailSendHandler(deps: {
  mailer: Mailer;
  from: string;
  cipher: Cipher;
  /**
   * The transport and sender of the job's organization (ADR-0023): its own SMTP server, or the
   * shared one with its name. Default: `mailer` and `from` as they are.
   */
  mailerFor?: () => Promise<MailSender>;
  /** Current instance branding (ADM-011), read at send time so saved changes apply to queued mail. */
  branding?: () => Promise<EmailBranding>;
  /** The stored language of the account behind an address; null when there is none (NTF-008). */
  localeFor?: (email: string) => Promise<string | null>;
  /** The instance's default language, for recipients without an account or a language of their own. */
  defaultLocale?: () => Promise<Locale>;
}) {
  const sendOne = async (job: EmailSendJob): Promise<JobResult> => {
    let request;
    try {
      request = openEmail(deps.cipher, emailJobPayload.parse(job.data));
    } catch (error) {
      // Wrong key or a payload from an incompatible version: fail loudly, never silently.
      logger.error("email.invalid_payload", { jobId: job.id, ...errorSummary(error) });
      // Tried again like any failure: an operator who puts the right key back gets the mail out.
      return { id: job.id, status: "failed", output: failure(error) };
    }
    const { to, replyTo, fromName, ...content } = request;
    let rendered: Awaited<ReturnType<typeof renderEmail>>;
    try {
      // A booking email carries the booker's own locale in its props, which wins inside renderEmail.
      const stored = deps.localeFor ? await recipientLocale(deps.localeFor, to) : null;
      const locale = matchLocale(stored) ?? (await deps.defaultLocale?.());
      rendered = await renderEmail(content, await deps.branding?.(), { locale: locale ?? undefined });
    } catch (error) {
      logger.error("email.render_failed", { jobId: job.id, template: content.template, ...errorSummary(error) });
      return { id: job.id, status: "failed", output: failure(error) };
    }
    let sender: MailSender;
    try {
      sender = deps.mailerFor ? await deps.mailerFor() : { mailer: deps.mailer, from: deps.from };
    } catch (error) {
      // An organization's own SMTP settings that don't open: fail (and retry) rather than send
      // through the shared server under the wrong identity.
      logger.error("email.sender_unavailable", { jobId: job.id, template: content.template, ...errorSummary(error) });
      return { id: job.id, status: "failed", output: failure(error) };
    }
    try {
      const calendar = rendered.calendar ?? (request.template === "workflow" ? request.props.ics : undefined);
      await sender.mailer.send({ from: fromHeader({ ...sender, fromName }), to, ...(replyTo && { replyTo }), ...rendered, ...(calendar && { calendar }) });
    } catch (error) {
      const permanent = isPermanentRefusal(error);
      const final = permanent || (job.retryCount ?? 0) >= (job.retryLimit ?? 0);
      logger.warn("email.failed", { jobId: job.id, template: content.template, final, permanent, ...errorSummary(error) });
      return { id: job.id, status: permanent ? "deadletter" : "failed", output: failure(error) };
    }
    logger.info("email.sent", { jobId: job.id, template: content.template });
    return { id: job.id, status: "completed" };
  };

  return async (jobs: EmailSendJob[]): Promise<JobResult[]> => {
    const results: JobResult[] = [];
    for (const job of jobs) results.push(await sendOne(job));
    return results;
  };
}
