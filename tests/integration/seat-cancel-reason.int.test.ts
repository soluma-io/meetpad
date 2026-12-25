import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attendee, booking } from "@/db/schema";
import { createBooking } from "@/features/bookings/server/service";
import { createEventType, findPublicEventType, findPublicHost } from "@/features/event-types/server/service";
import { booker, form, MON, NOW, world } from "./team-fixtures";
import { testDatabase } from "./helpers";

/** EVT-012: a seat holder giving up their seat is asked for a reason like any booker, and the host hears it. */

const { db, close } = testDatabase();
afterAll(close);

const queued: { queue: string; payload: { to?: string; template?: string; sealed?: string; bookingId?: string; event?: string } }[] = [];

vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("@/lib/security/public-limits", async (orig) => ({ ...(await orig<typeof import("@/lib/security/public-limits")>()), clientIp: () => "203.0.113.7" }));
vi.mock("@/lib/env", () => ({
  getEnv: () => ({ APP_URL: "https://cal.test", AUTH_SECRET: "test-secret-test-secret-test-secret-00", CAPTCHA: "none", JITSI_BASE_URL: "https://meet.jit.si", meetingServer: null }),
}));
vi.mock("@/lib/crypto/encryption", async (orig) => ({ ...(await orig<typeof import("@/lib/crypto/encryption")>()), cipherFromEnv: () => ({ encrypt: (s: string) => s, decrypt: (s: string) => s }) }));
vi.mock("@/lib/jobs/enqueue", () => ({
  enqueue: async (queue: string, payload: { sealed?: string }) => {
    queued.push({ queue, payload });
    return "job";
  },
}));

const { cancelBookingAction } = await import("@/features/bookings/server/public-actions");

beforeEach(() => {
  queued.length = 0;
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => vi.useRealTimers());

/** Two seats of one seated booking. */
async function seated(patch: Record<string, unknown> = {}, secondLocale = "en") {
  await world(db);
  await createEventType(db, "ada", form({ seatsPerSlot: 3, ...patch }), { defaultReminder: false });
  const host = (await findPublicHost(db, "ada"))!;
  const eventType = (await findPublicEventType(db, host.id, "intro"))!;
  const input = { host, eventType, start: MON("10:00"), durationMin: 30, guests: [] as string[], now: NOW };
  const one = await createBooking(db, { ...input, booker: booker(1) });
  const two = await createBooking(db, { ...input, booker: { ...booker(2), locale: secondLocale } });
  return { one, two, uid: one.booking.uid };
}

const seatEmails = async (bookingId: string) => (await db.select({ email: attendee.email }).from(attendee).where(eq(attendee.bookingId, bookingId))).map((a) => a.email).toSorted();

/** The props of the queued booking emails, by recipient. */
const mails = () =>
  Object.fromEntries(
    queued
      .filter((q) => q.queue === "emailSend")
      .map((q) => [q.payload.to!, { template: q.payload.template, props: JSON.parse(q.payload.sealed!) as { reason?: string; title?: string; wording?: unknown } }]),
  );

describe("a seat holder cancelling their seat (EVT-012)", () => {
  it("is refused without the reason the event type asks of bookers, and keeps the seat", async () => {
    const { two, uid, one } = await seated({ cancellationReasonRequired: "attendee" });
    for (const reason of [undefined, "   "]) {
      const result = await cancelBookingAction({ uid, token: two.token, reason });
      expect(result).toEqual({ ok: false, message: "Please give a reason for cancelling.", fieldErrors: { reason: "Please give a reason for cancelling." } });
    }
    expect(await seatEmails(one.booking.id)).toEqual(["b1@example.com", "b2@example.com"]);
    expect(queued).toEqual([]);
  });

  it("asks for a reason with both, but not when only the host is asked", async () => {
    const both = await seated({ cancellationReasonRequired: "both" });
    expect(await cancelBookingAction({ uid: both.uid, token: both.two.token })).toMatchObject({ ok: false, fieldErrors: { reason: expect.any(String) } });
    const host = await seated({ cancellationReasonRequired: "host" });
    expect(await cancelBookingAction({ uid: host.uid, token: host.two.token })).toEqual({ ok: true });
  });

  it("with the reason gives up the seat and tells the host why", async () => {
    const { two, uid, one } = await seated({ cancellationReasonRequired: "attendee" });
    expect(await cancelBookingAction({ uid, token: two.token, reason: "  Double-booked  " })).toEqual({ ok: true });
    expect(await seatEmails(one.booking.id)).toEqual(["b1@example.com"]);
    const sent = mails();
    expect(Object.keys(sent).toSorted()).toEqual(["ada@example.com", "b2@example.com"]);
    expect(sent["ada@example.com"]).toMatchObject({ template: "booking-cancelled", props: { reason: "Double-booked" } });
    expect(sent["b2@example.com"].props.reason).toBe("Double-booked");
    // The booking goes on and keeps no reason of its own.
    const [row] = await db.select().from(booking).where(eq(booking.id, one.booking.id));
    expect(row).toMatchObject({ status: "accepted", cancellationReason: null });
  });

  it("a German seat's own reason stays as typed; the seated title is worded for each reader", async () => {
    const { two, uid } = await seated({}, "de-DE");
    expect(await cancelBookingAction({ uid, token: two.token, reason: "Leider krank" })).toEqual({ ok: true });
    const sent = mails();
    expect(sent["b2@example.com"].props).toMatchObject({ reason: "Leider krank", title: "Intro mit Ada", wording: { title: { kind: "with", event: "Intro", host: "Ada" } } });
    expect(sent["b2@example.com"].props.wording).not.toHaveProperty("reason");
    expect(sent["ada@example.com"].props).toMatchObject({ reason: "Leider krank", title: "Intro with Ada" });
  });

  it("passes on an optional reason too", async () => {
    const { two, uid } = await seated();
    expect(await cancelBookingAction({ uid, token: two.token, reason: "Feeling ill" })).toEqual({ ok: true });
    expect(mails()["ada@example.com"].props.reason).toBe("Feeling ill");
  });

  it("the last seat cancels the booking and keeps the reason on it", async () => {
    const { one, two, uid } = await seated({ cancellationReasonRequired: "attendee" });
    expect(await cancelBookingAction({ uid, token: two.token, reason: "Busy" })).toEqual({ ok: true });
    expect(await cancelBookingAction({ uid, token: one.token })).toMatchObject({ ok: false, fieldErrors: { reason: expect.any(String) } });
    expect(await cancelBookingAction({ uid, token: one.token, reason: " Nobody left " })).toEqual({ ok: true });
    const [row] = await db.select().from(booking).where(eq(booking.id, one.booking.id));
    expect(row).toMatchObject({ status: "cancelled", cancelledBy: "attendee", cancellationReason: "Nobody left" });
    expect(queued.at(-1)).toMatchObject({ queue: "bookingProcess", payload: { bookingId: one.booking.id, event: "cancelled" } });
  });
});
