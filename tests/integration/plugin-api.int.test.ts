import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiMeeting, booking, credential, user } from "@/db/schema";
import { BookingFailure } from "@/features/bookings/server/core";
import { openEmail } from "@/lib/jobs/queues";
import { askNewTime, type BookingActionJobs, cancelApiBooking, markNoShow, noShowInput } from "@/features/api/server/booking-actions";
import { getApiBooking, listApiBookings } from "@/features/api/server/bookings";
import { listApiEventTypes, makeOneTimeLink } from "@/features/api/server/event-types";
import { cancelApiMeeting, createApiMeeting, getApiMeeting, listApiMeetings, MeetingInputError, MeetingUnavailableError, updateApiMeeting } from "@/features/api/server/meetings";
import { IntegrationError } from "@/lib/integrations/errors";
import { createBooking } from "@/features/bookings/server/service";
import { DEFAULT_EVENT_TYPE, eventTypeFormSchema } from "@/features/event-types/schemas";
import { createEventType, findPublicEventType, findPublicHost } from "@/features/event-types/server/service";
import { isUsablePrivateLink } from "@/features/event-types/server/private-links";
import { ensureDefaultSchedule } from "@/features/schedules/server/service";
import { createCipher } from "@/lib/crypto/encryption";
import { serverIcalUidDomain } from "@/lib/tenant/ical-uid";
import { resetDatabase, testDatabase } from "./helpers";

/** The plugin API (API-009, INT-018): bookings, event types and rooms. Apps and their secrets: apps.int.test.ts. */

const { db, close } = testDatabase();
afterAll(close);

const at = (iso: string) => Date.parse(iso);
const NOW = at("2026-10-01T10:10:00Z");
const ctx = { appUrl: "https://cal.test", meetingServerName: "MeetPad Video", username: "ada" };
const booker = { name: "Grace", email: "grace@example.com", timeZone: "UTC", locale: "en" };
const cipher = createCipher({ current: Buffer.alloc(32, 7).toString("base64") });

beforeAll(async () => {
  await resetDatabase(db);
  await db.execute(sql`TRUNCATE "booking", "schedule", "event_type", "slot_reservation", "api_meeting" CASCADE`);
  await db.insert(user).values({ id: "host1", name: "Ada", email: "ada@example.com", username: "ada", emailVerified: true, timeZone: "UTC" });
  await db.insert(user).values({ id: "other", name: "Bo", email: "bo@example.com", username: "bo", emailVerified: true, timeZone: "UTC" });
  await ensureDefaultSchedule(db, "host1", "UTC");
  const make = (title: string, slug: string, requiresConfirmation: boolean, linkOnly = false) =>
    createEventType(db, "host1", eventTypeFormSchema.parse({ ...DEFAULT_EVENT_TYPE, title, slug, minNoticeMinutes: 0, requiresConfirmation, linkOnly }));
  await make("Intro", "intro", false);
  await make("Consultation", "consult", true);
  await make("Private", "private", false, true);
  const host = (await findPublicHost(db, "ada"))!;
  const intro = (await findPublicEventType(db, host.id, "intro"))!;
  const consult = (await findPublicEventType(db, host.id, "consult"))!;
  const booked = at("2026-09-28T08:00:00Z");
  const book = (eventType: typeof intro, start: string) => createBooking(db, { host, eventType, start: at(start), durationMin: 30, booker, guests: [], now: booked });
  await book(intro, "2026-09-29T10:00:00Z");
  await book(intro, "2026-10-01T10:00:00Z");
  await book(consult, "2026-10-01T13:00:00Z");
  await book(intro, "2026-10-02T09:00:00Z");
});

describe("bookings and event types (API-009)", () => {
  it("lists the host's bookings in start order, filtered and paged", async () => {
    const all = await listApiBookings(db, "host1", { limit: 50, from: NOW }, ctx);
    expect(all!.bookings.map((b) => b.start)).toEqual(["2026-10-01T10:00:00.000Z", "2026-10-01T13:00:00.000Z", "2026-10-02T09:00:00.000Z"]);
    expect(all!.bookings[1]).toMatchObject({ status: "pending", eventType: { title: "Consultation" }, attendees: [{ name: "Grace", email: "grace@example.com" }] });
    const pending = await listApiBookings(db, "host1", { limit: 50, status: ["pending"] }, ctx);
    expect(pending!.bookings).toHaveLength(1);
    const page1 = await listApiBookings(db, "host1", { limit: 2 }, ctx);
    expect(page1!.bookings).toHaveLength(2);
    const page2 = await listApiBookings(db, "host1", { limit: 2, cursor: page1!.nextCursor! }, ctx);
    expect(page2!.bookings.map((b) => b.start)).toEqual(["2026-10-01T13:00:00.000Z", "2026-10-02T09:00:00.000Z"]);
    expect(page2!.nextCursor).toBeNull();
    expect((await listApiBookings(db, "other", { limit: 50 }, ctx))!.bookings).toHaveLength(0);
  });

  it("reads one booking only for its host", async () => {
    const [b] = (await listApiBookings(db, "host1", { limit: 1, status: ["pending"] }, ctx))!.bookings;
    expect((await getApiBooking(db, "host1", b.uid, ctx))?.view.uid).toBe(b.uid);
    expect(await getApiBooking(db, "other", b.uid, ctx)).toBeNull();
    expect(b.links.page).toBe(`https://cal.test/booking/${b.uid}`);
  });

  it("gives each booking the UID of its calendar event, in the list and alone", async () => {
    const rows = await db.select({ uid: booking.uid, icalUid: booking.icalUid }).from(booking);
    const listed = (await listApiBookings(db, "host1", { limit: 50 }, ctx))!.bookings;
    expect(listed.length).toBeGreaterThan(0);
    for (const b of listed) {
      const icalUid = rows.find((r) => r.uid === b.uid)!.icalUid;
      expect(b.calendarUid).toBe(`${icalUid}@${serverIcalUidDomain(ctx.appUrl)}`);
      expect((await getApiBooking(db, "host1", b.uid, ctx))!.view.calendarUid).toBe(b.calendarUid);
    }
  });

  it("lists event types with their links and makes one-time links", async () => {
    const types = await listApiEventTypes(db, "host1", ctx);
    expect(types.map((t) => [t.slug, t.url])).toEqual([
      ["intro", "https://cal.test/ada/intro"],
      ["consult", "https://cal.test/ada/consult"],
      ["private", null],
    ]);
    const priv = types.find((t) => t.slug === "private")!;
    const link = await makeOneTimeLink(db, cipher, "host1", priv.id, ctx, null);
    expect(link?.url).toMatch(/^https:\/\/cal\.test\/ada\/private\?link=/);
    const token = new URL(link!.url).searchParams.get("link")!;
    expect(await isUsablePrivateLink(db, priv.id, token, NOW)).toBe(true);
    expect(await makeOneTimeLink(db, cipher, "other", priv.id, { ...ctx, username: "bo" }, null)).toBeNull();
  });
});

describe("what a host does to a booking (API-009: cancel, ask for a new time, no-show)", () => {
  const queued: { job: string; payload: unknown }[] = [];
  const jobs: BookingActionJobs = {
    bookingProcess: async (_tx, payload) => void queued.push({ job: "bookingProcess", payload }),
    emailSend: async (payload) => void queued.push({ job: "emailSend", payload }),
    noShowChanged: async (bookingId) => void queued.push({ job: "noShow", payload: bookingId }),
  };
  const mine = async (start: string) => {
    const all = (await listApiBookings(db, "host1", { limit: 50 }, { ...ctx, now: NOW }))!.bookings;
    const view = all.find((b) => b.start === start)!;
    return { view, id: (await getApiBooking(db, "host1", view.uid, ctx))!.id };
  };
  const failure = (code: string) => (error: unknown) => error instanceof BookingFailure && error.code === code;

  it("says what can still be done with each booking", async () => {
    const all = (await listApiBookings(db, "host1", { limit: 50 }, { ...ctx, now: NOW }))!.bookings;
    const by = Object.fromEntries(all.map((b) => [b.start, b.actions]));
    // Over: nothing but a no-show mark. Running now: cancel and no-show. Pending: decide or cancel.
    expect(by["2026-09-29T10:00:00.000Z"]).toEqual({ confirm: false, reject: false, cancel: false, requestReschedule: false, noShow: true });
    expect(by["2026-10-01T10:00:00.000Z"]).toMatchObject({ cancel: true, noShow: true });
    expect(by["2026-10-01T13:00:00.000Z"]).toMatchObject({ confirm: true, reject: true, cancel: true, noShow: false });
    expect(by["2026-10-02T09:00:00.000Z"]).toMatchObject({ confirm: false, cancel: true, noShow: false });
    expect(all[0]).toMatchObject({ hostNoShow: false, rescheduleRequest: null });
  });

  it("asks the invitee for a new time: an email with their link, the booking stays", async () => {
    const { view, id } = await mine("2026-10-02T09:00:00.000Z");
    // Without the sealed manage token there is no link to send (as for bookings made before NTF-005).
    expect(view.actions.requestReschedule).toBe(false);
    await expect(askNewTime(db, cipher, jobs, { bookingId: id, hostId: "host1", now: NOW, appUrl: ctx.appUrl })).rejects.toSatisfy(failure("RESCHEDULE_NOT_ALLOWED"));
    await db.update(booking).set({ manageTokenSealed: cipher.encrypt("tok_grace", id) }).where(eq(booking.id, id));
    expect((await getApiBooking(db, "host1", view.uid, { ...ctx, now: NOW }))!.view.actions.requestReschedule).toBe(true);
    await expect(askNewTime(db, cipher, jobs, { bookingId: id, hostId: "other", now: NOW, appUrl: ctx.appUrl })).rejects.toSatisfy(failure("IN_PAST"));

    queued.length = 0;
    const asked = await askNewTime(db, cipher, jobs, { bookingId: id, hostId: "host1", message: "Something came up", now: NOW, appUrl: ctx.appUrl });
    expect(asked).toEqual({ emailedTo: "Grace" });
    expect(queued).toHaveLength(1);
    const email = openEmail(cipher, queued[0].payload as Parameters<typeof openEmail>[1]);
    expect(email).toMatchObject({ to: "grace@example.com", template: "reschedule-requested", props: { message: "Something came up", bookingUid: view.uid } });
    expect((email.props as { rescheduleUrl: string }).rescheduleUrl).toBe(`https://cal.test/ada/intro?reschedule=${view.uid}&token=tok_grace`);
    const after = (await getApiBooking(db, "host1", view.uid, ctx))!.view;
    expect(after).toMatchObject({ status: "accepted", start: view.start, rescheduleRequested: true, rescheduleRequest: { message: "Something came up" } });
  });

  it("cancels for the host only, once, and queues the follow-up in the same transaction", async () => {
    const { view, id } = await mine("2026-10-02T09:00:00.000Z");
    queued.length = 0;
    await expect(cancelApiBooking(db, jobs, { bookingId: id, hostId: "other", now: NOW })).rejects.toSatisfy(failure("NOT_FOUND"));
    expect(queued).toHaveLength(0);
    await cancelApiBooking(db, jobs, { bookingId: id, hostId: "host1", reason: "Out sick", now: NOW });
    expect(queued).toEqual([{ job: "bookingProcess", payload: { bookingId: id, event: "cancelled" } }]);
    const after = (await getApiBooking(db, "host1", view.uid, { ...ctx, now: NOW }))!.view;
    expect(after).toMatchObject({ status: "cancelled", cancellation: { by: "host", reason: "Out sick" }, actions: { cancel: false, requestReschedule: false, noShow: false } });
    await expect(cancelApiBooking(db, jobs, { bookingId: id, hostId: "host1", now: NOW })).rejects.toSatisfy(failure("ALREADY_CANCELLED"));
    // A booking that is over can't be cancelled any more.
    const past = await mine("2026-09-29T10:00:00.000Z");
    await expect(cancelApiBooking(db, jobs, { bookingId: past.id, hostId: "host1", now: NOW })).rejects.toSatisfy(failure("IN_PAST"));
    // The cancelled time is free again: the same slot books.
    const host = (await findPublicHost(db, "ada"))!;
    const intro = (await findPublicEventType(db, host.id, "intro"))!;
    const again = await createBooking(db, { host, eventType: intro, start: at("2026-10-02T09:00:00Z"), durationMin: 30, booker, guests: [], now: NOW });
    expect(again.booking.status).toBe("accepted");
  });

  it("shows a booking the invitee moved with the time it had before", async () => {
    const host = (await findPublicHost(db, "ada"))!;
    const intro = (await findPublicEventType(db, host.id, "intro"))!;
    const first = await createBooking(db, { host, eventType: intro, start: at("2026-10-05T09:00:00Z"), durationMin: 30, booker, guests: [], now: NOW });
    const moved = await createBooking(db, { host, eventType: intro, start: at("2026-10-06T14:00:00Z"), durationMin: 30, booker, guests: [], now: NOW, reschedule: { uid: first.booking.uid, token: first.token } });
    const after = (await getApiBooking(db, "host1", moved.booking.uid, ctx))!.view;
    expect(after).toMatchObject({ status: "accepted", rescheduled: false, rescheduledFrom: { uid: first.booking.uid, start: "2026-10-05T09:00:00.000Z", end: "2026-10-05T09:30:00.000Z" } });
    const old = (await getApiBooking(db, "host1", first.booking.uid, ctx))!.view;
    expect(old).toMatchObject({ status: "cancelled", rescheduled: true, rescheduledFrom: null, cancellation: { by: "attendee" } });
  });

  it("marks and clears no-shows once the meeting has started", async () => {
    const started = await mine("2026-10-01T10:00:00.000Z");
    const future = await mine("2026-10-01T13:00:00.000Z");
    queued.length = 0;
    await expect(markNoShow(db, jobs, { bookingId: future.id, hostId: "host1", noShow: true, now: NOW })).rejects.toBeInstanceOf(BookingFailure);
    await expect(markNoShow(db, jobs, { bookingId: started.id, hostId: "other", noShow: true, now: NOW })).rejects.toSatisfy(failure("NOT_FOUND"));
    await expect(markNoShow(db, jobs, { bookingId: started.id, hostId: "host1", who: "nobody@example.com", noShow: true, now: NOW })).rejects.toSatisfy(failure("NOT_FOUND"));
    expect(queued).toHaveLength(0);
    // Default: the booker. By address, any case.
    await markNoShow(db, jobs, { bookingId: started.id, hostId: "host1", noShow: true, now: NOW });
    expect((await getApiBooking(db, "host1", started.view.uid, ctx))!.view.attendees[0]).toMatchObject({ email: "grace@example.com", noShow: true });
    await markNoShow(db, jobs, { bookingId: started.id, hostId: "host1", who: "GRACE@example.com", noShow: false, now: NOW });
    expect((await getApiBooking(db, "host1", started.view.uid, ctx))!.view.attendees[0].noShow).toBe(false);
    await markNoShow(db, jobs, { bookingId: started.id, hostId: "host1", who: "host", noShow: true, now: NOW });
    expect((await getApiBooking(db, "host1", started.view.uid, ctx))!.view.hostNoShow).toBe(true);
    expect(queued.map((q) => q.job)).toEqual(["noShow", "noShow", "noShow"]);
    expect(noShowInput.parse({})).toEqual({ noShow: true });
    expect(noShowInput.safeParse({ who: "not an address" }).success).toBe(false);
    expect(noShowInput.safeParse({ who: "host", extra: 1 }).success).toBe(false);
  });
});

describe("meeting rooms (INT-018)", () => {
  const calls: { method: string; url: string; body: unknown }[] = [];
  let n = 0;
  const fetch = async (url: string, init: RequestInit = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method: init.method ?? "GET", url, body });
    if (init.method === "POST") {
      n += 1;
      return Response.json({ id: `room${n}`, url: `https://meet.test/call/room${n}` }, { status: 201 });
    }
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    return Response.json({ id: url.split("/").pop(), url: "https://meet.test/call/x" });
  };
  const deps = { db, server: { url: "http://app:3000/call/api", secret: "s".repeat(32), name: "MeetPad Video" }, fetch, now: NOW };

  it("creates, moves and cancels the person's own rooms", async () => {
    const room = await createApiMeeting(deps, "host1", { title: "Quick call", start: NOW, end: NOW + 30 * 60_000 });
    expect(room).toMatchObject({ id: "room1", url: "https://meet.test/call/room1", title: "Quick call", kind: "meeting_server", label: "MeetPad Video" });
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://app:3000/call/api/rooms" });
    expect((calls[0].body as { bookingUid: string }).bookingUid).toMatch(/^api_/);
    expect(calls[0].body).toMatchObject({ owner: "default" });
    expect(await getApiMeeting(db, "other", "room1")).toBeNull();
    expect((await listApiMeetings(db, "host1", NOW)).map((m) => m.id)).toEqual(["room1"]);

    const moved = await updateApiMeeting(deps, "host1", "room1", { start: NOW + 60 * 60_000, end: NOW + 90 * 60_000 });
    expect(moved?.start).toBe(new Date(NOW + 60 * 60_000).toISOString());
    expect(calls.at(-1)).toMatchObject({ method: "PATCH", url: "http://app:3000/call/api/rooms/room1", body: { owner: "default" } });
    expect(await updateApiMeeting(deps, "other", "room1", { title: "Mine" })).toBeNull();

    expect(await cancelApiMeeting(deps, "other", "room1")).toBe(false);
    expect(await cancelApiMeeting(deps, "host1", "room1")).toBe(true);
    expect(calls.at(-1)).toMatchObject({ method: "DELETE" });
    expect(await listApiMeetings(db, "host1", NOW)).toEqual([]);
  });

  it("refuses rooms that end before they start, are over or last more than a day", async () => {
    await expect(createApiMeeting(deps, "host1", { title: "x", start: NOW, end: NOW })).rejects.toBeInstanceOf(MeetingInputError);
    await expect(createApiMeeting(deps, "host1", { title: "x", start: NOW - 3 * 3600_000, end: NOW - 2 * 3600_000 })).rejects.toBeInstanceOf(MeetingInputError);
    await expect(createApiMeeting(deps, "host1", { title: "x", start: NOW, end: NOW + 25 * 3600_000 })).rejects.toBeInstanceOf(MeetingInputError);
  });

  it("makes a Jitsi room without a meeting server, with no outside call", async () => {
    const before = calls.length;
    const noServer = { db, server: null, fetch, now: NOW, jitsiBaseUrl: "https://jitsi.test", zoom: null };
    const room = await createApiMeeting(noServer, "host1", { title: "Jitsi call", start: NOW, end: NOW + 30 * 60_000 });
    expect(room).toMatchObject({ kind: "jitsi", label: "Jitsi Meet", title: "Jitsi call" });
    expect(room.url).toBe(`https://jitsi.test/${room.id}`);
    expect(room.id).toMatch(/^room-[\w-]{16}$/);
    expect(await getApiMeeting(db, "host1", room.id)).toMatchObject({ kind: "jitsi", url: room.url });

    const moved = await updateApiMeeting(noServer, "host1", room.id, { start: NOW + 60 * 60_000, end: NOW + 90 * 60_000 });
    expect(moved).toMatchObject({ url: room.url, start: new Date(NOW + 60 * 60_000).toISOString() });
    expect(await cancelApiMeeting(noServer, "other", room.id)).toBe(false);
    expect(await cancelApiMeeting(noServer, "host1", room.id)).toBe(true);
    expect(calls.length).toBe(before);
  });

  it("still moves and cancels a meeting server room after the server is gone, refusing only the outside step", async () => {
    const room = await createApiMeeting(deps, "host1", { title: "Old", start: NOW, end: NOW + 30 * 60_000 });
    const noServer = { db, server: null, fetch, now: NOW, jitsiBaseUrl: "https://jitsi.test", zoom: null };
    await expect(updateApiMeeting(noServer, "host1", room.id, { title: "New" })).rejects.toBeInstanceOf(MeetingUnavailableError);
    await expect(cancelApiMeeting(noServer, "host1", room.id)).rejects.toBeInstanceOf(MeetingUnavailableError);
    expect(await getApiMeeting(db, "host1", room.id)).toMatchObject({ title: "Old", kind: "meeting_server" });
    expect(await cancelApiMeeting(deps, "host1", room.id)).toBe(true);
  });

  it("refuses a kind the site cannot make", async () => {
    const noServer = { db, server: null, fetch, now: NOW, jitsiBaseUrl: "https://jitsi.test", zoom: null };
    await expect(createApiMeeting(noServer, "host1", { title: "x", start: NOW, end: NOW + 60_000, kind: "meeting_server" })).rejects.toBeInstanceOf(MeetingUnavailableError);
    await expect(createApiMeeting(noServer, "host1", { title: "x", start: NOW, end: NOW + 60_000, kind: "zoom" })).rejects.toBeInstanceOf(MeetingUnavailableError);
  });
});

describe("Zoom rooms (INT-018)", () => {
  const zoomCalls: string[] = [];
  let connected: string | null = "cred1";
  let failNext = false;
  const zoom = {
    credentialFor: async (userId: string) => (userId === "host1" ? connected : null),
    create: async (credentialId: string, input: { uid: string; title: string }) => {
      zoomCalls.push(`create ${credentialId} ${input.uid.startsWith("api_")} ${input.title}`);
      if (failNext) {
        failNext = false;
        throw new IntegrationError("transient", "Zoom answered 500", 500);
      }
      return { meetingId: `9${zoomCalls.length}000`, url: `https://zoom.test/j/9${zoomCalls.length}000` };
    },
    update: async (credentialId: string, meetingId: string, input: { title: string }) => {
      zoomCalls.push(`update ${credentialId} ${meetingId} ${input.title}`);
    },
    remove: async (credentialId: string, meetingId: string) => {
      zoomCalls.push(`remove ${credentialId} ${meetingId}`);
    },
  };
  const fetch = async () => {
    throw new Error("no meeting server here");
  };
  const deps = { db, server: null, fetch, now: NOW, jitsiBaseUrl: "https://jitsi.test", zoom };
  beforeAll(async () => {
    await db.insert(credential).values({ id: "cred1", userId: "host1", provider: "zoom", label: "Zoom", encryptedPayload: cipher.encrypt("{}", "cred1") });
  });

  it("makes, moves and cancels a room on the person's connected Zoom", async () => {
    const room = await createApiMeeting(deps, "host1", { title: "Zoom call", start: NOW, end: NOW + 30 * 60_000 });
    expect(room).toMatchObject({ kind: "zoom", label: "Zoom", url: "https://zoom.test/j/91000" });
    expect(zoomCalls).toEqual(["create cred1 true Zoom call"]);
    await updateApiMeeting(deps, "host1", room.id, { title: "Moved" });
    expect(zoomCalls.at(-1)).toBe(`update cred1 ${room.id} Moved`);
    expect(await cancelApiMeeting(deps, "host1", room.id)).toBe(true);
    expect(zoomCalls.at(-1)).toBe(`remove cred1 ${room.id}`);
  });

  it("keeps no room when Zoom refuses", async () => {
    const open = (await listApiMeetings(db, "host1", NOW)).length;
    failNext = true;
    await expect(createApiMeeting(deps, "host1", { title: "Refused", start: NOW, end: NOW + 30 * 60_000 })).rejects.toBeInstanceOf(IntegrationError);
    expect((await listApiMeetings(db, "host1", NOW)).length).toBe(open);
  });

  it("cancels a Zoom room after the person disconnected Zoom, without calling it", async () => {
    const room = await createApiMeeting(deps, "host1", { title: "Then gone", start: NOW, end: NOW + 30 * 60_000 });
    // Disconnecting Zoom deletes the credential; the room keeps no link to it.
    await db.delete(credential).where(eq(credential.id, "cred1"));
    const [kept] = await db.select().from(apiMeeting).where(eq(apiMeeting.roomId, room.id));
    expect(kept).toMatchObject({ credentialId: null, organizationId: "default" });
    connected = null;
    const n = zoomCalls.length;
    expect(await updateApiMeeting(deps, "host1", room.id, { title: "Renamed" })).toMatchObject({ title: "Renamed" });
    expect(await cancelApiMeeting(deps, "host1", room.id)).toBe(true);
    expect(zoomCalls.length).toBe(n);
  });
});
