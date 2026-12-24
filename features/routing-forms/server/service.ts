import { and, asc, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import type { Database, DbOrTx } from "@/db/client";
import { attribute, attributeOption, eventType, eventTypeQuestion, membership, routingForm, routingFormResponse, team, user } from "@/db/schema";
import type { RoutingAction, RoutingAnswers, RoutingField } from "@/db/schema/routing";
import { startFormWorkflows } from "@/features/workflows/server/start";
import { TeamError } from "@/features/teams/server/access";
import { type TeamActor, isAdmin, requireTeamFor } from "@/features/teams/server/actor";
import { bookingPaused } from "@/features/hosted/server/account";
import { emitFormSubmitted } from "@/features/webhooks/server/emit-form";
import { newId } from "@/lib/ids";
import { enqueue } from "@/lib/jobs/enqueue";
import { stableJobId } from "@/lib/jobs/job-id";
import type { EnqueueJob } from "@/jobs/booking-effects";
import { errorSummary, logger } from "@/lib/logger";
import { evaluateRouting } from "../evaluate";
import { loadRoutedHosts } from "../hosts";
import { answersSchema, type RoutingFormInput, submitterSchema } from "../schemas";
import { bookingUrlWithPrefill } from "../target";
import { type CsvResponse, responsesCsv } from "./csv";
import { responseTitles } from "./overview";

/**
 * Routing forms service (RTE-001…006). Authorization lives here, not in the UI: a personal form
 * is managed by its owner, a team form by admins and the team's managers. Everyone else gets NOT_FOUND so
 * the existence of a form is never revealed (ADR-0004).
 */

export { responsesCsv };

export type RoutingFormRow = typeof routingForm.$inferSelect;
/** `PAUSED`: the organization takes no new bookings (ADR-0024), so a form leads nobody on and stores nothing. */
export type RoutingErrorCode = "NOT_FOUND" | "INVALID_TARGET" | "INVALID_ANSWERS" | "PAUSED";

export class RoutingError extends Error {
  constructor(
    public readonly code: RoutingErrorCode,
    public readonly fieldErrors: Readonly<Record<string, string>> = {},
  ) {
    super(code);
    this.name = "RoutingError";
  }
}

export type RoutingTarget = { kind: "redirect"; url: string } | { kind: "message"; message: string };
export type Owner = { userId: string; teamId: string | null };

// --- authorization --------------------------------------------------------------------------

async function assertCanManage(
  db: DbOrTx,
  actor: TeamActor,
  form: Pick<RoutingFormRow, "ownerUserId" | "teamId">,
): Promise<void> {
  if (form.teamId === null) {
    if (form.ownerUserId !== actor.id) throw new RoutingError("NOT_FOUND");
    return;
  }
  try {
    await requireTeamFor(db, actor, form.teamId, "manage");
  } catch (error) {
    if (error instanceof TeamError) throw new RoutingError("NOT_FOUND");
    throw error;
  }
}

/** The form if the person may manage it, otherwise throws NOT_FOUND. */
export async function getManagedForm(db: DbOrTx, actor: TeamActor, formId: string): Promise<RoutingFormRow> {
  const [form] = await db.select().from(routingForm).where(eq(routingForm.id, formId));
  if (!form) throw new RoutingError("NOT_FOUND");
  await assertCanManage(db, actor, form);
  return form;
}

/** Teams whose routing forms the person runs: every team for an admin, else the teams they manage. */
export async function listManageableTeams(db: DbOrTx, actor: TeamActor): Promise<{ id: string; name: string }[]> {
  if (isAdmin(actor)) return db.select({ id: team.id, name: team.name }).from(team).orderBy(asc(team.name));
  return db
    .select({ id: team.id, name: team.name })
    .from(membership)
    .innerJoin(team, eq(team.id, membership.teamId))
    .where(and(eq(membership.userId, actor.id), eq(membership.isManager, true)))
    .orderBy(asc(team.name));
}

export type FormListItem = RoutingFormRow & { teamName: string | null };

/** The person's own forms and the forms of the teams they run. */
export async function listForms(db: DbOrTx, actor: TeamActor): Promise<FormListItem[]> {
  const userId = actor.id;
  const personal = await db
    .select()
    .from(routingForm)
    .where(and(eq(routingForm.ownerUserId, userId), isNull(routingForm.teamId)));
  const teams = (await listManageableTeams(db, actor)).map((t) => t.id);
  const shared = teams.length
    ? await db
        .select({ form: routingForm, teamName: team.name })
        .from(routingForm)
        .innerJoin(team, eq(team.id, routingForm.teamId))
        .where(inArray(routingForm.teamId, teams))
    : [];
  return [...personal.map((form) => ({ ...form, teamName: null })), ...shared.map((r) => ({ ...r.form, teamName: r.teamName }))].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
  );
}

// --- event type targets ---------------------------------------------------------------------

export type EventTypeOption = { id: string; title: string; slug: string };

const allowedEventTypes = (owner: Owner) =>
  owner.teamId === null
    ? and(eq(eventType.ownerUserId, owner.userId), isNull(eventType.teamId))
    : and(eq(eventType.teamId, owner.teamId), ne(eventType.schedulingType, "managed"));

/** Event types a form of this owner may route to. */
export async function listEventTypeOptions(db: DbOrTx, owner: Owner): Promise<EventTypeOption[]> {
  return db
    .select({ id: eventType.id, title: eventType.title, slug: eventType.slug })
    .from(eventType)
    .where(allowedEventTypes(owner))
    .orderBy(asc(eventType.title));
}

/** RTE-002: every event_type action must point at an event type the owner may route to. */
async function assertTargetsAllowed(db: DbOrTx, owner: Owner, input: Pick<RoutingFormInput, "rules" | "fallback">): Promise<void> {
  const refs: { path: string; action: RoutingAction }[] = [
    { path: "fallback", action: input.fallback },
    ...input.rules.map((r, i) => ({ path: `rules.${i}.action`, action: r.action })),
  ];
  const ids = refs.flatMap((r) => (r.action.kind === "event_type" ? [r.action.eventTypeId] : []));
  if (ids.length === 0) return;
  const rows = await db
    .select({ id: eventType.id })
    .from(eventType)
    .where(and(inArray(eventType.id, [...new Set(ids)]), allowedEventTypes(owner)));
  const allowed = new Set(rows.map((r) => r.id));
  const errors = Object.fromEntries(
    refs.flatMap((r) => (r.action.kind === "event_type" && !allowed.has(r.action.eventTypeId) ? [[`${r.path}.eventTypeId`, "Pick one of your event types"]] : [])),
  );
  if (Object.keys(errors).length > 0) throw new RoutingError("INVALID_TARGET", errors);
}

/**
 * RTE-007: a host filter needs a team form, a round-robin event type of the same team as the
 * route's target, and attributes and options of that team.
 */
async function assertHostFiltersAllowed(db: DbOrTx, owner: Owner, input: Pick<RoutingFormInput, "rules">): Promise<void> {
  const filtered = input.rules.flatMap((rule, i) => (rule.hostFilter != null ? [{ rule, i, hostFilter: rule.hostFilter }] : []));
  if (filtered.length === 0) return;
  const errors: Record<string, string> = {};
  if (owner.teamId === null) {
    for (const { i } of filtered) errors[`rules.${i}.hostFilter`] = "Host filters need a team form";
    throw new RoutingError("INVALID_TARGET", errors);
  }
  const teamId = owner.teamId;
  const eventTypeIds = filtered.flatMap(({ rule }) => (rule.action.kind === "event_type" ? [rule.action.eventTypeId] : []));
  const roundRobin = new Set(
    eventTypeIds.length === 0
      ? []
      : (
          await db
            .select({ id: eventType.id })
            .from(eventType)
            .where(and(inArray(eventType.id, eventTypeIds), eq(eventType.teamId, teamId), eq(eventType.schedulingType, "round_robin")))
        ).map((r) => r.id),
  );
  const attributeRows = await db.select({ id: attribute.id, type: attribute.type }).from(attribute).where(eq(attribute.teamId, teamId));
  const attributes = new Set(attributeRows.map((r) => r.id));
  const selects = new Set(attributeRows.filter((r) => r.type === "single_select" || r.type === "multi_select").map((r) => r.id));
  const optionRows = await db
    .select({ id: attributeOption.id, attributeId: attributeOption.attributeId })
    .from(attributeOption)
    .innerJoin(attribute, eq(attribute.id, attributeOption.attributeId))
    .where(eq(attribute.teamId, teamId));
  const options = new Map(optionRows.map((r) => [r.id, r.attributeId]));
  for (const { rule, i, hostFilter } of filtered) {
    const path = `rules.${i}.hostFilter`;
    if (rule.action.kind !== "event_type" || !roundRobin.has(rule.action.eventTypeId)) errors[path] = "Pick a round-robin event type of this team";
    const conditions = [...hostFilter.filter.conditions, ...(hostFilter.fallback?.conditions ?? [])];
    for (const c of conditions) {
      const optionIds = c.value.kind === "options" ? c.value.optionIds : [];
      if (!attributes.has(c.attributeId) || optionIds.some((id) => options.get(id) !== c.attributeId)) errors[path] = "Pick attributes of this team";
    }
    if (hostFilter.weightAttributeId && !attributes.has(hostFilter.weightAttributeId)) errors[path] = "Pick attributes of this team";
    else if (hostFilter.weightAttributeId && !selects.has(hostFilter.weightAttributeId)) errors[path] = "Weights need a single-select or multi-select attribute";
  }
  if (Object.keys(errors).length > 0) throw new RoutingError("INVALID_TARGET", errors);
}

// --- CRUD -----------------------------------------------------------------------------------

export async function createForm(
  db: Database,
  actor: TeamActor,
  teamId: string | null,
  input: RoutingFormInput,
): Promise<string> {
  const userId = actor.id;
  if (teamId !== null) await assertCanManage(db, actor, { ownerUserId: userId, teamId });
  await assertTargetsAllowed(db, { userId, teamId }, input);
  await assertHostFiltersAllowed(db, { userId, teamId }, input);
  const id = newId();
  await db.insert(routingForm).values({ id, ownerUserId: userId, teamId, ...input });
  return id;
}

export async function updateForm(
  db: Database,
  actor: TeamActor,
  formId: string,
  input: RoutingFormInput,
): Promise<void> {
  const form = await getManagedForm(db, actor, formId);
  await assertTargetsAllowed(db, { userId: form.ownerUserId, teamId: form.teamId }, input);
  await assertHostFiltersAllowed(db, { userId: form.ownerUserId, teamId: form.teamId }, input);
  await db.update(routingForm).set(input).where(eq(routingForm.id, formId));
}

/** Opens or closes a form for new responses (the builder's "Accepting responses" switch). */
export async function setFormDisabled(
  db: Database,
  actor: TeamActor,
  formId: string,
  disabled: boolean,
): Promise<void> {
  await getManagedForm(db, actor, formId);
  await db.update(routingForm).set({ disabled }).where(eq(routingForm.id, formId));
}

export async function deleteForm(db: Database, actor: TeamActor, formId: string): Promise<void> {
  await getManagedForm(db, actor, formId);
  await db.delete(routingForm).where(eq(routingForm.id, formId));
}

// --- responses (admin) ----------------------------------------------------------------------

export async function listResponses(
  db: DbOrTx,
  actor: TeamActor,
  formId: string,
  limit = 200,
): Promise<{ form: RoutingFormRow; rows: CsvResponse[] }> {
  const form = await getManagedForm(db, actor, formId);
  const rows = await db
    .select()
    .from(routingFormResponse)
    .where(eq(routingFormResponse.formId, formId))
    .orderBy(desc(routingFormResponse.createdAt), desc(routingFormResponse.id))
    .limit(limit);
  return { form, rows };
}

/** RTE-005: CSV of all responses (capped) for a form the user manages. */
export async function exportResponsesCsv(
  db: DbOrTx,
  actor: TeamActor,
  formId: string,
): Promise<{ filename: string; csv: string }> {
  const { form, rows } = await listResponses(db, actor, formId, 10_000);
  // A deleted event type is named in the exporter's language; English outside a request (tests).
  // Loaded here, not at the top: request.ts reads the session, which needs a Next server context.
  const locale = await import("@/lib/i18n/request").then((m) => m.requestLocale()).catch(() => "en" as const);
  const titles = await responseTitles(db, rows);
  return { filename: `routing-responses-${form.id}.csv`, csv: responsesCsv(form.fields, rows, titles, locale) };
}

// --- public side ----------------------------------------------------------------------------

export type PublicForm = { id: string; name: string; description: string | null; fields: RoutingField[] };

/** null for unknown and disabled forms alike. */
export async function getPublicForm(db: DbOrTx, formId: string): Promise<PublicForm | null> {
  const [form] = await db.select().from(routingForm).where(and(eq(routingForm.id, formId), eq(routingForm.disabled, false)));
  return form ? { id: form.id, name: form.name, description: form.description, fields: form.fields } : null;
}

/** The message a submission resolved to, for the headless flow's `?message=<responseId>`. */
export async function getResponseMessage(db: DbOrTx, formId: string, responseId: string): Promise<string | null> {
  const [row] = await db
    .select({ action: routingFormResponse.action })
    .from(routingFormResponse)
    .innerJoin(routingForm, and(eq(routingForm.id, routingFormResponse.formId), eq(routingForm.disabled, false)))
    .where(and(eq(routingFormResponse.id, responseId), eq(routingFormResponse.formId, formId)));
  return row?.action.kind === "message" ? row.action.message : null;
}

const UNAVAILABLE: RoutingTarget = { kind: "message", message: "This booking page is not available right now. Please contact the organizer." };

async function resolveTarget(
  db: DbOrTx,
  form: RoutingFormRow,
  action: RoutingAction,
  answers: RoutingAnswers,
  responseId: string,
): Promise<RoutingTarget> {
  if (action.kind === "message") return { kind: "message", message: action.message };
  if (action.kind === "external_url") return { kind: "redirect", url: action.url };

  // Re-checked at submit time: the event type may have been deleted or moved since the form was saved.
  const [target] = await db
    .select({ slug: eventType.slug, username: user.username, teamSlug: team.slug })
    .from(eventType)
    .innerJoin(user, eq(user.id, eventType.ownerUserId))
    .leftJoin(team, eq(team.id, eventType.teamId))
    .where(and(eq(eventType.id, action.eventTypeId), allowedEventTypes({ userId: form.ownerUserId, teamId: form.teamId })));
  const path = target && (form.teamId ? target.teamSlug && `/team/${target.teamSlug}/${target.slug}` : target.username && `/${target.username}/${target.slug}`);
  if (!target || !path) return UNAVAILABLE;

  const questions = await db.select({ key: eventTypeQuestion.key }).from(eventTypeQuestion).where(eq(eventTypeQuestion.eventTypeId, action.eventTypeId));
  return { kind: "redirect", url: bookingUrlWithPrefill(path, { questionKeys: questions.map((q) => q.key), fields: form.fields, answers, responseId }) };
}

/** Minutes after a submission before an event type route with no booking counts as "no booking" (API-014). */
export const FORM_NO_BOOKING_DELAY_MINUTES = 15;

export type SubmitDeps = {
  enqueueDelivery?: (deliveryId: string) => Promise<void>;
  /** Schedules the delayed no-booking check; defaults to the job queue. */
  enqueueJob?: (key: "formNoBooking", payload: { responseId: string }, options: { id: string; startAfter: Date }) => Promise<void>;
  /** Starts form-triggered workflows; defaults to the job queue. */
  enqueueWorkflow?: EnqueueJob;
  now?: () => number;
};

const enqueueWorkflowJob: EnqueueJob = async (key, payload, options) => {
  await enqueue(key, payload, options);
};

const enqueueNoBookingJob: NonNullable<SubmitDeps["enqueueJob"]> = async (key, payload, options) => {
  await enqueue(key, payload, options);
};

const enqueueDelivery = async (deliveryId: string): Promise<void> => {
  await enqueue("webhookDeliver", { deliveryId });
};

/**
 * RTE-002…005: validate, route, store the response with its trace and return where to send the
 * visitor. Unknown or disabled forms are NOT_FOUND; bad answers throw INVALID_ANSWERS with
 * per-field messages.
 */
export async function submitResponse(
  db: Database,
  formId: string,
  rawAnswers: unknown,
  deps: SubmitDeps = {},
  /** The submitter's zone and language as the page or the URL sent them; checked here. */
  rawSubmitter: unknown = {},
): Promise<{ responseId: string; target: RoutingTarget }> {
  const [form] = await db.select().from(routingForm).where(eq(routingForm.id, formId));
  if (!form || form.disabled) throw new RoutingError("NOT_FOUND");
  if (await bookingPaused(db, deps.now?.())) throw new RoutingError("PAUSED");

  const parsed = answersSchema(form.fields).safeParse(rawAnswers);
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const issue of parsed.error.issues) errors[issue.path.join(".")] ??= issue.message;
    throw new RoutingError("INVALID_ANSWERS", errors);
  }
  const answers = parsed.data;
  const submitter = submitterSchema.parse(rawSubmitter);
  const outcome = evaluateRouting(form, answers);
  const responseId = newId();
  const target = await resolveTarget(db, form, outcome.action, answers, responseId);
  const matched = form.rules.find((r) => r.id === outcome.matchedRuleId);
  const routed = matched?.hostFilter != null ? await loadRoutedHosts(db, form, matched, answers) : null;
  await db.insert(routingFormResponse).values({
    id: responseId,
    formId,
    answers,
    trace: outcome.trace,
    matchedRuleId: outcome.matchedRuleId,
    action: outcome.action,
    routedHosts: routed?.hosts ?? null,
    usedHostFallback: routed?.usedFallback ?? false,
    queueKey: routed?.queueKey ?? null,
    timeZone: submitter.timeZone,
    locale: submitter.locale,
  });
  // API-001: FORM_SUBMITTED webhooks. A failing subscriber setup must never fail the visitor's routing.
  await emitFormSubmitted({ db, enqueue: deps.enqueueDelivery ?? enqueueDelivery }, responseId).catch((error) =>
    logger.error("webhook.form_submitted_failed", { responseId, ...errorSummary(error) }),
  );
  // NTF-011: workflows triggered by the submission. Same rule: never fail the visitor's routing.
  await startFormWorkflows(db, deps.enqueueWorkflow ?? enqueueWorkflowJob, "form_submitted", responseId).catch((error) =>
    logger.error("workflow.form_submitted_failed", { responseId, ...errorSummary(error) }),
  );
  if (outcome.action.kind === "event_type") {
    // API-014: FORM_SUBMITTED_NO_EVENT fires later when no booking carries this response.
    const startAfter = new Date((deps.now ?? Date.now)() + FORM_NO_BOOKING_DELAY_MINUTES * 60_000);
    await (deps.enqueueJob ?? enqueueNoBookingJob)("formNoBooking", { responseId }, { id: stableJobId(`form-no-booking:${responseId}`), startAfter }).catch((error) =>
      logger.error("routing.no_booking_check_failed", { responseId, ...errorSummary(error) }),
    );
  }
  return { responseId, target };
}
