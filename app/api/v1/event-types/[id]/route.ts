import { getDb } from "@/db/client";
import { deleteApiEventType, getApiEventType, patchApiEventType, respond } from "@/features/api/server/event-types";
import { actorOf, apiContext, fail, ok, withCaller } from "@/features/api/server/route-kit";
import { readJson } from "@/lib/api/respond";

export const dynamic = "force-dynamic";

/** GET /api/v1/event-types/{id} (event_types:read): one of your own event types with every option. */
export async function GET(request: Request, ctx: RouteContext<"/api/v1/event-types/[id]">) {
  const { id } = await ctx.params;
  return withCaller(request, "event_types:read", async (caller) => {
    const view = await getApiEventType(getDb(), caller.user.id, id, await apiContext(caller));
    return view ? ok(request, view) : fail(request, "not_found", "No such event type of yours.");
  });
}

/** PATCH /api/v1/event-types/{id} (event_types:write): only the fields sent change. */
export async function PATCH(request: Request, ctx: RouteContext<"/api/v1/event-types/[id]">) {
  const { id } = await ctx.params;
  return withCaller(request, "event_types:write", async (caller) => {
    const body = await readJson(request, 64 * 1024);
    if (body === undefined) return fail(request, "validation_failed", "Send a JSON body of at most 64 KB.");
    return respond(request, await patchApiEventType(getDb(), caller.user.id, id, body, await apiContext(caller)));
  });
}

/**
 * DELETE /api/v1/event-types/{id} (event_types:write): refused while it has upcoming bookings, and
 * (403) for a team's managed copy unless the caller manages that team.
 */
export async function DELETE(request: Request, ctx: RouteContext<"/api/v1/event-types/[id]">) {
  const { id } = await ctx.params;
  return withCaller(request, "event_types:write", async (caller) => respond(request, await deleteApiEventType(getDb(), actorOf(caller), id, (await apiContext(caller)).now)));
}
