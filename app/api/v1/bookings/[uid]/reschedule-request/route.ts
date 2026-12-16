import { getDb } from "@/db/client";
import { messageInput, askNewTime, BOOKING_ACTION_MESSAGES } from "@/features/api/server/booking-actions";
import { bookingActionJobs } from "@/features/api/server/booking-jobs";
import { getApiBooking } from "@/features/api/server/bookings";
import { apiContext, fail, ok, withCaller } from "@/features/api/server/route-kit";
import { BookingFailure } from "@/features/bookings/server/core";
import { issues, readJson } from "@/lib/api/respond";
import { cipherFromEnv } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { organizationAppUrl } from "@/lib/tenant/origin";

export const dynamic = "force-dynamic";

/** POST /api/v1/bookings/{uid}/reschedule-request (bookings:write) `{message?}`. Asks the invitee to pick a new time (BKG-010): they are emailed their reschedule link with the message; the booking keeps its time until they move it. 409 when the invitee cannot move it online. */
export async function POST(request: Request, ctx: RouteContext<"/api/v1/bookings/[uid]/reschedule-request">) {
  const { uid } = await ctx.params;
  return withCaller(request, "bookings:write", async (caller) => {
    const parsed = messageInput.safeParse(await readJson(request));
    if (!parsed.success) return fail(request, "validation_failed", "Invalid body.", { details: issues(parsed.error) });
    const db = getDb();
    const found = await getApiBooking(db, caller.user.id, uid, await apiContext(caller));
    if (!found) return fail(request, "not_found", "No such booking of yours.");
    try {
      await askNewTime(db, cipherFromEnv(getEnv()), bookingActionJobs, { bookingId: found.id, hostId: caller.user.id, message: parsed.data.message, now: Date.now(), appUrl: await organizationAppUrl() });
    } catch (error) {
      if (error instanceof BookingFailure && error.code !== "PAUSED") return fail(request, error.code === "NOT_FOUND" ? "not_found" : "conflict", BOOKING_ACTION_MESSAGES[error.code] ?? "This booking can't be changed that way.");
      throw error;
    }
    const after = await getApiBooking(db, caller.user.id, uid, await apiContext(caller));
    return ok(request, after?.view ?? found.view);
  });
}
