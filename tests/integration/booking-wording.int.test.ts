import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { booking, user } from "@/db/schema";
import { DEFAULT_EVENT_TYPE, eventTypeFormSchema } from "@/features/event-types/schemas";
import { createEventType, findPublicEventType, findPublicHost } from "@/features/event-types/server/service";
import { cancelByHost, cancelBySystem, createBooking } from "@/features/bookings/server/service";
import { reasonFor, titleFor } from "@/features/bookings/server/wording";
import { ensureDefaultSchedule } from "@/features/schedules/server/service";
import { resetDatabase, testDatabase } from "./helpers";

const { db, close } = testDatabase();
afterAll(close);

const NOW = Date.parse("2026-10-01T08:00:00Z");
const MONDAY_10 = Date.parse("2026-10-05T10:00:00Z");
const booker = { name: "Lena Fischer", email: "lena@example.com", timeZone: "Europe/Berlin", locale: "de-DE" };

async function book(patch: Partial<typeof DEFAULT_EVENT_TYPE> = {}) {
  await resetDatabase(db);
  await db.execute(sql`TRUNCATE "booking", "schedule", "event_type", "slot_reservation" CASCADE`);
  await db.insert(user).values({ id: "host1", name: "Ada Host", email: "ada@example.com", username: "ada", emailVerified: true, timeZone: "UTC", locale: "en" });
  await ensureDefaultSchedule(db, "host1", "UTC");
  await createEventType(db, "host1", eventTypeFormSchema.parse({ ...DEFAULT_EVENT_TYPE, title: "Intro call", slug: "intro", minNoticeMinutes: 0, ...patch }));
  const host = (await findPublicHost(db, "ada"))!;
  const eventType = (await findPublicEventType(db, host.id, "intro"))!;
  return createBooking(db, { host, eventType, start: MONDAY_10, durationMin: 30, booker, guests: [], now: NOW });
}

const row = async (id: string) => (await db.select().from(booking).where(eq(booking.id, id)))[0];

describe("booking wording", () => {
  beforeEach(() => resetDatabase(db));

  it("a default title is stored in English as before, with its parts for every reader", async () => {
    const created = await book();
    const b = await row(created.booking.id);
    expect(b.title).toBe("Intro call between Ada Host and Lena Fischer");
    expect(b.wording).toEqual({ title: { kind: "between", event: "Intro call", host: "Ada Host", attendee: "Lena Fischer" } });
    expect(titleFor(b, "de-DE")).toBe("Intro call zwischen Ada Host und Lena Fischer");
    expect(titleFor(b, "en")).toBe(b.title);
  });

  it("an owner's own pattern is theirs: no parts, the same for every reader", async () => {
    const created = await book({ eventNameTemplate: "{event} – {attendee}" });
    const b = await row(created.booking.id);
    expect(b.title).toBe("Intro call – Lena Fischer");
    expect(b.wording).toBeNull();
    expect(titleFor(b, "de")).toBe("Intro call – Lena Fischer");
  });

  it("a seated booking's default never names an attendee", async () => {
    const created = await book({ seatsPerSlot: 5 });
    const b = await row(created.booking.id);
    expect(b.title).toBe("Intro call with Ada Host");
    expect(titleFor(b, "de")).toBe("Intro call mit Ada Host");
  });

  it("a system cancel stores the English reason and its key, and keeps the title's parts", async () => {
    const created = await book();
    await cancelBySystem(db, { bookingId: created.booking.id, reason: "account_deleted", now: NOW });
    const b = await row(created.booking.id);
    expect(b).toMatchObject({ status: "cancelled", cancelledBy: "system", cancellationReason: "The host deleted their account." });
    expect(b.wording).toEqual({ title: { kind: "between", event: "Intro call", host: "Ada Host", attendee: "Lena Fischer" }, reason: "account_deleted" });
    expect(reasonFor(b, "de")).toBe("Der Gastgeber hat sein Konto gelöscht.");
  });

  it("a host's typed reason is theirs, even in the app's words", async () => {
    const created = await book();
    await cancelByHost(db, { hostId: "host1", bookingId: created.booking.id, reason: "The host is no longer available.", now: NOW });
    const b = await row(created.booking.id);
    expect(b.wording).toEqual({ title: expect.any(Object) });
    expect(reasonFor(b, "de")).toBe("The host is no longer available.");
  });

  it("a booking written by 0.55.1 (no wording) reads as stored", async () => {
    const created = await book();
    await db.update(booking).set({ wording: null }).where(eq(booking.id, created.booking.id));
    const b = await row(created.booking.id);
    expect(titleFor(b, "de")).toBe("Intro call between Ada Host and Lena Fischer");
  });
});
