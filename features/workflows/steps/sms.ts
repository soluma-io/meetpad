import type { Database } from "@/db/client";
import type { WorkflowStepConfig } from "@/db/schema/automation";
import type { FormatPrefs } from "@/lib/format";
import { toE164 } from "@/lib/integrations/sms/e164";
import { stableJobId } from "@/lib/jobs/job-id";
import { logger } from "@/lib/logger";
import { isOptedOut } from "../server/sms-opt-out";
import { renderTemplate, type TemplateContext } from "../render";
import { attendeePrefs, eventNameFor, ownerPrefs, submitterPrefs, templateContext } from "./context";
import type { StepDeps, StepRunner, StepSubject } from "./types";

type SmsConfig = Extract<WorkflowStepConfig, { body: string; recipient: "attendees" | "number" }>;
type Target = { phone: string; ctx: Partial<TemplateContext>; prefs: FormatPrefs };

const asText = (v: unknown): string | null => (typeof v === "string" || typeof v === "number" ? String(v) : null);

/**
 * Phones to text: each attendee's own, else their answer to the phone question; or the fixed number.
 * A fixed number reads times as the host or form owner does (ownerPrefs), like the email step's
 * fixed address; an attendee and a form's submitter in their own zone and language, like their mail.
 */
async function targetsFor(config: SmsConfig, subject: StepSubject, db: Database): Promise<Target[]> {
  if (config.recipient === "number") {
    const phone = config.number ? toE164(config.number) : null;
    return phone ? [{ phone, ctx: {}, prefs: await ownerPrefs(db, subject) }] : [];
  }
  const key = config.phoneQuestionKey;
  if (subject.kind === "form") {
    const field = key ?? subject.form.fields.find((f) => f.type === "phone")?.key;
    const phone = field ? toE164(asText(subject.response.answers[field]) ?? "") : null;
    return phone ? [{ phone, ctx: {}, prefs: await submitterPrefs(db, subject) }] : [];
  }
  const { details } = subject;
  const seated = details.eventType.seatsPerSlot !== null;
  const out: Target[] = [];
  for (const a of details.attendees.filter((x) => !x.isGuest)) {
    const raw = a.phone ?? (key ? (asText(a.responses?.[key]) ?? (seated ? null : asText(details.booking.responses[key]))) : null);
    const phone = raw ? toE164(raw) : null;
    if (phone) out.push({ phone, ctx: { attendeeName: a.name, attendeeEmail: a.email }, prefs: attendeePrefs(a) });
  }
  return out;
}

/** Queues one `smsSend` job per number; the job applies the caps and talks to the provider. */
export const runSmsStep: StepRunner = async (step, subject, run, deps) => {
  const config = step.config as SmsConfig;
  if (!deps.sms) {
    logger.info("workflow.sms_disabled", { jobId: run.jobId });
    return { next: "now" };
  }
  if (!deps.cipher || !deps.enqueueJob) {
    logger.warn("workflow.sms_unavailable", { jobId: run.jobId });
    return { next: "now" };
  }
  const ctx = templateContext(subject, deps.appUrl);
  const seen = new Set<string>();
  for (const target of await targetsFor(config, subject, deps.db)) {
    if (seen.has(target.phone)) continue;
    seen.add(target.phone);
    if (await isOptedOut(deps.db, target.phone)) {
      logger.info("workflow.sms_opted_out", { jobId: run.jobId });
      continue;
    }
    const body = renderTemplate(config.body, { ...ctx, ...target.ctx, ...eventNameFor(subject, target.prefs.locale) }, target.prefs);
    await enqueueSms(deps, target.phone, body, stableJobId(`workflow-sms:${run.jobId}:${target.phone}`));
  }
  return { next: "now" };
};

async function enqueueSms(deps: StepDeps, to: string, body: string, id: string): Promise<void> {
  await deps.enqueueJob!("smsSend", { to, sealedBody: deps.cipher!.encrypt(body) }, { id });
}
