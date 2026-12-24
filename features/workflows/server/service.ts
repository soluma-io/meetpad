import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import type { Database } from "@/db/client";
import { eventType, routingForm, workflow, workflowStep } from "@/db/schema";
import type { WorkflowStepConfig } from "@/db/schema/automation";
import { getManagedForm, RoutingError } from "@/features/routing-forms/server/service";
import { TeamError } from "@/features/teams/server/access";
import { type TeamActor, isAdmin, requireTeamFor } from "@/features/teams/server/actor";
import { generateWebhookSecret, sealSecret } from "@/features/webhooks/server/scoped";
import type { Cipher } from "@/lib/crypto/encryption";
import { newId } from "@/lib/ids";
import { allowsTrigger, DEFAULT_REMINDER, type FormTrigger, fromLegacyForm, isLegacyForm, type WorkflowForm, type WorkflowInput, type WorkflowScopeKind, type WorkflowStepInput } from "../schemas";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type WorkflowRow = typeof workflow.$inferSelect;
export type WorkflowStepRow = typeof workflowStep.$inferSelect;

/** A step as pages see it: a webhook step's sealed secret never leaves the server. */
export type WorkflowStepView = Omit<WorkflowStepRow, "config"> & { config: Exclude<WorkflowStepConfig, { sealedSecret: string }> | { url: string } };
export type WorkflowView = WorkflowRow & { steps: WorkflowStepView[] };

export type WorkflowScope = { kind: WorkflowScopeKind; id: string };
export type NewSecret = { position: number; secret: string };

/** FORBIDDEN: a webhook step added or changed by someone other than an admin. */
export class WorkflowError extends Error {
  constructor(public readonly code: "NOT_FOUND" | "INVALID_SCOPE" | "FORBIDDEN") {
    super(code);
    this.name = "WorkflowError";
  }
}

/**
 * The deprecated single-email columns, kept as a write-only mirror of the first email step until
 * the schema task drops them. Nothing reads them.
 */
export function legacyMirror(input: Pick<WorkflowInput, "steps">): Pick<WorkflowRow, "recipient" | "address" | "subject" | "body"> {
  const first = input.steps.find((s) => s.kind === "email");
  return first?.kind === "email"
    ? { recipient: first.recipient, address: first.address, subject: first.subject, body: first.body }
    : { recipient: "host", address: null, subject: "-", body: "-" };
}

const stepConfig = (step: WorkflowStepInput, sealedSecret: string | null): WorkflowStepConfig => {
  switch (step.kind) {
    case "email":
      return {
        recipient: step.recipient,
        address: step.address,
        subject: step.subject,
        body: step.body,
        ...(step.senderName ? { senderName: step.senderName } : {}),
        ...(step.attachIcs ? { attachIcs: true } : {}),
      };
    case "sms":
      return { recipient: step.recipient, number: step.number, phoneQuestionKey: step.phoneQuestionKey, body: step.body };
    case "webhook":
      return { url: step.url, sealedSecret: sealedSecret! };
    case "delay":
      return { minutes: step.minutes };
    case "filter":
      return { match: step.match, conditions: step.conditions };
  }
};

/** Replaces a workflow's steps. A step whose id matches an existing step of this workflow keeps its row id and webhook secret. */
async function replaceSteps(tx: Tx, cipher: Cipher | undefined, workflowId: string, steps: readonly WorkflowStepInput[]): Promise<NewSecret[]> {
  const existing = new Map((await tx.select().from(workflowStep).where(eq(workflowStep.workflowId, workflowId))).map((s) => [s.id, s]));
  await tx.delete(workflowStep).where(eq(workflowStep.workflowId, workflowId));
  const secrets: NewSecret[] = [];
  const used = new Set<string>();
  const rows: (typeof workflowStep.$inferInsert)[] = steps.map((step, position) => {
    const previous = step.id && !used.has(step.id) ? existing.get(step.id) : undefined;
    const kept = previous && previous.kind === step.kind ? previous : undefined;
    const id = kept ? kept.id : newId();
    used.add(id);
    let sealed: string | null = null;
    if (step.kind === "webhook") {
      if (kept) sealed = (kept.config as { sealedSecret: string }).sealedSecret;
      else {
        if (!cipher) throw new Error("A cipher is needed to create a webhook step");
        const secret = generateWebhookSecret();
        sealed = sealSecret(cipher, id, secret);
        secrets.push({ position, secret });
      }
    }
    return { id, workflowId, position, kind: step.kind, config: stepConfig(step, sealed) };
  });
  await tx.insert(workflowStep).values(rows);
  return secrets;
}

const stepInput = (row: WorkflowStepRow): WorkflowStepInput => {
  const config = row.config as Record<string, unknown>;
  const { sealedSecret: _sealed, ...rest } = config;
  return { kind: row.kind, id: row.id, ...rest } as WorkflowStepInput;
};

/** NTF-006: every new event type starts with a 24-hour reminder to attendees. */
export async function createDefaultReminder(tx: Tx | Database, ownerUserId: string, eventTypeId: string): Promise<void> {
  const id = newId();
  const input = fromLegacyForm(DEFAULT_REMINDER);
  await tx.insert(workflow).values({ id, ownerUserId, eventTypeId, ...DEFAULT_REMINDER, isDefault: true });
  await tx.insert(workflowStep).values({ id: newId(), workflowId: id, position: 0, kind: "email", config: stepConfig(input.steps[0], null) });
}

/** NTF-006/007: teams start with the 24-hour reminder for all their event types. */
export async function createTeamDefaultReminder(tx: Tx | Database, ownerUserId: string, teamId: string): Promise<void> {
  const id = newId();
  const input = fromLegacyForm(DEFAULT_REMINDER);
  await tx.insert(workflow).values({ id, ownerUserId, teamId, ...DEFAULT_REMINDER, isDefault: true });
  await tx.insert(workflowStep).values({ id: newId(), workflowId: id, position: 0, kind: "email", config: stepConfig(input.steps[0], null) });
}

/**
 * Personal event types only: a team event type's `owner_user_id` is just its creator, whose role
 * may have changed since — team workflows (with a live role check) cover team event types.
 */
async function assertEventTypeOwned(db: Database, userId: string, eventTypeId: string) {
  const [row] = await db
    .select({ id: eventType.id })
    .from(eventType)
    .where(and(eq(eventType.id, eventTypeId), eq(eventType.ownerUserId, userId), isNull(eventType.teamId)));
  if (!row) throw new WorkflowError("NOT_FOUND");
}

async function withSteps(db: Database, rows: WorkflowRow[]): Promise<WorkflowView[]> {
  if (rows.length === 0) return [];
  const steps = await db
    .select()
    .from(workflowStep)
    .where(
      inArray(
        workflowStep.workflowId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(workflowStep.position));
  return rows.map((row) => ({
    ...row,
    steps: steps
      .filter((s) => s.workflowId === row.id)
      .map((s) => (s.kind === "webhook" ? { ...s, config: { url: (s.config as { url: string }).url } } : s)),
  }));
}

export async function listWorkflows(db: Database, userId: string, eventTypeId: string): Promise<WorkflowView[]> {
  const rows = await db
    .select()
    .from(workflow)
    .where(and(eq(workflow.ownerUserId, userId), eq(workflow.eventTypeId, eventTypeId)))
    .orderBy(asc(workflow.createdAt));
  return withSteps(db, rows);
}

/** Workflows hanging off one routing form, for the form's managers. */
export async function listFormWorkflows(db: Database, actor: TeamActor, formId: string): Promise<WorkflowView[]> {
  await assertScope(db, actor, { kind: "routing_form", id: formId });
  return withSteps(db, await db.select().from(workflow).where(eq(workflow.routingFormId, formId)).orderBy(asc(workflow.createdAt)));
}

/** Throws NOT_FOUND unless the actor may manage workflows in this scope. */
async function assertScope(db: Database, actor: TeamActor, scope: WorkflowScope): Promise<void> {
  try {
    if (scope.kind === "event_type") await assertEventTypeOwned(db, actor.id, scope.id);
    else if (scope.kind === "team") await requireTeamFor(db, actor, scope.id, "manage");
    else await getManagedForm(db, actor, scope.id);
  } catch (error) {
    if (error instanceof WorkflowError) throw error;
    if (error instanceof TeamError || error instanceof RoutingError) throw new WorkflowError("NOT_FOUND");
    throw error;
  }
}

const scopeOf = (row: Pick<WorkflowRow, "eventTypeId" | "teamId" | "routingFormId">): WorkflowScope | null =>
  row.eventTypeId ? { kind: "event_type", id: row.eventTypeId } : row.teamId ? { kind: "team", id: row.teamId } : row.routingFormId ? { kind: "routing_form", id: row.routingFormId } : null;

/**
 * The workflow, if the actor may manage it: a personal one by its owner, a team one (NTF-007) by
 * an admin or a manager of the team, a form one by whoever manages the form.
 */
async function manageable(db: Database, actor: TeamActor, id: string): Promise<WorkflowRow> {
  const [row] = await db.select().from(workflow).where(eq(workflow.id, id));
  if (!row) throw new WorkflowError("NOT_FOUND");
  const scope = scopeOf(row);
  if (!scope) throw new WorkflowError("NOT_FOUND");
  if (scope.kind === "event_type" && row.ownerUserId !== actor.id) throw new WorkflowError("NOT_FOUND");
  await assertScope(db, actor, scope);
  return row;
}

/**
 * Webhook steps post booking data to an address, so only admins add or change them. Anyone else
 * may keep a webhook step an admin made (same step, same address) or remove it, never add one.
 */
async function assertWebhookSteps(
  db: Database,
  actor: TeamActor,
  workflowId: string | null,
  steps: readonly WorkflowStepInput[],
): Promise<void> {
  const hooks = steps.filter((s): s is Extract<WorkflowStepInput, { kind: "webhook" }> => s.kind === "webhook");
  if (!hooks.length || isAdmin(actor)) return;
  const existing = workflowId ? await db.select().from(workflowStep).where(and(eq(workflowStep.workflowId, workflowId), eq(workflowStep.kind, "webhook"))) : [];
  const kept = new Map(existing.map((row) => [row.id, (row.config as { url: string }).url]));
  for (const step of hooks) {
    if (!step.id || kept.get(step.id) !== step.url) throw new WorkflowError("FORBIDDEN");
    kept.delete(step.id);
  }
}

/**
 * The multi-step save path: creates (`workflowId` null) or replaces a workflow and its steps in
 * one transaction. Only new webhook secrets are returned, once; editing other steps never re-keys one.
 */
export async function saveWorkflowSteps(
  db: Database,
  cipher: Cipher | undefined,
  actor: TeamActor,
  scope: WorkflowScope,
  workflowId: string | null,
  input: WorkflowInput,
): Promise<{ id: string; secrets: NewSecret[] }> {
  if (!allowsTrigger(scope.kind, input.trigger)) throw new WorkflowError("INVALID_SCOPE");
  await assertScope(db, actor, scope);
  if (workflowId) {
    const existing = await manageable(db, actor, workflowId);
    const current = scopeOf(existing);
    if (current?.kind !== scope.kind || current.id !== scope.id) throw new WorkflowError("NOT_FOUND");
  }
  await assertWebhookSteps(db, actor, workflowId, input.steps);
  const fields = { name: input.name, trigger: input.trigger, offsetMinutes: input.offsetMinutes, enabled: input.enabled, ...legacyMirror(input) };
  return db.transaction(async (tx) => {
    let id = workflowId;
    if (id) await tx.update(workflow).set(fields).where(eq(workflow.id, id));
    else {
      id = newId();
      const target = scope.kind === "event_type" ? { eventTypeId: scope.id } : scope.kind === "team" ? { teamId: scope.id } : { routingFormId: scope.id };
      await tx.insert(workflow).values({ id, ownerUserId: actor.id, ...target, ...fields });
    }
    return { id, secrets: await replaceSteps(tx, cipher, id, input.steps) };
  });
}

/**
 * A legacy single-email form edits the first email step in place; any other steps (and their
 * webhook secrets) stay as they are.
 */
async function mergeLegacy(db: Database, workflowId: string, form: WorkflowForm): Promise<WorkflowInput> {
  const legacy = fromLegacyForm(form);
  const rows = await db.select().from(workflowStep).where(eq(workflowStep.workflowId, workflowId)).orderBy(asc(workflowStep.position));
  const first = rows.find((r) => r.kind === "email");
  if (!first) return { ...legacy, steps: [legacy.steps[0], ...rows.map(stepInput)] };
  const [email] = legacy.steps;
  return { ...legacy, steps: rows.map((r) => (r.id === first.id ? { ...email, id: r.id } : stepInput(r))) };
}

export async function createWorkflow(
  db: Database,
  actor: TeamActor,
  eventTypeId: string,
  input: WorkflowForm | WorkflowInput,
  cipher?: Cipher,
): Promise<string> {
  const full = isLegacyForm(input) ? fromLegacyForm(input) : input;
  return (await saveWorkflowSteps(db, cipher, actor, { kind: "event_type", id: eventTypeId }, null, full)).id;
}

export async function updateWorkflow(
  db: Database,
  actor: TeamActor,
  id: string,
  input: WorkflowForm | WorkflowInput,
  cipher?: Cipher,
): Promise<void> {
  const row = await manageable(db, actor, id);
  const scope = scopeOf(row)!;
  const full = isLegacyForm(input) ? await mergeLegacy(db, id, input) : input;
  await saveWorkflowSteps(db, cipher, actor, scope, id, full);
}

export async function setWorkflowEnabled(db: Database, actor: TeamActor, id: string, enabled: boolean): Promise<void> {
  await manageable(db, actor, id);
  await db.update(workflow).set({ enabled }).where(eq(workflow.id, id));
}

export async function deleteWorkflow(db: Database, actor: TeamActor, id: string): Promise<void> {
  await manageable(db, actor, id);
  await db.delete(workflow).where(eq(workflow.id, id));
}

/**
 * Copies a workflow the caller may manage into the same scope as "Copy of <name>", disabled, with
 * copies of its steps. A webhook step gets a new secret (a secret is never copied), so a workflow
 * with one needs the cipher.
 */
export async function duplicateWorkflow(
  db: Database,
  actor: TeamActor,
  id: string,
  cipher?: Cipher,
): Promise<{ id: string; secrets: NewSecret[] }> {
  const source = await manageable(db, actor, id);
  const rows = await db.select().from(workflowStep).where(eq(workflowStep.workflowId, id)).orderBy(asc(workflowStep.position));
  // Without ids the copy's steps are all new rows, and webhook steps get fresh secrets.
  const steps = rows.map((row) => ({ ...stepInput(row), id: undefined }) as WorkflowStepInput);
  await assertWebhookSteps(db, actor, null, steps);
  const scope = scopeOf(source)!;
  const target = scope.kind === "event_type" ? { eventTypeId: scope.id } : scope.kind === "team" ? { teamId: scope.id } : { routingFormId: scope.id };
  return db.transaction(async (tx) => {
    const copyId = newId();
    await tx.insert(workflow).values({
      id: copyId,
      ownerUserId: actor.id,
      ...target,
      name: `Copy of ${source.name}`.slice(0, 100),
      trigger: source.trigger,
      offsetMinutes: source.offsetMinutes,
      enabled: false,
      ...legacyMirror({ steps }),
    });
    return { id: copyId, secrets: await replaceSteps(tx, cipher, copyId, steps) };
  });
}

/** NTF-007: team workflows apply to every event type of the team (and managed copies). */
export async function listTeamWorkflows(db: Database, actor: TeamActor, teamId: string): Promise<WorkflowView[]> {
  await requireTeamFor(db, actor, teamId, "manage");
  return withSteps(db, await db.select().from(workflow).where(eq(workflow.teamId, teamId)).orderBy(asc(workflow.createdAt)));
}

export async function createTeamWorkflow(
  db: Database,
  actor: TeamActor,
  teamId: string,
  input: WorkflowForm | WorkflowInput,
  cipher?: Cipher,
): Promise<string> {
  await requireTeamFor(db, actor, teamId, "manage");
  const full = isLegacyForm(input) ? fromLegacyForm(input) : input;
  return (await saveWorkflowSteps(db, cipher, actor, { kind: "team", id: teamId }, null, full)).id;
}

/** Only this scope's workflows: guards update/delete against ids from another scope. */
export async function workflowScope(db: Database, id: string): Promise<{ eventTypeId: string | null; teamId: string | null; routingFormId: string | null } | null> {
  const [row] = await db
    .select({ eventTypeId: workflow.eventTypeId, teamId: workflow.teamId, routingFormId: workflow.routingFormId })
    .from(workflow)
    .where(eq(workflow.id, id));
  return row ?? null;
}

/**
 * Enabled workflows for a booking of this event type: its own, plus its team's (NTF-007) — for a
 * managed copy, the template's team.
 */
export async function activeWorkflows(db: Database, eventTypeId: string): Promise<WorkflowRow[]> {
  const [et] = await db.select({ teamId: eventType.teamId, parentId: eventType.parentId }).from(eventType).where(eq(eventType.id, eventTypeId));
  const [parent] = et?.parentId ? await db.select({ teamId: eventType.teamId }).from(eventType).where(eq(eventType.id, et.parentId)) : [];
  const teams = [et?.teamId, parent?.teamId].filter((t): t is string => Boolean(t));
  return db
    .select()
    .from(workflow)
    .where(and(eq(workflow.enabled, true), or(eq(workflow.eventTypeId, eventTypeId), teams.length ? inArray(workflow.teamId, teams) : undefined)));
}

/** Enabled workflows with this form trigger on a routing form, plus its team's (NTF-011). */
export async function activeFormWorkflows(db: Database, formId: string, trigger: FormTrigger): Promise<WorkflowRow[]> {
  const [form] = await db.select({ teamId: routingForm.teamId }).from(routingForm).where(eq(routingForm.id, formId));
  if (!form) return [];
  return db
    .select()
    .from(workflow)
    .where(
      and(eq(workflow.enabled, true), eq(workflow.trigger, trigger), or(eq(workflow.routingFormId, formId), form.teamId ? eq(workflow.teamId, form.teamId) : undefined)),
    )
    .orderBy(asc(workflow.createdAt));
}
