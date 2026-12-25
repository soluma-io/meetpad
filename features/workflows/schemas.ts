import { z } from "zod";
import { OPERATORS } from "@/features/routing-forms/schemas";
import { toE164 } from "@/lib/integrations/sms/e164";

export const WORKFLOW_TRIGGERS = [
  "booking_created",
  "booking_cancelled",
  "booking_rescheduled",
  "before_start",
  "after_end",
  "booking_requested",
  "booking_rejected",
  "no_show_updated",
  "booking_reassigned",
  "form_submitted",
  "form_submitted_no_booking",
] as const;
export type WorkflowTrigger = (typeof WORKFLOW_TRIGGERS)[number];
export const WORKFLOW_RECIPIENTS = ["host", "attendees", "address"] as const;
export type WorkflowRecipient = (typeof WORKFLOW_RECIPIENTS)[number];

export const TRIGGER_LABELS: Record<WorkflowTrigger, string> = {
  booking_created: "When a booking is confirmed",
  booking_cancelled: "When a booking is cancelled",
  booking_rescheduled: "When a booking is rescheduled",
  before_start: "Before the event starts",
  after_end: "After the event ends",
  booking_requested: "Booking requested",
  booking_rejected: "Booking declined",
  no_show_updated: "No-show updated",
  booking_reassigned: "Booking reassigned",
  form_submitted: "Routing form submitted",
  form_submitted_no_booking: "Routing form submitted, no booking",
};

export const RECIPIENT_LABELS: Record<WorkflowRecipient, string> = {
  host: "Me (the host)",
  attendees: "Attendees",
  address: "A fixed email address",
};

export const FORM_TRIGGERS = ["form_submitted", "form_submitted_no_booking"] as const;
export type FormTrigger = (typeof FORM_TRIGGERS)[number];
export const isFormTrigger = (trigger: string): trigger is FormTrigger => (FORM_TRIGGERS as readonly string[]).includes(trigger);

export const isTimed = (trigger: WorkflowTrigger) => trigger === "before_start" || trigger === "after_end";

/** Template variables (NTF-005). Times are shown in each recipient's own time zone. */
export const TEMPLATE_VARIABLES = [
  "{event_name}",
  "{host_name}",
  "{attendee_name}",
  "{attendee_email}",
  "{attendee_first_name}",
  "{attendee_last_name}",
  "{event_slug}",
  "{answer:<key>}",
  "{date}",
  "{time}",
  "{end_time}",
  "{timezone}",
  "{location}",
  "{booking_url}",
  "{cancel_url}",
  "{reschedule_url}",
  "{answers}",
] as const;

/**
 * What a form submission has no value for, in mail or SMS: an end, a host, an event type, a place,
 * a booking and its links. Each renders empty or as a dash, except `{end_time}` (the submission's
 * time again).
 */
const NOT_IN_A_SUBMISSION: readonly string[] = [
  "{end_time}",
  "{host_name}",
  "{attendee_name}",
  "{attendee_first_name}",
  "{attendee_last_name}",
  "{event_slug}",
  "{location}",
  "{booking_url}",
  "{cancel_url}",
  "{reschedule_url}",
];

/**
 * The variables the editor offers for a trigger: for a form trigger only those a submission fills
 * in. A text saved with another one still renders it as before.
 */
export const templateVariables = (trigger: WorkflowTrigger): readonly string[] =>
  isFormTrigger(trigger) ? TEMPLATE_VARIABLES.filter((v) => !NOT_IN_A_SUBMISSION.includes(v)) : TEMPLATE_VARIABLES;

/** Whose workflow it is: an event type's, a team's or a routing form's. */
export type WorkflowScopeKind = "event_type" | "team" | "routing_form";

/**
 * The triggers a scope's workflow may use: an event type has no form to be submitted, a form's
 * workflow runs on its submissions only, a team's on either. The server refuses the others on save;
 * the editor offers only these.
 */
export const allowsTrigger = (scope: WorkflowScopeKind, trigger: WorkflowTrigger): boolean =>
  scope === "event_type" ? !isFormTrigger(trigger) : scope === "routing_form" ? isFormTrigger(trigger) : true;

export const scopeTriggers = (scope: WorkflowScopeKind): readonly WorkflowTrigger[] => WORKFLOW_TRIGGERS.filter((t) => allowsTrigger(scope, t));

export const workflowFormSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(100),
    trigger: z.enum(WORKFLOW_TRIGGERS),
    offsetMinutes: z.number().int().min(0).max(43_200),
    recipient: z.enum(WORKFLOW_RECIPIENTS),
    address: z.string().trim().toLowerCase().email("Enter a valid email").nullable(),
    subject: z.string().trim().min(1, "Subject is required").max(200),
    body: z.string().trim().min(1, "Message is required").max(5000),
    enabled: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (v.recipient === "address" && !v.address) ctx.addIssue({ code: "custom", path: ["address"], message: "Enter the email address" });
    if (isTimed(v.trigger) && v.offsetMinutes < 1) ctx.addIssue({ code: "custom", path: ["offsetMinutes"], message: "Enter how long before/after" });
  })
  .transform((v) => ({
    ...v,
    address: v.recipient === "address" ? v.address : null,
    offsetMinutes: isTimed(v.trigger) ? v.offsetMinutes : 0,
  }));

export type WorkflowForm = z.infer<typeof workflowFormSchema>;
export type WorkflowFormInput = z.input<typeof workflowFormSchema>;

export const DEFAULT_REMINDER: WorkflowForm = {
  name: "24-hour reminder",
  trigger: "before_start",
  offsetMinutes: 24 * 60,
  recipient: "attendees",
  address: null,
  subject: "Reminder: {event_name} on {date}",
  body: "Hi {attendee_name},\n\nThis is a reminder of {event_name} on {date} at {time} ({timezone}).\n\nHost: {host_name}\nLocation: {location}\nDetails: {booking_url}",
  enabled: true,
};

/** A form trigger's first subject and message: only what `templateVariables` offers for one. */
export const DEFAULT_FORM_MESSAGE = {
  subject: "Response to {event_name} on {date}",
  body: "Hello,\n\nThese answers to {event_name} were sent on {date} at {time} ({timezone}):\n\n{answers}",
} as const;

export type DefaultMessage = { readonly subject: string; readonly body: string };

/*
 * A booking trigger's first subject and message, each true when that trigger fires. A cancelled or
 * declined booking has no page to open, so those two carry no link.
 */
const CONFIRMED_MESSAGE: DefaultMessage = {
  subject: "Confirmed: {event_name} on {date}",
  body: "Hi {attendee_name},\n\n{event_name} on {date} at {time} ({timezone}) is confirmed.\n\nHost: {host_name}\nLocation: {location}\nDetails: {booking_url}",
};
const UPDATED_MESSAGE: DefaultMessage = {
  subject: "Updated: {event_name} on {date}",
  body: "Hi {attendee_name},\n\n{event_name} was updated. It is now on {date} at {time} ({timezone}).\n\nHost: {host_name}\nLocation: {location}\nDetails: {booking_url}",
};
const CANCELLED_MESSAGE: DefaultMessage = {
  subject: "Cancelled: {event_name} on {date}",
  body: "Hi {attendee_name},\n\n{event_name} on {date} at {time} ({timezone}) was cancelled.",
};
const DECLINED_MESSAGE: DefaultMessage = {
  subject: "Declined: {event_name} on {date}",
  body: "Hi {attendee_name},\n\nThe request for {event_name} on {date} at {time} ({timezone}) was declined.",
};
const REQUESTED_MESSAGE: DefaultMessage = {
  subject: "Requested: {event_name} on {date}",
  body: "Hi {attendee_name},\n\nThe request for {event_name} on {date} at {time} ({timezone}) was received. {host_name} will confirm or decline it.\n\nDetails: {booking_url}",
};
const FOLLOW_UP_MESSAGE: DefaultMessage = {
  subject: "Follow-up: {event_name} on {date}",
  body: "Hi {attendee_name},\n\nThis is a follow-up to {event_name} on {date} at {time} ({timezone}).",
};

const TRIGGER_MESSAGES: Record<WorkflowTrigger, DefaultMessage> = {
  before_start: DEFAULT_REMINDER,
  booking_created: CONFIRMED_MESSAGE,
  booking_rescheduled: UPDATED_MESSAGE,
  booking_reassigned: UPDATED_MESSAGE,
  booking_cancelled: CANCELLED_MESSAGE,
  booking_rejected: DECLINED_MESSAGE,
  booking_requested: REQUESTED_MESSAGE,
  after_end: FOLLOW_UP_MESSAGE,
  no_show_updated: FOLLOW_UP_MESSAGE,
  form_submitted: DEFAULT_FORM_MESSAGE,
  form_submitted_no_booking: DEFAULT_FORM_MESSAGE,
};

/** The subject and message a new workflow starts with once When is `trigger`. */
export const defaultMessage = (trigger: WorkflowTrigger): DefaultMessage => TRIGGER_MESSAGES[trigger];

/** Every first text, once each. */
export const DEFAULT_MESSAGES: readonly DefaultMessage[] = [...new Set(Object.values(TRIGGER_MESSAGES))];

/** Every first subject and message in every language (`knownDefaults` on the server). */
export type KnownDefaults = { subject: readonly string[]; body: readonly string[] };

/**
 * The fields once When is `trigger`. A subject or message still as the editor first wrote it becomes
 * the new trigger's own, in the reader's language (`translate`); one the person edited is kept.
 * "As first written" is any trigger's default in English, in the reader's language, or in any
 * language `known` lists.
 */
export function withTrigger<T extends Pick<WorkflowFormInput, "trigger" | "subject" | "body">>(
  form: T,
  trigger: WorkflowTrigger,
  translate: (text: string) => string,
  known: KnownDefaults = { subject: [], body: [] },
): T {
  const next = defaultMessage(trigger);
  const untouched = (field: "subject" | "body") =>
    known[field].includes(form[field]) || DEFAULT_MESSAGES.some((d) => d[field] === form[field] || translate(d[field]) === form[field]);
  const text = (field: "subject" | "body") => (untouched(field) ? translate(next[field]) : form[field]);
  return { ...form, trigger, subject: text("subject"), body: text("body") };
}

/**
 * The sheet's When: a new workflow's untouched text follows it (`withTrigger`); a saved one's
 * subject and message are the person's own and never change. A timed trigger whose offset is 0 (a
 * workflow saved on a trigger without one stores 0, which can't be saved for a timed one) starts at
 * a new workflow's first offset; an offset the person set stays.
 */
export function changeTrigger<T extends Pick<WorkflowFormInput, "trigger" | "subject" | "body" | "offsetMinutes">>(
  form: T,
  trigger: WorkflowTrigger,
  saved: boolean,
  translate: (text: string) => string,
  known?: KnownDefaults,
): T {
  const next = saved ? { ...form, trigger } : withTrigger(form, trigger, translate, known);
  return isTimed(trigger) && next.offsetMinutes === 0 ? { ...next, offsetMinutes: DEFAULT_REMINDER.offsetMinutes } : next;
}

export const WORKFLOW_STEP_KINDS = ["email", "sms", "webhook", "delay", "filter"] as const;
export type WorkflowStepKind = (typeof WORKFLOW_STEP_KINDS)[number];

/** Same shape as a booking question key (features/event-types/schemas.ts). */
const QUESTION_KEY = /^[a-z][a-z0-9_-]{0,39}$/;
const stepId = z.string().min(1).max(64).optional();

const emailStep = z
  .object({
    kind: z.literal("email"),
    id: stepId,
    recipient: z.enum(WORKFLOW_RECIPIENTS),
    address: z.string().trim().toLowerCase().email("Enter a valid email").nullable().default(null),
    subject: z.string().trim().min(1, "Subject is required").max(200),
    body: z.string().trim().min(1, "Message is required").max(5000),
    senderName: z
      .string()
      .trim()
      .max(60)
      .regex(/^[^"<>\r\n]*$/, "Sender name can't contain quotes, angle brackets or line breaks")
      .nullable()
      .default(null),
    attachIcs: z.boolean().default(false),
  })
  .superRefine((v, ctx) => {
    if (v.recipient === "address" && !v.address) ctx.addIssue({ code: "custom", path: ["address"], message: "Enter the email address" });
  })
  .transform((v) => ({ ...v, address: v.recipient === "address" ? v.address : null }));

const smsStep = z
  .object({
    kind: z.literal("sms"),
    id: stepId,
    recipient: z.enum(["attendees", "number"]),
    number: z.string().trim().max(40).nullable().default(null),
    phoneQuestionKey: z.string().regex(QUESTION_KEY, "Enter a question key").nullable().default(null),
    body: z.string().trim().min(1, "Message is required").max(480),
  })
  .superRefine((v, ctx) => {
    if (v.recipient === "number" && !(v.number && toE164(v.number))) ctx.addIssue({ code: "custom", path: ["number"], message: "Enter a phone number with country code, like +14155550123" });
  })
  .transform((v) => ({ ...v, number: v.recipient === "number" && v.number ? toE164(v.number) : null, phoneQuestionKey: v.recipient === "attendees" ? v.phoneQuestionKey : null }));

/** The input carries no secret: the service generates one per new webhook step. */
const webhookStep = z.object({ kind: z.literal("webhook"), id: stepId, url: z.string().trim().url("Enter a valid URL").max(2048) });
const delayStep = z.object({ kind: z.literal("delay"), id: stepId, minutes: z.number().int().min(1).max(43_200) });
const filterStep = z.object({
  kind: z.literal("filter"),
  id: stepId,
  match: z.enum(["all", "any"]),
  conditions: z
    .array(
      z.object({
        field: z.string().min(1).max(40),
        operator: z.enum(OPERATORS),
        value: z.array(z.string().trim().min(1).max(200)).max(50),
      }),
    )
    .min(1)
    .max(10),
});

export const workflowStepSchema = z.union([emailStep, smsStep, webhookStep, delayStep, filterStep]);
export type WorkflowStepInput = z.output<typeof workflowStepSchema>;

export const workflowInputSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(100),
    trigger: z.enum(WORKFLOW_TRIGGERS),
    offsetMinutes: z.number().int().min(0).max(43_200),
    enabled: z.boolean(),
    steps: z.array(workflowStepSchema).min(1).max(20),
  })
  .superRefine((v, ctx) => {
    if (v.steps[0] && (v.steps[0].kind === "delay" || v.steps[0].kind === "filter"))
      ctx.addIssue({ code: "custom", path: ["steps", 0], message: "The first step must send something" });
    if (isTimed(v.trigger) && v.offsetMinutes < 1) ctx.addIssue({ code: "custom", path: ["offsetMinutes"], message: "Enter how long before/after" });
  })
  .transform((v) => ({ ...v, offsetMinutes: isTimed(v.trigger) ? v.offsetMinutes : 0 }));

export type WorkflowInput = z.output<typeof workflowInputSchema>;

/** The old single-email form as one email step. */
export function fromLegacyForm(form: WorkflowForm): WorkflowInput {
  return {
    name: form.name,
    trigger: form.trigger,
    offsetMinutes: form.offsetMinutes,
    enabled: form.enabled,
    steps: [{ kind: "email", recipient: form.recipient, address: form.address, subject: form.subject, body: form.body, senderName: null, attachIcs: false }],
  };
}

export const isLegacyForm = (input: WorkflowForm | WorkflowInput): input is WorkflowForm => !("steps" in input);
