import type { WorkflowStepConfig } from "@/db/schema/automation";
import { hostBookingUrl } from "@/features/bookings/booking-link";
import { bookingPagePath } from "@/features/bookings/server/booking-path";
import { answerList, bookingIcs, mailSettings, manageUrl, replyToFor } from "@/features/bookings/server/notifications";
import type { AttendeeRow, BookingDetails } from "@/features/bookings/server/service";
import { formHref } from "@/features/routing-forms/paths";
import { getManagedForm, RoutingError } from "@/features/routing-forms/server/service";
import { stableJobId } from "@/lib/jobs/job-id";
import type { EmailRequest } from "@/lib/jobs/queues";
import { errorSummary, logger } from "@/lib/logger";
import { renderSubject, renderTemplate, type TemplateContext } from "../render";
import { isDefaultBody } from "../server/defaults";
import { accountPrefs, answersByKey, attendeePrefs, eventNameFor, formEmail, formOwner, nameParts, ownerPrefs, submitterPrefs, templateContext } from "./context";
import type { StepDeps, StepRunner, StepSubject } from "./types";

type EmailConfig = Extract<WorkflowStepConfig, { subject: string }>;

/** `page`: the read-only booking page, no token (what a guest or a fixed address may hold). */
type Links = { booker: Partial<TemplateContext>; host: Partial<TemplateContext>; page: string };

/**
 * Per-audience links (NTF-005): the booker gets working cancel/reschedule links (their manage
 * token, sealed on the booking); hosts get the booking on their Bookings page; guests only the read-only page.
 */
async function linksFor(deps: StepDeps, details: BookingDetails): Promise<Links> {
  const b = details.booking;
  const dashboard = hostBookingUrl(deps.appUrl, b.uid);
  const host = { bookingUrl: dashboard, cancelUrl: dashboard, rescheduleUrl: dashboard };
  const page = manageUrl(deps.appUrl, b.uid);
  let token: string | null = null;
  try {
    token = b.manageTokenSealed && deps.cipher ? deps.cipher.decrypt(b.manageTokenSealed, b.id) : null;
  } catch (error) {
    logger.warn("workflow.token_unreadable", { bookingId: b.id, ...errorSummary(error) });
  }
  if (!token) return { booker: {}, host, page };
  const manage = manageUrl(deps.appUrl, b.uid, token);
  const policy = details.eventType;
  const path = policy.disableRescheduling || b.recurringSeriesId ? null : await bookingPagePath(deps.db, b.eventTypeId, b.organizerId);
  return {
    booker: {
      bookingUrl: manage,
      cancelUrl: policy.disableCancelling ? "" : manage,
      rescheduleUrl: path ? `${deps.appUrl}${path}?reschedule=${encodeURIComponent(b.uid)}&token=${encodeURIComponent(token)}` : "",
    },
    host,
    page,
  };
}

/**
 * `replyTo` (Soluma): the other party of the booking (see replyToFor). `responsesUrl`: the button of a
 * form owner's mail, to the form's responses. `outsider`: a fixed address, whose `locale` is the
 * owner's (for the times), not its reader's: the mail worker finds the reader's language itself.
 */
type Recipient = { to: string; locale: string; timeZone: string; hour12: boolean; ctx: Partial<TemplateContext>; replyTo?: string; viewer?: AttendeeRow; responsesUrl?: string; outsider?: true };

/**
 * Recipients with their own view of the booking: attendees see their own name and answers only
 * (seats never learn about each other, guests never see the booker's answers, EVT-012).
 */
function recipientsFor(config: EmailConfig, details: BookingDetails, links: Links): Recipient[] {
  const seated = details.eventType.seatsPerSlot !== null;
  const people = details.attendees.filter((a) => !a.isGuest);
  const hostCtx: Partial<TemplateContext> = {
    ...links.host,
    ...(seated && { attendeeName: people.map((a) => a.name).join(", "), ...nameParts(""), attendeeEmail: "", answers: [], answersByKey: {} }),
  };
  // Host-side mail replies to the booker; seated events have no single booker, so no Reply-To there.
  const booker = seated ? undefined : people[0];
  if (config.recipient === "host") {
    // Every host of a collective booking, each in their own settings (TEAM-004).
    const hosts = details.hosts?.length ? details.hosts : [details.host];
    return hosts.map((h) => ({ to: h.email, ...accountPrefs(h), ctx: hostCtx, ...replyToFor("host", h.email, details.host, booker) }));
  }
  // A fixed address is outside the booking: the read-only page (as a fixed number's SMS has), no token,
  // no dashboard, no cancel or reschedule link; times as the host reads them.
  if (config.recipient === "address" && config.address)
    return [{ to: config.address, ...accountPrefs(details.host), outsider: true, ctx: { ...hostCtx, bookingUrl: links.page, cancelUrl: "", rescheduleUrl: "" }, ...replyToFor("host", config.address, details.host, booker) }];
  return details.attendees.map((a) => ({
    to: a.email,
    ...replyToFor("attendee", a.email, details.host, undefined, mailSettings(details)),
    ...attendeePrefs(a),
    viewer: a,
    ctx: {
      // Only the booker holds the manage token; seats have their own tokens (not sealed).
      ...(!a.isGuest && !seated ? links.booker : {}),
      attendeeName: a.isGuest ? a.email : a.name,
      ...nameParts(a.isGuest ? a.email : a.name, a.isGuest ? undefined : a),
      attendeeEmail: a.email,
      answers: a.isGuest ? [] : seated ? answerList(details, a.responses) : answerList(details),
      answersByKey: a.isGuest ? {} : seated ? answersByKey(details, a.responses) : answersByKey(details),
    },
  }));
}

/**
 * The form's Responses tab, for an owner who can open it: an account that is on, passing the page's
 * own rule (their own form, or a team's they still manage). Otherwise none: no button rather than
 * one to a page that would turn them away.
 */
async function responsesUrlFor(deps: StepDeps, form: Extract<StepSubject, { kind: "form" }>["form"], owner: { id: string; role: "admin" | "user"; disabled: boolean }): Promise<string | undefined> {
  if (owner.disabled) return undefined;
  try {
    const managed = await getManagedForm(deps.db, { id: owner.id, role: owner.role }, form.id);
    return `${deps.appUrl}${formHref(managed, "responses")}`;
  } catch (error) {
    if (error instanceof RoutingError) return undefined;
    throw error;
  }
}

/**
 * A form submission has no booking: the submitter is the first email answer, the host is the form's
 * owner. The submitter reads times in the zone and language they submitted from; a fixed address
 * as the owner does. Only the owner's mail has a page to open (the form's responses); the others
 * have none, so no button.
 */
async function formRecipients(config: EmailConfig, subject: Extract<StepSubject, { kind: "form" }>, deps: StepDeps): Promise<Recipient[]> {
  const none = { bookingUrl: "", cancelUrl: "", rescheduleUrl: "" };
  if (config.recipient === "host") {
    const owner = await formOwner(deps.db, subject);
    if (!owner) return [];
    const responsesUrl = await responsesUrlFor(deps, subject.form, owner);
    return [{ to: owner.email, ...owner.prefs, ctx: none, ...(responsesUrl && { responsesUrl }) }];
  }
  if (config.recipient === "address") return config.address ? [{ to: config.address, ...(await ownerPrefs(deps.db, subject)), outsider: true, ctx: none }] : [];
  const to = formEmail(subject);
  return to ? [{ to, ...(await submitterPrefs(deps.db, subject)), ctx: none }] : [];
}

export const runEmailStep: StepRunner = async (step, subject, run, deps) => {
  const config = step.config as EmailConfig;
  const ctx = templateContext(subject, deps.appUrl);
  // The app's own text leaves out a fact it has no value for ("Location:" without a place); the person's own renders as written.
  const dropEmptyFacts = isDefaultBody(config.body);
  const recipients = subject.kind === "booking" ? recipientsFor(config, subject.details, await linksFor(deps, subject.details)) : await formRecipients(config, subject, deps);
  for (const r of recipients) {
    const prefs = { locale: r.locale, timeZone: r.timeZone, hour12: r.hour12 };
    const mine = { ...ctx, ...r.ctx, ...eventNameFor(subject, r.locale) };
    const page = mine.bookingUrl || ctx.bookingUrl;
    const ics =
      config.attachIcs && subject.kind === "booking" && subject.details.booking.status !== "cancelled"
        ? { method: "REQUEST" as const, content: bookingIcs(subject.details, "REQUEST", deps.appUrl, (deps.now ?? Date.now)(), { viewer: r.viewer, anonymous: Boolean(r.viewer && subject.details.eventType.hideOrganizerEmail), locale: r.locale }) }
        : undefined;
    const email: EmailRequest = {
      to: r.to,
      ...(config.senderName && { fromName: config.senderName }),
      ...(r.replyTo && { replyTo: r.replyTo }),
      template: "workflow",
      props: {
        subject: renderSubject(config.subject, mine, prefs),
        body: renderTemplate(config.body, mine, prefs, { dropEmptyFacts }),
        // The mail's own page, or no button: never the app's home, which is no one's page here.
        ...(page ? { bookingUrl: page } : r.responsesUrl && { responsesUrl: r.responsesUrl }),
        ...(ics && { ics }),
        // The button in the language the text's times are in: the reader's own.
        ...(!r.outsider && { locale: r.locale }),
      },
    };
    await deps.enqueueEmail(email, stableJobId(`workflow-email:${run.jobId}:${r.to}`));
  }
  return { next: "now" };
};
