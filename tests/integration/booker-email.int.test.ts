import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bookerEmailCode } from "@/db/schema";
import { cancelByAttendee, createBooking } from "@/features/bookings/server/service";
import { BookerCodeUsed, checkBookerCode, consumeBookerCode, sendBookerCode } from "@/features/bookings/server/verify-email";
import { createEventType, findPublicEventType, findPublicHost } from "@/features/event-types/server/service";
import { createMaintenanceHandler } from "@/jobs/maintenance";
import { booker, code, form, MON, NOW, world } from "./team-fixtures";
import { testDatabase } from "./helpers";

const { db, close } = testDatabase();
afterAll(close);

const queued: { queue: string; payload: { sealed?: string; to?: string } }[] = [];

vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("@/lib/security/public-limits", async (orig) => ({ ...(await orig<typeof import("@/lib/security/public-limits")>()), clientIp: () => "203.0.113.7" }));
vi.mock("@/lib/env", () => ({
  getEnv: () => ({ APP_URL: "https://cal.test", AUTH_SECRET: "test-secret-test-secret-test-secret-00", CAPTCHA: "none", JITSI_BASE_URL: "https://meet.jit.si", meetingServer: null }),
}));
vi.mock("@/lib/crypto/encryption", async (orig) => ({ ...(await orig<typeof import("@/lib/crypto/encryption")>()), cipherFromEnv: () => ({ encrypt: (s: string) => s, decrypt: (s: string) => s }) }));
vi.mock("@/lib/jobs/enqueue", () => ({
  enqueue: async (queue: string, payload: { sealed?: string; to?: string }) => {
    queued.push({ queue, payload });
    return "job";
  },
}));

const { createBookingAction, sendBookerCodeAction } = await import("@/features/bookings/server/public-actions");

const MINUTE = 60_000;
const ref = { username: "ada", slug: "intro" };

beforeEach(() => {
  queued.length = 0;
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => vi.useRealTimers());

async function setup(patch: Record<string, unknown> = {}) {
  await world(db);
  const id = await createEventType(db, "ada", form(patch), { defaultReminder: false });
  return id;
}

const attempt = (extra: Record<string, unknown> = {}, email = "b1@example.com") =>
  createBookingAction({
    ...ref,
    start: MON("10:00"),
    duration: 30,
    booker: { ...booker(), email },
    idempotencyKey: crypto.randomUUID(),
    ...extra,
  });

/** The code the last queued email carried. */
function sentCode(): string {
  const mail = queued.filter((q) => q.queue === "emailSend").at(-1)!;
  const props = JSON.parse(mail.payload.sealed!) as { subject: string };
  return /Your booking code: (\d{6})/.exec(props.subject)![1];
}

describe("email domain rule (EVT-022)", () => {
  it("createBooking refuses a blocked booker domain and ignores the guests' domains", async () => {
    await setup({ emailDomainRule: { mode: "block", domains: ["*.spam.io", "evil.com"] } });
    const host = (await findPublicHost(db, "ada"))!;
    const eventType = (await findPublicEventType(db, host.id, "intro"))!;
    const input = { host, eventType, start: MON("10:00"), durationMin: 30, booker: booker(), guests: ["g@evil.com"], now: NOW };
    expect(await code(createBooking(db, { ...input, booker: { ...booker(), email: "a@x.spam.io" } }))).toBe("EMAIL_DOMAIN");
    await expect(createBooking(db, input)).resolves.toBeDefined();
  });

  it("the public action says why", async () => {
    await setup({ emailDomainRule: { mode: "allow", domains: ["acme.com"] } });
    const result = await attempt({}, "a@other.org");
    expect(result).toMatchObject({ ok: false, message: "Bookings from this email address are not accepted for this event." });
    expect((await attempt({}, "a@acme.com")).ok).toBe(true);
  });

  it("rejects a malformed domain on the form", async () => {
    await expect(setup({ emailDomainRule: { mode: "allow", domains: ["not a domain"] } })).rejects.toThrow();
  });
});

describe("booker email verification (EVT-022)", () => {
  it("refuses a booking without a code, then books with the emailed code once", async () => {
    await setup({ requiresBookerEmailVerification: true });
    const missing = await attempt();
    expect(missing).toMatchObject({ ok: false, fieldErrors: { emailCode: "That code is not right or has expired." } });

    expect((await sendBookerCodeAction({ ...ref, email: "b1@example.com" })).ok).toBe(true);
    const mail = queued.find((q) => q.queue === "emailSend")!;
    expect(mail.payload.to).toBe("b1@example.com");
    const emailCode = sentCode();
    // The button speaks the language the code's words were written in (the page's; English outside a request).
    expect(JSON.parse(mail.payload.sealed!)).toMatchObject({ bookingUrl: "https://cal.test/ada/intro", locale: "en" });

    expect((await attempt({ emailCode })).ok).toBe(true);
    const again = await attempt({ emailCode, start: MON("11:00") });
    expect(again).toMatchObject({ ok: false, fieldErrors: { emailCode: "That code is not right or has expired." } });
  });

  it("a wrong code is refused and the stored value is not the code", async () => {
    const id = await setup({ requiresBookerEmailVerification: true });
    const { code: real } = await sendBookerCode(db, { eventTypeId: id, email: "b1@example.com", now: NOW });
    const [row] = await db.select().from(bookerEmailCode);
    expect(row.codeHash).not.toContain(real);
    const wrong = real === "000000" ? "000001" : "000000";
    expect(await checkBookerCode(db, { eventTypeId: id, email: "b1@example.com", code: wrong, now: NOW })).toBeNull();
    expect(await checkBookerCode(db, { eventTypeId: id, email: "B1@example.com", code: real, now: NOW })).toBe(row.id);
  });

  it("locks a code after six attempts, even for the right one", async () => {
    const id = await setup({ requiresBookerEmailVerification: true });
    const { code: real } = await sendBookerCode(db, { eventTypeId: id, email: "b1@example.com", now: NOW });
    const wrong = real === "000000" ? "000001" : "000000";
    for (let i = 0; i < 5; i++) expect(await checkBookerCode(db, { eventTypeId: id, email: "b1@example.com", code: wrong, now: NOW })).toBeNull();
    expect(await checkBookerCode(db, { eventTypeId: id, email: "b1@example.com", code: real, now: NOW })).toBeNull();
  });

  it("an expired code fails", async () => {
    const id = await setup({ requiresBookerEmailVerification: true });
    const { code: real } = await sendBookerCode(db, { eventTypeId: id, email: "b1@example.com", now: NOW });
    expect(await checkBookerCode(db, { eventTypeId: id, email: "b1@example.com", code: real, now: NOW + 10 * MINUTE + 1 })).toBeNull();
  });

  it("a booking the booker limit refuses leaves the code unused for the next try", async () => {
    await setup({ requiresBookerEmailVerification: true, maxActiveBookingsPerBooker: 1 });
    const host = (await findPublicHost(db, "ada"))!;
    const eventType = (await findPublicEventType(db, host.id, "intro"))!;
    const held = await createBooking(db, { host, eventType, start: MON("10:00"), durationMin: 30, booker: booker(), guests: [], now: NOW });
    await sendBookerCodeAction({ ...ref, email: "b1@example.com" });
    const emailCode = sentCode();

    const refused = await attempt({ emailCode, start: MON("11:00") });
    expect(refused).toMatchObject({ ok: false, message: expect.stringContaining("maximum number of upcoming bookings") });
    const [row] = await db.select().from(bookerEmailCode);
    expect(row.consumedAt).toBeNull();

    // The booker frees their place and tries again with the same code: no Resend needed.
    await cancelByAttendee(db, { uid: held.booking.uid, token: held.token, now: NOW });
    expect((await attempt({ emailCode, start: MON("11:00") })).ok).toBe(true);
    const [used] = await db.select().from(bookerEmailCode);
    expect(used.consumedAt).not.toBeNull();
  });

  it("a taken slot leaves the code unused, and a booking that is made uses it up", async () => {
    await setup({ requiresBookerEmailVerification: true });
    const host = (await findPublicHost(db, "ada"))!;
    const eventType = (await findPublicEventType(db, host.id, "intro"))!;
    await createBooking(db, { host, eventType, start: MON("10:00"), durationMin: 30, booker: booker(2), guests: [], now: NOW });
    await sendBookerCodeAction({ ...ref, email: "b1@example.com" });
    const emailCode = sentCode();

    expect(await attempt({ emailCode, start: MON("10:00") })).toMatchObject({ ok: false, message: expect.stringContaining("just taken") });
    expect((await attempt({ emailCode, start: MON("11:00") })).ok).toBe(true);
    // Used up: another booking with it is refused.
    expect(await attempt({ emailCode, start: MON("12:00") })).toMatchObject({ ok: false, fieldErrors: { emailCode: "That code is not right or has expired." } });
  });

  it("a wrong code still counts as an attempt, through the booking form too", async () => {
    await setup({ requiresBookerEmailVerification: true });
    await sendBookerCodeAction({ ...ref, email: "b1@example.com" });
    const emailCode = sentCode();
    const wrong = emailCode === "000000" ? "000001" : "000000";
    for (let i = 0; i < 5; i++) {
      expect(await attempt({ emailCode: wrong })).toMatchObject({ ok: false, fieldErrors: { emailCode: expect.any(String) } });
    }
    const [row] = await db.select().from(bookerEmailCode);
    expect(row).toMatchObject({ attempts: 5, consumedAt: null });
    // The sixth try fails even with the right code.
    expect(await attempt({ emailCode })).toMatchObject({ ok: false, fieldErrors: { emailCode: expect.any(String) } });
  });

  it("a code another booking used in the meantime is not used twice", async () => {
    const id = await setup({ requiresBookerEmailVerification: true });
    const { code: real } = await sendBookerCode(db, { eventTypeId: id, email: "b1@example.com", now: NOW });
    const codeId = (await checkBookerCode(db, { eventTypeId: id, email: "b1@example.com", code: real, now: NOW }))!;
    expect(codeId).not.toBeNull();
    await db.transaction((tx) => consumeBookerCode(tx, codeId, NOW));
    await expect(db.transaction((tx) => consumeBookerCode(tx, codeId, NOW))).rejects.toBeInstanceOf(BookerCodeUsed);
  });

  it("limits sends to five an hour per email", async () => {
    await setup({ requiresBookerEmailVerification: true });
    for (let i = 0; i < 5; i++) expect((await sendBookerCodeAction({ ...ref, email: "b1@example.com" })).ok).toBe(true);
    const sixth = await sendBookerCodeAction({ ...ref, email: "b1@example.com" });
    expect(sixth).toMatchObject({ ok: false, message: "Too many requests. Please wait a minute and try again." });
  });

  it("a reschedule with the manage token needs no code", async () => {
    await setup({ requiresBookerEmailVerification: true });
    await sendBookerCodeAction({ ...ref, email: "b1@example.com" });
    const first = await attempt({ emailCode: sentCode() });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const url = new URL(first.data.redirect, "https://cal.test");
    const moved = await attempt({
      start: MON("11:00"),
      reschedule: { uid: first.data.uid, token: url.searchParams.get("token")! },
    });
    expect(moved.ok).toBe(true);
  });

  it("a reschedule with the manage token but another email still needs a code", async () => {
    await setup({ requiresBookerEmailVerification: true });
    await sendBookerCodeAction({ ...ref, email: "b1@example.com" });
    const first = await attempt({ emailCode: sentCode() });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const url = new URL(first.data.redirect, "https://cal.test");
    const moved = await attempt(
      { start: MON("11:00"), reschedule: { uid: first.data.uid, token: url.searchParams.get("token")! } },
      "someone-else@example.com",
    );
    expect(moved).toMatchObject({ ok: false, fieldErrors: { emailCode: expect.any(String) } });
  });

  it("a reschedule with a wrong token still needs a code", async () => {
    await setup({ requiresBookerEmailVerification: true });
    const moved = await attempt({ start: MON("11:00"), reschedule: { uid: "nope", token: "x".repeat(20) } });
    expect(moved).toMatchObject({ ok: false, fieldErrors: { emailCode: expect.any(String) } });
  });

  it("refuses to send a code when verification is off", async () => {
    await setup();
    const result = await sendBookerCodeAction({ ...ref, email: "b1@example.com" });
    expect(result.ok).toBe(false);
    expect(queued).toEqual([]);
  });

  it("refuses to send a code to a blocked domain", async () => {
    await setup({ requiresBookerEmailVerification: true, emailDomainRule: { mode: "block", domains: ["evil.com"] } });
    const result = await sendBookerCodeAction({ ...ref, email: "a@evil.com" });
    expect(result.ok).toBe(false);
    expect(queued).toEqual([]);
  });

  it("the maintenance job prunes codes that expired over a day ago", async () => {
    const id = await setup({ requiresBookerEmailVerification: true });
    await sendBookerCode(db, { eventTypeId: id, email: "old@example.com", now: NOW - 2 * 86_400_000 });
    await sendBookerCode(db, { eventTypeId: id, email: "new@example.com", now: NOW });
    await createMaintenanceHandler({ db, now: () => new Date(NOW) })();
    const rows = await db.select({ email: bookerEmailCode.email }).from(bookerEmailCode).where(and(eq(bookerEmailCode.eventTypeId, id)));
    expect(rows.map((r) => r.email)).toEqual(["new@example.com"]);
  });
});
