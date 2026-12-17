import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { bookingHost } from "@/db/schema";
import { slotsQuerySchema } from "@/features/bookings/schemas";
import { narrowHosts } from "@/features/bookings/selective-hosts";
import { bookingPaused } from "@/features/hosted/server/account";
import { visitorPausedText } from "@/features/hosted/server/pause";
import { logger } from "@/lib/logger";
import { narrowToRouted, routedHostsFor } from "@/features/bookings/server/routed-hosts";
import { stickyHosts } from "@/features/bookings/sticky";
import { BookingFailure, findBookingForManage, getAvailableSlots, getTeamSlots } from "@/features/bookings/server/service";
import { cachedExternalBusyFor } from "@/features/calendars/server/runtime";
import { publicBookingContext } from "@/features/bookings/server/public-context";
import { isUsablePrivateLink } from "@/features/event-types/server/private-links";
import { slotLatency } from "@/lib/metrics";
import { clientIp, overLocalLimit } from "@/lib/security/public-limits";

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

/**
 * Slots for one visible month of the public booking page (BKG-002). No explanations leak here.
 * GET takes plain query params; the booking widget uses POST so a reschedule's manage token
 * travels in the body, never in URLs or access logs.
 */
async function handle(request: Request, input: unknown) {
  const started = performance.now();
  try {
    return await compute(request, input);
  } finally {
    slotLatency().observe((performance.now() - started) / 1000);
  }
}

async function compute(request: Request, input: unknown) {
  if (overLocalLimit("slots", clientIp(request.headers))) {
    // Logged so an operator (and a stuck E2E calendar) can tell a limit from a failure.
    logger.warn("public.rate_limited", { kind: "slots" });
    return json({ error: "Too many requests" }, 429);
  }
  const parsed = slotsQuerySchema.safeParse(input);
  if (!parsed.success) return json({ error: "Invalid query" }, 400);
  const q = parsed.data;
  const db = getDb();
  const context = await publicBookingContext({ username: q.username, team: q.team, slug: q.slug });
  if (!context) return json({ error: "Not found" }, 404);
  const { target, host, eventType, schedule } = context;
  // The booking being moved only stops counting as busy for someone holding its manage token.
  let rescheduleUid: string | undefined;
  let previousHostIds: string[] = [];
  if (q.reschedule && q.token) {
    const manage = await findBookingForManage(db, q.reschedule, q.token);
    if (manage?.canManage && manage.booking.eventTypeId === eventType.id) {
      rescheduleUid = q.reschedule;
      previousHostIds = [manage.booking.organizerId, ...(await db.select({ userId: bookingHost.userId }).from(bookingHost).where(and(eq(bookingHost.bookingId, manage.booking.id), eq(bookingHost.active, true)))).map((r) => r.userId)];
    }
  }
  // Link-only event types answer only for holders of a usable single-use link (EVT-015) or of
  // a booking they are moving.
  if (eventType.linkOnly && !rescheduleUid && !(await isUsablePrivateLink(db, eventType.id, q.link, Date.now()))) {
    return json({ error: "Not found" }, 404);
  }
  // ADR-0024: a page opened before the pause shows the message in place of its times.
  if (await bookingPaused(db)) return json({ error: "PAUSED", message: visitorPausedText() }, 403);
  try {
    const request = { eventType, durationMin: q.duration, window: { start: q.start, end: q.end }, now: Date.now(), rescheduleUid, ownHoldToken: q.hold, displayCache: true };
    // TEAM-012: a reschedule with "same host" offers only the previous hosts' times (plus fixed hosts).
    // TEAM-018: narrowed here, not in the cached context, so the selection never leaks between requests.
    const selected = target.hosts ? narrowHosts(eventType, target.hosts, q.hosts) : undefined;
    if (selected === null) return json({ error: "Not found" }, 404);
    // RTE-007: a routing response narrows the pool before sticky hosts; a reschedule's response is already used.
    const routed = selected ? await routedHostsFor(db, q.routing, eventType.id) : null;
    const routedHosts = selected && routed ? narrowToRouted(selected, routed.hosts) : selected;
    if (selected && routed && routedHosts === selected) logger.warn("routing.routed_hosts_gone", { responseId: routed.responseId, eventTypeId: eventType.id });
    const hosts = routedHosts && eventType.rescheduleWithSameHost && rescheduleUid ? stickyHosts(routedHosts, previousHostIds) : routedHosts;
    const slots = hosts
      ? await getTeamSlots(db, { ...request, hosts, queueKey: routed?.queueKey, externalBusyFor: (hostId) => cachedExternalBusyFor(hosts.find((h) => h.host.id === hostId)!.host, eventType.id) })
      : await getAvailableSlots(db, { ...request, host, externalBusy: cachedExternalBusyFor(host, eventType.id), schedule });
    return json({ slots: slots.map((s) => ({ start: s.start, end: s.end, ...(s.seatsRemaining !== undefined && { seats: s.seatsRemaining }) })) });
  } catch (error) {
    if (error instanceof BookingFailure) return json({ error: error.code }, 400);
    throw error;
  }
}

export async function GET(request: Request) {
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const { token: _token, ...withoutToken } = params; // tokens in URLs are not accepted
  return handle(request, withoutToken);
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid body" }, 400);
  }
  return handle(request, body);
}
