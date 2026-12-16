import { getDb } from "@/db/client";
import { apiMeetingDeps } from "@/features/api/server/meeting-runtime";
import { createApiMeeting, createMeetingInput, listApiMeetings } from "@/features/api/server/meetings";
import { fail, ok, withCaller } from "@/features/api/server/route-kit";
import { issues, readJson } from "@/lib/api/respond";
import { getEnv } from "@/lib/env";

export const dynamic = "force-dynamic";

/** GET /api/v1/meetings (meetings:write): the rooms the caller made here that haven't ended. */
export async function GET(request: Request) {
  return withCaller(request, "meetings:write", async (caller) => ok(request, await listApiMeetings(getDb(), caller.user.id, Date.now(), getEnv().meetingServer?.name)));
}

/**
 * POST /api/v1/meetings {title, start, end, kind?} (meetings:write), INT-018: a room for an instant
 * meeting or an event in the caller's calendar, on the own meeting server, else the caller's Zoom,
 * else Jitsi. 501 when the kind asked for can't be made here.
 */
export async function POST(request: Request) {
  return withCaller(request, "meetings:write", async (caller) => {
    const parsed = createMeetingInput.safeParse(await readJson(request));
    if (!parsed.success) return fail(request, "validation_failed", "Invalid body.", { details: issues(parsed.error) });
    const meeting = await createApiMeeting(apiMeetingDeps(), caller.user.id, parsed.data);
    return ok(request, meeting, { status: 201 });
  });
}
