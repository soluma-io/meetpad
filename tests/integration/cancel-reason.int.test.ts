import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { booking, user } from "@/db/schema";
import { cancelApiBooking } from "@/features/api/server/booking-actions";
import { eventTypeFormSchema, DEFAULT_EVENT_TYPE } from "@/features/event-types/schemas";
import { createEventType, findPublicEventType, findPublicHost } from "@/features/event-types/server/service";
import {
  BookingFailure,
  cancelByAttendee,
  cancelByHost,
  cancelBySystem,
  cancelSeriesByAttendee,
  createBooking,
  findBookingById,
  findBookingForManage,
  listHostBookings,
} from "@/features/bookings/server/service";
import { buildBookingEmails } from "@/features/bookings/server/notifications";
import { ensureDefaultSchedule } from "@/features/schedules/server/service";
import { resetDatabase, testDatabase } from "./helpers";

const { db, close } = testDatabase();
afterAll(close);

const NOW = Date.parse("2026-10-01T08:00:00Z"); // Thursday
const MONDAY_10 = Date.parse("2026-10-05T10:00:00Z"); // UTC schedule: Mon 10:00
const booker = { name: "Grace", email: "grace@example.com", timeZone: "Europe/Istanbul", locale: "en" };
const noJobs = { bookingProcess: async () => {}, emailSend: async () => {}, noShowChanged: async () => {} };

async function setup(patch: Partial<typeof DEFAULT_EVENT_TYPE> = {}, recurringCount?: number, bookerLocale = booker.locale) {
  await resetDatabase(db);
  await db.execute(sql`TRUNCATE "booking", "schedule", "event_type", "slot_reservation" CASCADE`);
  await db.insert(user).values({ id: "host1", name: "Ada", email: "ada@example.com", username: "ada", emailVerified: true, timeZone: "UTC" });
  await ensureDefaultSchedule(db, "host1", "UTC");
  await createEventType(db, "host1", eventTypeFormSchema.parse({ ...DEFAULT_EVENT_TYPE, title: "Intro", slug: "intro", minNoticeMinutes: 0, ...patch }));
  const host = (await findPublicHost(db, "ada"))!;
  const eventType = (await findPublicEventType(db, host.id, "intro"))!;
  return createBooking(db, { host, eventType, start: MONDAY_10, durationMin: 30, booker: { ...booker, locale: bookerLocale }, guests: [], now: NOW, recurringCount });
}

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "OK";
  } catch (e) {
    if (e instanceof BookingFailure) return e.code;
    throw e;
  }
};

const statusOf = async (id: string) => (await db.select({ status: booking.status }).from(booking).where(eq(booking.id, id)))[0].status;

describe("the reason in the booker's language", () => {
  beforeEach(() => resetDatabase(db));
  /** What the cancellation job mails the booker. */
  const bookerMail = async (id: string) => buildBookingEmails({ kind: "cancelled", details: (await findBookingById(db, id))! }, "https://cal.test", NOW)[0].props as { reason?: string; title: string; wording?: object };

  it("a host's typed reason reaches a German booker as typed", async () => {
    const created = await setup({}, undefined, "de-DE");
    await cancelByHost(db, { hostId: "host1", bookingId: created.booking.id, reason: "Ich bin krank.", now: NOW });
    expect(await bookerMail(created.booking.id)).toMatchObject({ reason: "Ich bin krank.", title: "Intro zwischen Ada und Grace", wording: { title: expect.anything() } });
    expect((await bookerMail(created.booking.id)).wording).not.toHaveProperty("reason");
  });

  it("the app's own reason reaches a German booker in German, an English one in English", async () => {
    const german = await setup({}, undefined, "de-DE");
    await cancelBySystem(db, { bookingId: german.booking.id, reason: "account_deleted", now: NOW });
    expect(await bookerMail(german.booking.id)).toMatchObject({ reason: "Der Gastgeber hat sein Konto gelöscht.", wording: { reason: "account_deleted" } });
    const english = await setup({}, undefined, "en");
    await cancelBySystem(db, { bookingId: english.booking.id, reason: "account_deleted", now: NOW });
    expect(await bookerMail(english.booking.id)).toMatchObject({ reason: "The host deleted their account.", title: "Intro between Ada and Grace" });
  });
});

describe("required cancellation reason", () => {
  beforeEach(() => resetDatabase(db));

  it("asks nobody by default", async () => {
    const created = await setup();
    expect(await code(cancelByAttendee(db, { uid: created.booking.uid, token: created.token, now: NOW }))).toBe("OK");
  });

  it("refuses the booker's empty or blank reason when the booker is asked, and keeps the trimmed one", async () => {
    const created = await setup({ cancellationReasonRequired: "attendee" });
    const ref = { uid: created.booking.uid, token: created.token, now: NOW };
    expect(await code(cancelByAttendee(db, ref))).toBe("REASON_REQUIRED");
    expect(await code(cancelByAttendee(db, { ...ref, reason: "   " }))).toBe("REASON_REQUIRED");
    expect(await statusOf(created.booking.id)).toBe("accepted");
    const cancelled = await cancelByAttendee(db, { ...ref, reason: "  Ill  " });
    expect(cancelled.booking).toMatchObject({ status: "cancelled", cancelledBy: "attendee", cancellationReason: "Ill" });
  });

  it("does not ask the host when only the booker is asked", async () => {
    const created = await setup({ cancellationReasonRequired: "attendee" });
    expect(await code(cancelByHost(db, { hostId: "host1", bookingId: created.booking.id, now: NOW }))).toBe("OK");
  });

  it("refuses the host's empty reason when the host is asked, through the dashboard and the API alike", async () => {
    const created = await setup({ cancellationReasonRequired: "host" });
    expect(await code(cancelByHost(db, { hostId: "host1", bookingId: created.booking.id, reason: " ", now: NOW }))).toBe("REASON_REQUIRED");
    expect(await code(cancelApiBooking(db, noJobs, { bookingId: created.booking.id, hostId: "host1", now: NOW }))).toBe("REASON_REQUIRED");
    expect(await statusOf(created.booking.id)).toBe("accepted");
    // The booker is not asked.
    expect(await code(cancelByAttendee(db, { uid: created.booking.uid, token: created.token, now: NOW }))).toBe("OK");
  });

  it("asks both sides with both, and never a system cancellation", async () => {
    const created = await setup({ cancellationReasonRequired: "both" });
    expect(await code(cancelByAttendee(db, { uid: created.booking.uid, token: created.token, now: NOW }))).toBe("REASON_REQUIRED");
    expect(await code(cancelByHost(db, { hostId: "host1", bookingId: created.booking.id, now: NOW }))).toBe("REASON_REQUIRED");
    expect(await code(cancelBySystem(db, { bookingId: created.booking.id, reason: "account_deleted", now: NOW }))).toBe("OK");
  });

  it("asks the booker before cancelling a whole series", async () => {
    const created = await setup({ cancellationReasonRequired: "attendee", recurringFrequency: "weekly", recurringMaxCount: 4 }, 2);
    expect(created.booking.recurringSeriesId).not.toBeNull();
    const ref = { uid: created.booking.uid, token: created.token, now: NOW };
    expect(await code(cancelSeriesByAttendee(db, ref))).toBe("REASON_REQUIRED");
    expect(await statusOf(created.booking.id)).toBe("accepted");
    expect(await cancelSeriesByAttendee(db, { ...ref, reason: "Moving away" })).toHaveLength(2);
  });

  it("tells the booking page and the host's list who is asked", async () => {
    const created = await setup({ cancellationReasonRequired: "host" });
    const manage = await findBookingForManage(db, created.booking.uid, created.token);
    expect(manage?.eventType.cancellationReasonRequired).toBe("host");
    const [row] = await listHostBookings(db, "host1", { tab: "upcoming", now: NOW });
    expect(row.hostReasonRequired).toBe(true);
  });
});
