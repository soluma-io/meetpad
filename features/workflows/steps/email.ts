import type { WorkflowStepConfig } from "@/db/schema/automation";
import { hostBookingUrl } from "@/features/bookings/booking-link";
import { bookingPagePath } from "@/features/bookings/server/booking-path";
import { answerList, bookingIcs, mailSettings, manageUrl, replyToFor } from "@/features/bookings/server/notifications";
import type { AttendeeRow, BookingDetails } from "@/features/bookings/server/service";
import { stableJobId } from "@/lib/jobs/job-id";
import type { EmailRequest } from "@/lib/jobs/queues";
import { errorSummary, logger } from "@/lib/logger";
import { renderSubject, renderTemplate, type TemplateContext } from "../render";
import { accountPrefs, answersByKey, attendeePrefs, formEmail, formOwner, nameParts, ownerPrefs, submitterPrefs, templateContext } from "./context";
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

/** `replyTo` (Soluma): the other party of the booking (see replyToFor). */
type Recipient = { to: string; locale: string; timeZone: string; hour12: boolean; ctx: Partial<TemplateContext>; replyTo?: string; viewer?: AttendeeRow };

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
    return [{ to: config.address, ...accountPrefs(details.host), ctx: { ...hostCtx, bookingUrl: links.page, cancelUrl: "", rescheduleUrl: "" }, ...replyToFor("host", config.address, details.host, booker) }];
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
 * A form submission has no booking: the submitter is the first email answer, the host is the form's
 * owner. The submitter reads times in the zone and language they submitted from; a fixed address
 * as the owner does.
 */
async function formRecipients(config: EmailConfig, subject: Extract<StepSubject, { kind: "form" }>, deps: StepDeps): Promise<Recipient[]> {
  const none = { bookingUrl: "", cancelUrl: "", rescheduleUrl: "" };
  if (config.recipient === "host") {
    const owner = await formOwner(deps.db, subject);
    return owner ? [{ to: owner.email, ...owner.prefs, ctx: none }] : [];
  }
  if (config.recipient === "address") return config.address ? [{ to: config.address, ...(await ownerPrefs(deps.db, subject)), ctx: none }] : [];
  const to = formEmail(subject);
  return to ? [{ to, ...(await submitterPrefs(deps.db, subject)), ctx: none }] : [];
}

export const runEmailStep: StepRunner = async (step, subject, run, deps) => {
  const config = step.config as EmailConfig;
  const ctx = templateContext(subject, deps.appUrl);
  const recipients = subject.kind === "booking" ? recipientsFor(config, subject.details, await linksFor(deps, subject.details)) : await formRecipients(config, subject, deps);
  for (const r of recipients) {
    const prefs = { locale: r.locale, timeZone: r.timeZone, hour12: r.hour12 };
    const mine = { ...ctx, ...r.ctx };
    const ics =
      config.attachIcs && subject.kind === "booking" && subject.details.booking.status !== "cancelled"
        ? { method: "REQUEST" as const, content: bookingIcs(subject.details, "REQUEST", deps.appUrl, (deps.now ?? Date.now)(), { viewer: r.viewer, anonymous: Boolean(r.viewer && subject.details.eventType.hideOrganizerEmail) }) }
        : undefined;
    const email: EmailRequest = {
      to: r.to,
      ...(config.senderName && { fromName: config.senderName }),
      ...(r.replyTo && { replyTo: r.replyTo }),
      template: "workflow",
      props: { subject: renderSubject(config.subject, mine, prefs), body: renderTemplate(config.body, mine, prefs), bookingUrl: mine.bookingUrl || ctx.bookingUrl || deps.appUrl, ...(ics && { ics }) },
    };
    await deps.enqueueEmail(email, stableJobId(`workflow-email:${run.jobId}:${r.to}`));
  }
  return { next: "now" };
};
