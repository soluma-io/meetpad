import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/db/client";
import { apiMeeting } from "@/db/schema";
import { locationKindLabel } from "@/features/event-types/schemas";
import { createMeetingRoom, deleteMeetingRoom, updateMeetingRoom } from "@/lib/integrations/meeting-server";
import type { FetchLike, MeetingInput } from "@/lib/integrations/types";
import type { MeetingServer } from "@/lib/env";
import { newId, randomToken } from "@/lib/ids";
import { logger } from "@/lib/logger";

/**
 * Meeting rooms that people make through the API (INT-018): an instant meeting, or a room for an
 * event in their own calendar. The rooms of bookings stay with their bookings and are not
 * reachable here. A room is on the own meeting server (INT-016) when the site has one, else on the
 * person's connected Zoom, else on Jitsi; an app may ask for one of those kinds.
 */

const MIN = 60_000;
export const MAX_MEETING_MS = 24 * 60 * MIN;
export const MAX_AHEAD_MS = 400 * 24 * 60 * MIN;
/** A room may start a little in the past (an instant meeting a few seconds late). */
const PAST_GRACE_MS = 15 * MIN;
const MAX_OPEN_ROOMS = 200;

/** The video services a room can be on. Google Meet and Teams would write an event into the person's calendar, so not yet. */
export const MEETING_KINDS = ["meeting_server", "zoom", "jitsi"] as const;
export type MeetingKind = (typeof MEETING_KINDS)[number];

const isoTime = z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v)), "must be an ISO 8601 time").transform((v) => Date.parse(v));
const title = z.string().trim().min(1).max(200);

export const createMeetingInput = z
  .object({ title, start: isoTime, end: isoTime, kind: z.enum(MEETING_KINDS).optional().describe("The video service; left out, the site picks one") })
  .strict();
export const updateMeetingInput = z
  .object({ title: title.optional(), start: isoTime.optional(), end: isoTime.optional() })
  .strict()
  .refine((v) => v.title !== undefined || v.start !== undefined || v.end !== undefined, "give at least one of title, start, end");

export class MeetingInputError extends Error {}
/** The site cannot make or reach a room of this kind (no meeting server, no Zoom connected). */
export class MeetingUnavailableError extends Error {}

function checkTimes(start: number, end: number, now: number) {
  if (end <= start) throw new MeetingInputError("end must be after start");
  if (end - start > MAX_MEETING_MS) throw new MeetingInputError("a room lasts at most 24 hours");
  if (end < now - PAST_GRACE_MS) throw new MeetingInputError("the meeting is over already");
  if (start > now + MAX_AHEAD_MS) throw new MeetingInputError("the meeting is too far ahead");
}

/** The kind a new room gets: the one asked for if the site can make it, else meeting server, Zoom, Jitsi in that order. */
export function chooseMeetingKind(can: { server: boolean; zoom: boolean }, wanted?: MeetingKind): MeetingKind {
  if (wanted === "meeting_server" && !can.server) throw new MeetingUnavailableError("This site has no meeting server.");
  if (wanted === "zoom" && !can.zoom) throw new MeetingUnavailableError("Zoom is not connected.");
  if (wanted) return wanted;
  return can.server ? "meeting_server" : can.zoom ? "zoom" : "jitsi";
}

type Row = typeof apiMeeting.$inferSelect;

export const serializeMeeting = (r: Row, meetingServerName?: string | null) => ({
  id: r.roomId,
  url: r.url,
  title: r.title,
  start: r.startAt.toISOString(),
  end: r.endAt.toISOString(),
  kind: r.kind as MeetingKind,
  label: locationKindLabel(r.kind as MeetingKind, meetingServerName),
  createdAt: r.createdAt.toISOString(),
});

/** The person's Zoom connection, through their credential (INT-011). */
export type ZoomRooms = {
  /** The person's usable Zoom credential, or null. */
  credentialFor(userId: string): Promise<string | null>;
  create(credentialId: string, input: MeetingInput): Promise<{ meetingId: string; url: string }>;
  update(credentialId: string, meetingId: string, input: MeetingInput): Promise<void>;
  remove(credentialId: string, meetingId: string): Promise<void>;
};

export type MeetingDeps = {
  db: Database;
  server: MeetingServer | null;
  fetch: FetchLike;
  now: number;
  jitsiBaseUrl?: string;
  zoom?: ZoomRooms | null;
};

const inputOf = (row: { id: string }, next: { title: string; start: number; end: number }): MeetingInput => ({ uid: `api_${row.id}`, ...next });

function serverOf(deps: MeetingDeps): MeetingServer {
  if (!deps.server) throw new MeetingUnavailableError("This site has no meeting server.");
  return deps.server;
}

/** The outside room, made before the row (its id and link go into the row). */
async function makeRoom(deps: MeetingDeps, kind: MeetingKind, credentialId: string | null, input: MeetingInput) {
  if (kind === "meeting_server") return createMeetingRoom(deps.fetch, serverOf(deps), input);
  if (kind === "zoom") return deps.zoom!.create(credentialId!, input);
  const roomId = `room-${randomToken(12)}`;
  return { meetingId: roomId, url: `${deps.jitsiBaseUrl ?? "https://meet.jit.si"}/${roomId}` };
}

/**
 * The outside room of a row; Jitsi has none. A Zoom room is reached only while the person still has
 * the Zoom connection it was made on: after they disconnect, it is moved or cancelled here alone.
 */
async function outside(deps: MeetingDeps, row: Row, userId: string, act: { meetingServer: (server: MeetingServer) => Promise<unknown>; zoom: (credentialId: string) => Promise<unknown> }) {
  if (row.kind === "meeting_server") await act.meetingServer(serverOf(deps));
  else if (row.kind === "zoom" && row.credentialId && deps.zoom && (await deps.zoom.credentialFor(userId)) === row.credentialId) await act.zoom(row.credentialId);
}

export async function createApiMeeting(deps: MeetingDeps, userId: string, input: z.infer<typeof createMeetingInput>) {
  checkTimes(input.start, input.end, deps.now);
  const open = await deps.db.$count(apiMeeting, and(eq(apiMeeting.userId, userId), isNull(apiMeeting.cancelledAt), gt(apiMeeting.endAt, new Date(deps.now))));
  if (open >= MAX_OPEN_ROOMS) throw new MeetingInputError("too many open rooms; cancel some first");
  const credentialId = deps.zoom ? await deps.zoom.credentialFor(userId) : null;
  const kind = chooseMeetingKind({ server: Boolean(deps.server), zoom: Boolean(credentialId) }, input.kind);
  const id = newId();
  // The meeting server keys rooms by booking uid; ours carry a prefix of their own. The uid is new for each request,
  // so a retry after a lost answer makes a second room (the first one stays unused, as when the process dies below).
  const meeting = { title: input.title, start: input.start, end: input.end };
  const room = await makeRoom(deps, kind, credentialId, inputOf({ id }, meeting));
  try {
    const [row] = await deps.db
      .insert(apiMeeting)
      .values({ id, userId, kind, credentialId: kind === "zoom" ? credentialId : null, roomId: room.meetingId, url: room.url, title: input.title, startAt: new Date(input.start), endAt: new Date(input.end) })
      .returning();
    return serializeMeeting(row, deps.server?.name);
  } catch (error) {
    // No row, so nobody could cancel the outside room: take it back (best effort; the error is the one to report).
    if (kind === "meeting_server") await deleteMeetingRoom(deps.fetch, serverOf(deps), room.meetingId).catch(() => logger.warn("api.meeting_undo_failed", { kind }));
    if (kind === "zoom") await deps.zoom!.remove(credentialId!, room.meetingId).catch(() => logger.warn("api.meeting_undo_failed", { kind }));
    throw error;
  }
}

async function ownRoom(db: Database, userId: string, roomId: string): Promise<Row | null> {
  if (!roomId || roomId.length > 128) return null;
  const [row] = await db.select().from(apiMeeting).where(and(eq(apiMeeting.roomId, roomId), eq(apiMeeting.userId, userId), isNull(apiMeeting.cancelledAt)));
  return row ?? null;
}

export async function getApiMeeting(db: Database, userId: string, roomId: string, meetingServerName?: string | null) {
  const row = await ownRoom(db, userId, roomId);
  return row ? serializeMeeting(row, meetingServerName) : null;
}

/** The person's rooms that haven't ended, soonest first. */
export async function listApiMeetings(db: Database, userId: string, now: number, meetingServerName?: string | null) {
  const rows = await db
    .select()
    .from(apiMeeting)
    .where(and(eq(apiMeeting.userId, userId), isNull(apiMeeting.cancelledAt), gt(apiMeeting.endAt, new Date(now))))
    .orderBy(asc(apiMeeting.startAt))
    .limit(100);
  return rows.map((r) => serializeMeeting(r, meetingServerName));
}

export async function updateApiMeeting(deps: MeetingDeps, userId: string, roomId: string, input: z.infer<typeof updateMeetingInput>) {
  const row = await ownRoom(deps.db, userId, roomId);
  if (!row) return null;
  const next = { title: input.title ?? row.title, start: input.start ?? row.startAt.getTime(), end: input.end ?? row.endAt.getTime() };
  checkTimes(next.start, next.end, deps.now);
  await outside(deps, row, userId, {
    meetingServer: (server) => updateMeetingRoom(deps.fetch, server, row.roomId, inputOf(row, next)),
    zoom: (credentialId) => deps.zoom!.update(credentialId, row.roomId, inputOf(row, next)),
  });
  const [updated] = await deps.db
    .update(apiMeeting)
    .set({ title: next.title, startAt: new Date(next.start), endAt: new Date(next.end) })
    .where(eq(apiMeeting.id, row.id))
    .returning();
  return serializeMeeting(updated, deps.server?.name);
}

/** Cancels the room on its service (a call in it ends) and here. */
export async function cancelApiMeeting(deps: MeetingDeps, userId: string, roomId: string): Promise<boolean> {
  const row = await ownRoom(deps.db, userId, roomId);
  if (!row) return false;
  await outside(deps, row, userId, {
    meetingServer: (server) => deleteMeetingRoom(deps.fetch, server, row.roomId),
    zoom: (credentialId) => deps.zoom!.remove(credentialId, row.roomId),
  });
  await deps.db.update(apiMeeting).set({ cancelledAt: new Date(deps.now) }).where(eq(apiMeeting.id, row.id));
  return true;
}
