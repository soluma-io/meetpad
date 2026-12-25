import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { user as userTable } from "@/db/schema";
import { bucketFor, dayCount, rangeOf } from "@/features/insights/range";
import { INSIGHTS_COLUMNS, INSIGHTS_KINDS, type InsightsKind, insightsFilterSchema } from "@/features/insights/schemas";
import { toCsv } from "@/features/insights/server/csv";
import { bookingsOverTime, busiest, byEventType, byMember, cancellationReasons, kpis } from "@/features/insights/server/queries";
import { routingByHost, routingByRoute, routingFunnel } from "@/features/insights/server/routing";
import { resolveScope } from "@/features/insights/server/scope";
import { TeamError } from "@/features/teams/server/access";
import { sessionActor } from "@/features/teams/server/actor";
import { requireUser } from "@/lib/auth/session";
import { requestLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

type Rows = Record<string, string | number | null>[];

/** CSV download of one insights table (INS-004), for the viewer's own bookings or, for team admins, the team's. */
export async function GET(request: Request, ctx: RouteContext<"/api/insights/[kind]">) {
  const actor = await requireUser();
  const { kind } = await ctx.params;
  if (!(INSIGHTS_KINDS as readonly string[]).includes(kind)) return new Response("Not found", { status: 404 });
  const parsed = insightsFilterSchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return new Response(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n"), { status: 400 });
  const filter = parsed.data;
  const db = getDb();
  try {
    const scope = await resolveScope(db, sessionActor(actor), filter);
    const [row] = await db.select({ tz: userTable.timeZone }).from(userTable).where(eq(userTable.id, actor.id));
    const range = { ...rangeOf(filter.from, filter.to, row?.tz ?? "UTC"), now: Date.now() };
    const rows = await tableFor(kind as InsightsKind, db, scope, range, filter.eventTypeId, filter.formId, bucketFor(dayCount(filter.from, filter.to)));
    return new Response(toCsv(rows, INSIGHTS_COLUMNS[kind as InsightsKind]), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="insights-${kind}-${filter.from}-${filter.to}.csv"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof TeamError) {
      if (error.code === "FORBIDDEN") return new Response("Forbidden", { status: 403 });
      return new Response("Not found", { status: 404 });
    }
    throw error;
  }
}

async function tableFor(
  kind: InsightsKind,
  db: ReturnType<typeof getDb>,
  scope: Awaited<ReturnType<typeof resolveScope>>,
  range: Parameters<typeof kpis>[2],
  eventTypeId: string | null,
  formId: string | null,
  bucket: "day" | "week" | "month",
): Promise<Rows> {
  switch (kind) {
    case "kpis":
      return [await kpis(db, scope, range, eventTypeId)];
    case "over-time":
      return bookingsOverTime(db, scope, range, eventTypeId, bucket);
    case "members":
      return byMember(db, scope, range, eventTypeId);
    case "event-types":
      return byEventType(db, scope, range, eventTypeId);
    case "busiest":
      return busiest(db, scope, range, eventTypeId);
    case "cancellations":
      // The app's own reasons in the downloader's language; English outside a request.
      return cancellationReasons(db, scope, range, eventTypeId, await requestLocale().catch(() => "en"));
    case "routing-forms":
      return routingFunnel(db, scope, range, formId);
    case "routing-routes":
      return routingByRoute(db, scope, range, formId);
    case "routing-hosts":
      return routingByHost(db, scope, range, formId);
  }
}
