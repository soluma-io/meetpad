import { eq } from "drizzle-orm";
import type { Database } from "@/db/client";
import { outOfOffice, user } from "@/db/schema";
import { type ApiResult, bad, good, invalid } from "@/features/api/server/event-types";
import type { AuditSource } from "@/features/audit/server/source";
import { oooFormSchema } from "@/features/out-of-office/schemas";
import { createOoo, deleteOoo, listOoo, OooError, type OutOfOfficeView, updateOoo } from "@/features/out-of-office/server/service";
import { formatDate, localDateOf } from "@/lib/availability/tz";

/**
 * Out-of-office entries through the API (API-009). Stored as instants; the API speaks the
 * inclusive local dates of the subject's profile time zone, like the dashboard form.
 */

export type OooQuery = { subjectId?: string; from?: string; to?: string; now?: number };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NO_ENTRY = "No such out-of-office entry.";

async function zoneOf(db: Database, userId: string): Promise<string> {
  const [row] = await db.select({ timeZone: user.timeZone }).from(user).where(eq(user.id, userId));
  return row?.timeZone ?? "UTC";
}

export async function oooView(db: Database, entry: OutOfOfficeView) {
  const zone = await zoneOf(db, entry.userId);
  return {
    id: entry.id,
    userId: entry.userId,
    startDate: formatDate(localDateOf(entry.startAt.getTime(), zone)),
    endDate: formatDate(localDateOf(entry.endAt.getTime() - 1, zone)),
    startAt: entry.startAt.toISOString(),
    endAt: entry.endAt.toISOString(),
    reason: entry.reason,
    notes: entry.notes,
    forwardToUserId: entry.forwardToUserId,
    forwardToName: entry.forwardToName,
    createdByName: entry.createdByName,
  };
}
export type OooView = Awaited<ReturnType<typeof oooView>>;

function oooFailure(error: unknown): ApiResult<never> {
  if (!(error instanceof OooError)) throw error;
  switch (error.code) {
    case "NOT_FOUND":
      return bad("not_found", NO_ENTRY);
    case "FORBIDDEN":
      return bad("forbidden", "You can't manage that person's out-of-office entries.");
    case "OVERLAPS":
      return bad("conflict", "That overlaps another out-of-office entry.");
    case "BAD_FORWARD":
      // One answer for every reason (`mayCover`): it never says whether a stranger exists or shares a team.
      return bad("conflict", "forwardToUserId can't be named to cover.", [
        { path: "forwardToUserId", issue: "Name a teammate of the person who can still be booked, or null" },
      ]);
    case "IN_PAST":
      // Only a last day: the API saves with `pastStart`, so a first day already over is taken.
      return bad("validation_failed", "Invalid body.", [{ path: "endDate", issue: "Use today or later in the person's time zone" }]);
  }
}

/** Entries that have not ended yet, soonest first; `from` and `to` (YYYY-MM-DD) keep those overlapping them. */
export async function listApiOoo(db: Database, userId: string, query: OooQuery = {}): Promise<ApiResult<OooView[]>> {
  for (const [path, value] of [["from", query.from], ["to", query.to]] as const) {
    if (value !== undefined && !DATE.test(value)) return bad("validation_failed", "Invalid query.", [{ path, issue: "Use YYYY-MM-DD" }]);
  }
  try {
    const entries = await listOoo(db, userId, query.subjectId ?? userId, query.now ?? Date.now());
    const views = await Promise.all(entries.map((entry) => oooView(db, entry)));
    return good(views.filter((v) => (!query.from || v.endDate >= query.from) && (!query.to || v.startDate <= query.to)));
  } catch (error) {
    return oooFailure(error);
  }
}

/** Every API caller is an installed app acting for the person (API-013): the audit log says so. */
const viaApp = (actorId: string): AuditSource => ({ actor: { id: actorId }, viaApp: true });

async function viewOf(db: Database, actorId: string, subjectId: string, id: string): Promise<OooView> {
  // `now` of 0 lists past entries too, and the listing runs the service's access check.
  const entry = (await listOoo(db, actorId, subjectId, 0)).find((e) => e.id === id);
  if (!entry) throw new OooError("NOT_FOUND");
  return oooView(db, entry);
}

/**
 * An entry that ends before today (the subject's) is refused; one that began earlier is taken: an
 * absence recorded late, or copied from another system.
 */
export async function createApiOoo(db: Database, actorId: string, subjectId: string | undefined, body: unknown, now = Date.now()): Promise<ApiResult<OooView>> {
  const parsed = oooFormSchema.safeParse(body);
  if (!parsed.success) return invalid(parsed.error);
  const subject = subjectId ?? actorId;
  try {
    const id = await createOoo(db, actorId, subject, parsed.data, { now, pastStart: true }, {}, viaApp(actorId));
    return good(await viewOf(db, actorId, subject, id));
  } catch (error) {
    return oooFailure(error);
  }
}

/** The stored entry's dates, reason, notes and forwarding merged with the keys sent; a body without `forwardToUserId` leaves the cover alone. Its first day may be any day, as on create; an ended entry keeps its last day only as it is. */
export async function patchApiOoo(db: Database, actorId: string, id: string, body: unknown, now = Date.now()): Promise<ApiResult<OooView>> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return bad("validation_failed", "Send a JSON object.");
  if (!id || id.length > 64) return bad("not_found", NO_ENTRY);
  try {
    const current = await findView(db, actorId, id);
    if (!current) return bad("not_found", NO_ENTRY);
    const { startDate, endDate, reason, notes, forwardToUserId } = current;
    const parsed = oooFormSchema.safeParse({ startDate, endDate, reason, notes, forwardToUserId, ...body });
    if (!parsed.success) return invalid(parsed.error);
    // A change that doesn't send `forwardToUserId` leaves the cover as it is stored, unchecked.
    const keepCover = !Object.hasOwn(body, "forwardToUserId");
    await updateOoo(db, actorId, id, parsed.data, { now, pastStart: true }, viaApp(actorId), { keepCover });
    return good(await viewOf(db, actorId, current.userId, id));
  } catch (error) {
    return oooFailure(error);
  }
}

export async function deleteApiOoo(db: Database, actorId: string, id: string): Promise<ApiResult<null>> {
  if (!id || id.length > 64) return bad("not_found", NO_ENTRY);
  try {
    await deleteOoo(db, actorId, id, viaApp(actorId));
    return good(null);
  } catch (error) {
    return oooFailure(error);
  }
}

/** The entry with its owner, after the service's access check; null when there is no such entry. */
async function findView(db: Database, actorId: string, id: string): Promise<OooView | null> {
  const [row] = await db.select({ userId: outOfOffice.userId }).from(outOfOffice).where(eq(outOfOffice.id, id));
  if (!row) return null;
  return viewOf(db, actorId, row.userId, id);
}
