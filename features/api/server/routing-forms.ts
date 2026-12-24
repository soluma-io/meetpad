import { and, desc, eq, gte, inArray, lt, or, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { Database } from "@/db/client";
import { booking, routingFormResponse } from "@/db/schema";
import { decodeCursor, encodeCursor } from "@/features/api/server/bookings";
import { type ApiResult, bad, good } from "@/features/api/server/event-types";
import { getManagedForm, listForms, RoutingError, type RoutingFormRow } from "@/features/routing-forms/server/service";
import type { TeamActor } from "@/features/teams/server/access";

/** Routing forms and their responses through the API (API-009), for the people who manage them. */

const NO_FORM = "No such routing form.";

export type Page = { limit: number; cursor?: string };

/**
 * The rows older than a cursor, for a newest-first listing. Times compare at the millisecond
 * the cursor carries, since the column keeps microseconds.
 */
function olderThan(createdAt: PgColumn, idColumn: PgColumn, after: { start: Date; id: string }): SQL {
  const at = sql`date_trunc('milliseconds', ${createdAt})`;
  const cursor = sql`${after.start.toISOString()}::timestamptz`;
  return or(sql`${at} < ${cursor}`, and(sql`${at} = ${cursor}`, lt(idColumn, after.id)))!;
}

const newestFirst = (createdAt: PgColumn, idColumn: PgColumn) => [desc(sql`date_trunc('milliseconds', ${createdAt})`), desc(idColumn)];

function failure(error: unknown): ApiResult<never> {
  if (error instanceof RoutingError && error.code === "NOT_FOUND") return bad("not_found", NO_FORM);
  throw error;
}

const summary = (form: RoutingFormRow, teamName: string | null) => ({
  id: form.id,
  name: form.name,
  description: form.description,
  teamId: form.teamId,
  teamName,
  disabled: form.disabled,
  createdAt: form.createdAt.toISOString(),
});

/** The forms the caller manages: their own and those of teams they administer, newest first. */
export async function listApiForms(db: Database, actor: TeamActor) {
  return good((await listForms(db, actor)).map((form) => summary(form, form.teamName)));
}

/** Fields, rules (with their host filters) and the fallback. */
export async function getApiForm(db: Database, actor: TeamActor, formId: string) {
  if (!formId || formId.length > 64) return bad("not_found", NO_FORM);
  try {
    const form = await getManagedForm(db, actor, formId);
    return good({ ...summary(form, null), fields: form.fields, rules: form.rules, fallback: form.fallback });
  } catch (error) {
    return failure(error);
  }
}

export type ResponsesQuery = Page & { from?: Date; to?: Date };

/** Newest first, cursor-paginated on `(created_at, id)`; `from` is inclusive and `to` exclusive. */
export async function listApiResponses(db: Database, actor: TeamActor, formId: string, query: ResponsesQuery) {
  const after = query.cursor ? decodeCursor(query.cursor) : null;
  if (query.cursor && !after) return bad("validation_failed", "Invalid cursor.");
  if (!formId || formId.length > 64) return bad("not_found", NO_FORM);
  try {
    await getManagedForm(db, actor, formId);
    const rows = await db
      .select()
      .from(routingFormResponse)
      .where(
        and(
          eq(routingFormResponse.formId, formId),
          query.from ? gte(routingFormResponse.createdAt, query.from) : undefined,
          query.to ? lt(routingFormResponse.createdAt, query.to) : undefined,
          after ? olderThan(routingFormResponse.createdAt, routingFormResponse.id, after) : undefined,
        ),
      )
      .orderBy(...newestFirst(routingFormResponse.createdAt, routingFormResponse.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const booked =
      page.length === 0
        ? []
        : await db
            .select({ responseId: booking.routingFormResponseId, uid: booking.uid })
            .from(booking)
            .where(inArray(booking.routingFormResponseId, page.map((r) => r.id)));
    const uidOf = new Map(booked.map((b) => [b.responseId, b.uid]));
    const last = page.at(-1);
    return good({
      responses: page.map((r) => ({
        id: r.id,
        createdAt: r.createdAt.toISOString(),
        answers: r.answers,
        trace: r.trace,
        action: r.action,
        matchedRuleId: r.matchedRuleId,
        routedHosts: r.routedHosts,
        usedHostFallback: r.usedHostFallback,
        bookingUid: uidOf.get(r.id) ?? null,
        timeZone: r.timeZone,
        locale: r.locale,
      })),
      nextCursor: rows.length > query.limit && last ? encodeCursor(last.createdAt, last.id) : null,
    });
  } catch (error) {
    return failure(error);
  }
}
