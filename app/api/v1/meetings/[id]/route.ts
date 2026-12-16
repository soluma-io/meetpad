import { getDb } from "@/db/client";
import { apiMeetingDeps } from "@/features/api/server/meeting-runtime";
import { cancelApiMeeting, getApiMeeting, updateApiMeeting, updateMeetingInput } from "@/features/api/server/meetings";
import { fail, ok, withCaller } from "@/features/api/server/route-kit";
import { issues, readJson } from "@/lib/api/respond";
import { getEnv } from "@/lib/env";

export const dynamic = "force-dynamic";

/** GET /api/v1/meetings/{id} (meetings:write): one of the caller's rooms, by the room id in its link. */
export async function GET(request: Request, ctx: RouteContext<"/api/v1/meetings/[id]">) {
  const { id } = await ctx.params;
  return withCaller(request, "meetings:write", async (caller) => {
    const meeting = await getApiMeeting(getDb(), caller.user.id, id, getEnv().meetingServer?.name);
    return meeting ? ok(request, meeting) : fail(request, "not_found", "No such room of yours.");
  });
}

/** PATCH /api/v1/meetings/{id} {title?, start?, end?}: moves or renames the room (its event moved). */
export async function PATCH(request: Request, ctx: RouteContext<"/api/v1/meetings/[id]">) {
  const { id } = await ctx.params;
  return withCaller(request, "meetings:write", async (caller) => {
    const parsed = updateMeetingInput.safeParse(await readJson(request));
    if (!parsed.success) return fail(request, "validation_failed", "Invalid body.", { details: issues(parsed.error) });
    const meeting = await updateApiMeeting(apiMeetingDeps(), caller.user.id, id, parsed.data);
    return meeting ? ok(request, meeting) : fail(request, "not_found", "No such room of yours.");
  });
}

/** DELETE /api/v1/meetings/{id}: cancels the room; a call in it ends. */
export async function DELETE(request: Request, ctx: RouteContext<"/api/v1/meetings/[id]">) {
  const { id } = await ctx.params;
  return withCaller(request, "meetings:write", async (caller) =>
    (await cancelApiMeeting(apiMeetingDeps(), caller.user.id, id)) ? ok(request, { cancelled: true }) : fail(request, "not_found", "No such room of yours."),
  );
}
