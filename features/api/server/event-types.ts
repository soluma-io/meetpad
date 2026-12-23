import { and, asc, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/db/client";
import { eventType, eventTypeHost, team } from "@/db/schema";
import { eventTypeToForm } from "@/features/event-types/form-input";
import { DEFAULT_EVENT_TYPE, eventTypeFormSchema, LOCATION_LABELS, type LocationKind } from "@/features/event-types/schemas";
import { createPrivateLink } from "@/features/event-types/server/private-links";
import {
  createEventType,
  deleteEventType,
  durationsOf,
  EventTypeError,
  type EventTypeView,
  getEventType,
  listEventTypes,
  setEventTypeEnabled,
  updateEventType,
} from "@/features/event-types/server/service";
import type { TeamActor } from "@/features/teams/server/access";
import { type ApiErrorCode, fail, issues, ok } from "@/lib/api/respond";
import type { Cipher } from "@/lib/crypto/encryption";

/** Event types with their booking links, as the REST API shows them (API-009). */

/** The body of `POST /api/v1/event-types/{id}/one-time-links`; the route and the OpenAPI fragment share it. */
export const oneTimeLinkInput = z.object({ expiresInDays: z.number().int().min(1).max(365).optional() }).strict();

type Ctx = { appUrl: string; meetingServerName: string | null; username: string | null };

const label = (kind: LocationKind, meetingServerName: string | null) =>
  kind === "meeting_server" && meetingServerName ? meetingServerName : (LOCATION_LABELS[kind] ?? kind);

export async function listApiEventTypes(db: Database, userId: string, ctx: Ctx) {
  const personal = await listEventTypes(db, userId);
  const own = personal.map((et) => ({
    id: et.id,
    title: et.title,
    slug: et.slug,
    description: et.description,
    durations: durationsOf(et),
    enabled: et.enabled,
    hidden: et.hidden,
    linkOnly: et.linkOnly,
    requiresConfirmation: et.requiresConfirmation,
    locations: et.locations.map((l) => ({ kind: l.kind, label: label(l.kind, ctx.meetingServerName) })),
    team: null as { name: string } | null,
    // Link-only event types are booked through one-time links (EVT-015), not this page.
    url: ctx.username && !et.linkOnly ? `${ctx.appUrl}/${ctx.username}/${et.slug}` : null,
    canMakeOneTimeLinks: true,
  }));
  // Team event types the person hosts (TEAM-001): their team page link.
  const teamRows = await db
    .select({ id: eventType.id, title: eventType.title, slug: eventType.slug, description: eventType.description, durationMinutes: eventType.durationMinutes, enabled: eventType.enabled, hidden: eventType.hidden, linkOnly: eventType.linkOnly, requiresConfirmation: eventType.requiresConfirmation, teamName: team.name, teamSlug: team.slug })
    .from(eventType)
    .innerJoin(team, eq(team.id, eventType.teamId))
    .innerJoin(eventTypeHost, and(eq(eventTypeHost.eventTypeId, eventType.id), eq(eventTypeHost.userId, userId)))
    .where(isNotNull(eventType.teamId))
    .orderBy(asc(team.name), asc(eventType.position));
  const teams = teamRows.map((r) => ({
    id: r.id,
    title: r.title,
    slug: r.slug,
    description: r.description,
    durations: [r.durationMinutes],
    enabled: r.enabled,
    hidden: r.hidden,
    linkOnly: r.linkOnly,
    requiresConfirmation: r.requiresConfirmation,
    locations: [] as { kind: LocationKind; label: string }[],
    team: { name: r.teamName },
    url: !r.linkOnly ? `${ctx.appUrl}/team/${r.teamSlug}/${r.slug}` : null,
    canMakeOneTimeLinks: false,
  }));
  return [...own, ...teams];
}

/** A single-use booking link (EVT-015) for one of the person's own event types, or null. */
export async function makeOneTimeLink(db: Database, cipher: Cipher, userId: string, eventTypeId: string, ctx: Ctx, expiresAt: Date | null): Promise<{ url: string; expiresAt: string | null } | null> {
  if (!ctx.username || !eventTypeId || eventTypeId.length > 64) return null;
  const et = await getEventType(db, userId, eventTypeId);
  if (!et || et.teamId) return null;
  const token = await createPrivateLink(db, cipher, userId, eventTypeId, expiresAt);
  return { url: `${ctx.appUrl}/${ctx.username}/${et.slug}?link=${encodeURIComponent(token)}`, expiresAt: expiresAt?.toISOString() ?? null };
}

// ---------------------------------------------------------------------------- writes (API-009)

/** A service answer the route turns into the envelope: data, or an error code with its message. */
export type ApiResult<T> = { ok: true; data: T } | { ok: false; code: ApiErrorCode; message: string; details?: { path: string; issue: string }[] };

export const good = <T>(data: T): ApiResult<T> => ({ ok: true, data });
export const bad = (code: ApiErrorCode, message: string, details?: { path: string; issue: string }[]): ApiResult<never> => ({ ok: false, code, message, details });

/** The answer as a response; `status` is the success status. */
export function respond<T>(request: Request, result: ApiResult<T>, status = 200): Response {
  return result.ok ? ok(request, result.data, { status }) : fail(request, result.code, result.message, { details: result.details });
}

export const invalid = (error: z.ZodError) =>
  bad("validation_failed", "Invalid body.", issues(error).map((d) => ({ ...d, path: PRICE_PATHS[d.path] ?? d.path })));

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The API's price (PAY-002): `{ amount, currency }` in minor units, or null for free. The form keeps
 * it as two fields, `priceAmount` and `priceCurrency`, which the API neither shows nor takes.
 */
export const apiPriceInput = z.object({ amount: z.number().int(), currency: z.string().max(3) }).strict().nullable();

const priceFields = (price: z.infer<typeof apiPriceInput>) => ({ priceAmount: price?.amount ?? null, priceCurrency: price?.currency ?? null });

/** The form's price errors under the API's names: `priceAmount` → `price.amount`, `priceCurrency` → `price.currency`. */
const PRICE_PATHS: Record<string, string> = { priceAmount: "price.amount", priceCurrency: "price.currency" };

/**
 * Splits `enabled` (a switch, not a form field) from the form fields of a body, and turns `price`
 * into the form's two price fields.
 */
export function splitBody(body: unknown): ApiResult<{ form: Record<string, unknown>; enabled: boolean | undefined }> {
  if (!isRecord(body)) return bad("validation_failed", "Send a JSON object.");
  const { enabled, price, priceAmount: _amount, priceCurrency: _currency, ...form } = body;
  if (enabled !== undefined && typeof enabled !== "boolean") return bad("validation_failed", "Invalid body.", [{ path: "enabled", issue: "Expected true or false" }]);
  if (price === undefined) return good({ form, enabled });
  const parsed = apiPriceInput.safeParse(price);
  if (!parsed.success) return bad("validation_failed", "Invalid body.", issues(parsed.error).map((d) => ({ ...d, path: d.path === "(body)" ? "price" : `price.${d.path}` })));
  return good({ form: { ...form, ...priceFields(parsed.data) }, enabled });
}

/** What a PATCH starts from: the stored form, and the one field `eventTypeToForm` leaves out. */
export const currentForm = (et: EventTypeView) => ({ ...eventTypeToForm(et), maxActiveBookingsPerBooker: et.maxActiveBookingsPerBooker });

/** The create body over the editor's defaults, so a client names only what differs. */
export const createForm = (form: Record<string, unknown>) => eventTypeFormSchema.safeParse({ ...DEFAULT_EVENT_TYPE, ...form });

type ViewCtx = Pick<Ctx, "appUrl" | "username">;

/** The editor's form values plus what the list does not show: every option of the event type. */
export function eventTypeView(et: EventTypeView, ctx: ViewCtx) {
  const { priceAmount, priceCurrency, ...form } = currentForm(et);
  return {
    id: et.id,
    enabled: et.enabled,
    parentId: et.parentId,
    lockedFields: et.lockedFields,
    ...form,
    price: priceAmount !== null && priceAmount !== undefined && priceCurrency ? { amount: priceAmount, currency: priceCurrency } : null,
    url: ctx.username && !et.teamId && !et.linkOnly ? `${ctx.appUrl}/${ctx.username}/${et.slug}` : null,
  };
}

function eventTypeFailure(error: unknown): ApiResult<never> {
  if (!(error instanceof EventTypeError)) throw error;
  if (error.code === "NOT_FOUND") return bad("not_found", "No such event type of yours.");
  if (error.code === "SLUG_TAKEN") return bad("conflict", "You already have an event type with that slug.");
  if (error.code === "HAS_UPCOMING_BOOKINGS") return bad("conflict", "This event type has upcoming bookings. Cancel them or turn it off instead.");
  if (error.code === "MANAGED_COPY") return bad("forbidden", "Your team manages this event type: only the team's managers can delete it. You can turn it off.");
  return bad("validation_failed", "Invalid body.", [{ path: "scheduleId", issue: "No such schedule of yours" }]);
}

export async function getApiEventType(db: Database, userId: string, id: string, ctx: ViewCtx) {
  if (!id || id.length > 64) return null;
  const et = await getEventType(db, userId, id);
  return et ? eventTypeView(et, ctx) : null;
}

export async function createApiEventType(db: Database, userId: string, body: unknown, ctx: ViewCtx) {
  const split = splitBody(body);
  if (!split.ok) return split;
  const parsed = createForm(split.data.form);
  if (!parsed.success) return invalid(parsed.error);
  try {
    const id = await createEventType(db, userId, parsed.data, { defaultReminder: true });
    if (split.data.enabled === false) await setEventTypeEnabled(db, userId, id, false);
    return good((await getApiEventType(db, userId, id, ctx))!);
  } catch (error) {
    return eventTypeFailure(error);
  }
}

/** Only the keys sent change; the questions, locations and every other option stay as stored. */
export async function patchApiEventType(db: Database, userId: string, id: string, body: unknown, ctx: ViewCtx) {
  const split = splitBody(body);
  if (!split.ok) return split;
  const current = id && id.length <= 64 ? await getEventType(db, userId, id) : null;
  if (!current) return bad("not_found", "No such event type of yours.");
  const parsed = eventTypeFormSchema.safeParse({ ...currentForm(current), ...split.data.form });
  if (!parsed.success) return invalid(parsed.error);
  try {
    await updateEventType(db, userId, id, parsed.data);
    if (split.data.enabled !== undefined) await setEventTypeEnabled(db, userId, id, split.data.enabled);
    return good((await getApiEventType(db, userId, id, ctx))!);
  } catch (error) {
    return eventTypeFailure(error);
  }
}

/** Ownership first, so another person's event type is `not_found` whether or not it has bookings. */
export async function deleteApiEventType(db: Database, actor: TeamActor, id: string, now: number) {
  if (!id || id.length > 64 || !(await getEventType(db, actor.id, id))) return bad("not_found", "No such event type of yours.");
  try {
    await deleteEventType(db, actor, id, now);
    return good(null);
  } catch (error) {
    return eventTypeFailure(error);
  }
}
