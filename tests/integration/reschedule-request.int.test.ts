import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { booking, user } from "@/db/schema";
import { requestReschedule, rescheduleRequestEmail } from "@/features/bookings/server/reschedule-request";
import { cancelByHost, createBooking, findBookingForManage } from "@/features/bookings/server/service";
import { DEFAULT_EVENT_TYPE, eventTypeFormSchema } from "@/features/event-types/schemas";
import { createEventType, findPublicEventType, findPublicHost } from "@/features/event-types/server/service";
import { ensureDefaultSchedule } from "@/features/schedules/server/service";
import { createCipher } from "@/lib/crypto/encryption";
import { resetDatabase, testDatabase } from "./helpers";

const { db, close } = testDatabase();
afterAll(close);

const APP = "https://cal.example.com";
const NOW = Date.parse("2026-10-01T08:00:00Z"); // Thursday
const MONDAY_10 = Date.parse("2026-10-05T10:00:00Z");
const MONDAY_11 = Date.parse("2026-10-05T11:00:00Z");
const booker = { name: "Grace", email: "grace@example.com", timeZone: "Europe/Istanbul", locale: "en" };
const cipher = createCipher({ current: Buffer.alloc(32, 7).toString("base64") });

async function book(patch: Partial<typeof DEFAULT_EVENT_TYPE> = {}, locales: { booker?: string; host?: string } = {}) {
  await resetDatabase(db);
  await db.execute(sql`TRUNCATE "booking", "schedule", "event_type", "slot_reservation" CASCADE`);
  await db.insert(user).values([
    { id: "host1", name: "Ada", email: "ada@example.com", username: "ada", emailVerified: true, timeZone: "UTC", locale: locales.host ?? "en" },
    { id: "other", name: "Eve", email: "eve@example.com", username: "eve", emailVerified: true, timeZone: "UTC" },
  ]);
  await ensureDefaultSchedule(db, "host1", "UTC");
  await createEventType(db, "host1", eventTypeFormSchema.parse({ ...DEFAULT_EVENT_TYPE, title: "Intro", slug: "intro", minNoticeMinutes: 0, ...patch }));
  const host = (await findPublicHost(db, "ada"))!;
  const eventType = (await findPublicEventType(db, host.id, "intro"))!;
  const input = { host, eventType, start: MONDAY_10, durationMin: 30, booker: { ...booker, locale: locales.booker ?? booker.locale }, guests: ["guest@example.com"], now: NOW };
  const created = await createBooking(db, input);
  // As the public booking action does (NTF-005): the booker's token, sealed on the row.
  await db.update(booking).set({ manageTokenSealed: cipher.encrypt(created.token, created.booking.id) }).where(eq(booking.id, created.booking.id));
  return { created, input };
}

const ask = (bookingId: string, hostId = "host1", message?: string) =>
  requestReschedule(db, cipher, { hostId, bookingId, message, now: NOW, appUrl: APP });

const rowOf = async (id: string) => (await db.select().from(booking).where(eq(booking.id, id)))[0];

describe("host asks the invitee to pick a new time (BKG-010)", () => {
  let created: Awaited<ReturnType<typeof book>>["created"];
  let input: Awaited<ReturnType<typeof book>>["input"];
  beforeEach(async () => {
    ({ created, input } = await book());
  });

  it("keeps the booking, marks it and links to the booking page in reschedule mode", async () => {
    const result = await ask(created.booking.id, "host1", "Something came up");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rescheduleUrl).toBe(`${APP}/ada/intro?reschedule=${created.booking.uid}&token=${created.token}`);
    expect(result.manageUrl).toBe(`${APP}/booking/${created.booking.uid}?token=${created.token}`);

    const row = await rowOf(created.booking.id);
    expect(row).toMatchObject({ status: "accepted", rescheduleRequestMessage: "Something came up" });
    expect(row.rescheduleRequestedAt).toEqual(new Date(NOW));
    expect((await findBookingForManage(db, created.booking.uid, created.token))?.canManage).toBe(true);
  });

  it("emails only the booker, in their own time zone, with the host's message", async () => {
    const result = await ask(created.booking.id, "host1", "Sorry!");
    if (!result.ok) throw new Error("expected ok");
    const email = rescheduleRequestEmail(result);
    expect(email).toMatchObject({
      to: "grace@example.com",
      replyTo: "ada@example.com",
      template: "reschedule-requested",
      props: { timeZone: "Europe/Istanbul", hostName: "Ada", attendeeName: "Grace", message: "Sorry!", start: MONDAY_10 },
    });
  });

  it("moves the booking once the invitee picks a new time through the link", async () => {
    await ask(created.booking.id);
    const moved = await createBooking(db, { ...input, start: MONDAY_11, guests: [], reschedule: { uid: created.booking.uid, token: created.token } });
    expect(await rowOf(created.booking.id)).toMatchObject({ status: "cancelled", rescheduled: true });
    expect(moved.booking).toMatchObject({ status: "accepted", rescheduleRequestedAt: null });
  });

  it("only lets a host of the booking ask", async () => {
    expect(await ask(created.booking.id, "other")).toEqual({ ok: false, reason: "NOT_FOUND" });
    expect((await rowOf(created.booking.id)).rescheduleRequestedAt).toBeNull();
  });

  it("refuses cancelled bookings and bookings without a sealed token", async () => {
    await db.update(booking).set({ manageTokenSealed: null }).where(eq(booking.id, created.booking.id));
    expect(await ask(created.booking.id)).toEqual({ ok: false, reason: "NOT_MOVABLE" });
    await cancelByHost(db, { hostId: "host1", bookingId: created.booking.id, now: NOW });
    expect(await ask(created.booking.id)).toEqual({ ok: false, reason: "NOT_FOUND" });
  });
});

describe("the request's title in the booker's language", () => {
  const mailFor = async (patch: Partial<typeof DEFAULT_EVENT_TYPE>, locales: { booker?: string; host?: string }) => {
    const { created } = await book(patch, locales);
    const result = await ask(created.booking.id);
    if (!result.ok) throw new Error("expected ok");
    return rescheduleRequestEmail(result)!;
  };

  it("a German booker of an English host reads the default title in German", async () => {
    const email = await mailFor({}, { booker: "de-DE", host: "en" });
    expect(email.props).toMatchObject({ title: "Intro zwischen Ada und Grace", wording: { title: { kind: "between", event: "Intro", host: "Ada", attendee: "Grace" } } });
  });

  it("an English booker of a German host reads it in English", async () => {
    expect((await mailFor({}, { booker: "en", host: "de" })).props.title).toBe("Intro between Ada and Grace");
  });

  it("an owner's own pattern is sent as stored, with nothing to word", async () => {
    const email = await mailFor({ eventNameTemplate: "{event}: {attendee}" }, { booker: "de" });
    expect(email.props.title).toBe("Intro: Grace");
    expect(email.props.wording).toBeUndefined();
  });
});

describe("event types that turn rescheduling off", () => {
  it("can't be asked to move", async () => {
    const { created } = await book({ disableRescheduling: true });
    expect(await ask(created.booking.id)).toEqual({ ok: false, reason: "NOT_MOVABLE" });
    expect((await rowOf(created.booking.id)).rescheduleRequestedAt).toBeNull();
  });
});
