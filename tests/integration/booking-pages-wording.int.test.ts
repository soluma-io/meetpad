import { sql } from "drizzle-orm";
import type { ReactElement } from "react";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { user } from "@/db/schema";
import { cancelByHost, cancelBySystem, createBooking } from "@/features/bookings/server/service";
import { DEFAULT_EVENT_TYPE, eventTypeFormSchema } from "@/features/event-types/schemas";
import { createEventType, findPublicEventType, findPublicHost } from "@/features/event-types/server/service";
import { ensureDefaultSchedule } from "@/features/schedules/server/service";
import { signAction } from "@/lib/security/signed-links";
import { resetDatabase, testDatabase } from "./helpers";

/**
 * A booking's default title and the app's own cancel reasons read in the reader's language on the
 * booking page, the host's decide page and the .ics download (EVT-017). The stored English stays;
 * an owner's own pattern and a reason a person typed are shown as they are.
 */

const SECRET = "test-secret-test-secret-test-secret-00";
const state = vi.hoisted(() => ({ locale: "en" as "en" | "de", db: undefined as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  const env = actual.parseEnv({
    NODE_ENV: "test",
    DATABASE_URL: "postgres://unused@localhost/unused",
    APP_URL: "https://meet.test",
    AUTH_SECRET: "test-secret-test-secret-test-secret-00",
    ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    SMTP_HOST: "localhost",
    SMTP_FROM: "MeetPad <no-reply@meet.test>",
  });
  return { ...actual, getEnv: () => env };
});
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => state.db }));
vi.mock("@/lib/tenant/origin", async (orig) => ({ ...(await orig<typeof import("@/lib/tenant/origin")>()), organizationAppUrl: async () => "https://meet.test" }));
vi.mock("@/lib/i18n/request", () => ({ requestLocale: async () => state.locale }));
vi.mock("next-intl/server", async () => {
  const { translator } = await import("@/lib/i18n/translator");
  return {
    getLocale: async () => state.locale,
    getTranslations: async (path: string) => {
      const [namespace, ...rest] = path.split(".");
      const t = translator(state.locale, namespace as never) as unknown as ((key: string, values?: object) => string) & { rich: unknown };
      const scoped = (key: string, values?: object) => t([...rest, key].join("."), values);
      return Object.assign(scoped, { rich: (key: string, values?: object) => scoped(key, values) });
    },
  };
});

const { db, close } = testDatabase();
state.db = db;
afterAll(close);

const bookingPage = await import("@/app/(site)/booking/[uid]/page");
const decidePage = await import("@/app/(site)/booking/[uid]/decide/page");
const { GET: icsRoute } = await import("@/app/api/bookings/[uid]/ics/route");

const DAY = 86_400_000;
/** A Monday at 10:00 UTC a month ahead: still upcoming when the page is read, so it offers calendar links. */
const MON_10 = (() => {
  const d = new Date(Date.now() + 30 * DAY);
  d.setUTCHours(10, 0, 0, 0);
  while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1);
  return d.getTime();
})();
const NOW = MON_10 - 4 * DAY;
const booker = { name: "Grace", email: "grace@example.com", timeZone: "UTC", locale: "en" };

async function book(patch: Record<string, unknown> = {}) {
  await resetDatabase(db);
  await db.execute(sql`TRUNCATE "booking", "schedule", "event_type", "slot_reservation" CASCADE`);
  await db.insert(user).values({ id: "host1", name: "Ada", email: "ada@example.com", username: "ada", emailVerified: true, timeZone: "UTC" });
  await ensureDefaultSchedule(db, "host1", "UTC");
  await createEventType(db, "host1", eventTypeFormSchema.parse({ ...DEFAULT_EVENT_TYPE, title: "Intro", slug: "intro", minNoticeMinutes: 0, ...patch }), {});
  const host = (await findPublicHost(db, "ada"))!;
  const eventType = (await findPublicEventType(db, host.id, "intro"))!;
  return createBooking(db, { host, eventType, start: MON_10, durationMin: 30, booker, guests: [], now: NOW });
}

/** Every text and link of a page's tree, without rendering its components. */
function textIn(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textIn).join(" | ");
  const props = (node as ReactElement<{ href?: string; children?: unknown }> | null)?.props;
  if (!props) return "";
  return [props.href, textIn(props.children)].filter(Boolean).join(" | ");
}

const page = async (uid: string, token?: string) =>
  textIn(await bookingPage.default({ params: Promise.resolve({ uid }), searchParams: Promise.resolve(token ? { token } : {}) } as never));

async function decide(id: string, uid: string) {
  const exp = String(Date.now() + DAY);
  const sig = signAction(SECRET, { subject: id, action: "accept", expiresAt: Number(exp) });
  return textIn(await decidePage.default({ params: Promise.resolve({ uid }), searchParams: Promise.resolve({ action: "accept", exp, sig }) } as never));
}

async function ics(uid: string, token?: string) {
  const response = await icsRoute(new Request(`https://meet.test/api/bookings/${uid}/ics${token ? `?token=${token}` : ""}`), { params: Promise.resolve({ uid }) } as never);
  expect(response.status).toBe(200);
  return (await response.text()).replace(/\r\n[ \t]/g, "");
}

const summary = (text: string) => text.match(/^SUMMARY:(.*)$/m)?.[1]?.trim();

beforeEach(() => {
  state.locale = "en";
});

describe("the booking page", () => {
  it("names the booking by its default title in the page's language, also in the calendar links", async () => {
    const { booking: b, token } = await book();
    const en = await page(b.uid, token);
    expect(en).toContain("Intro between Ada and Grace");
    expect(en).toMatch(/calendar\.google\.com[^|]*text=Intro\+between\+Ada\+and\+Grace/);
    state.locale = "de";
    const de = await page(b.uid, token);
    expect(de).toContain("Intro zwischen Ada und Grace");
    expect(de).not.toContain("Intro between");
    // Google's and Outlook's links carry the title the page shows.
    expect(de).toMatch(/calendar\.google\.com[^|]*text=Intro\+zwischen\+Ada\+und\+Grace/);
    expect(de).toMatch(/outlook\.live\.com[^|]*subject=Intro\+zwischen\+Ada\+und\+Grace/);
  });

  it("shows an owner's own pattern as stored, and a visitor without the token only the event and host", async () => {
    const { booking: b, token } = await book({ eventNameTemplate: "{event} · {attendee}" });
    state.locale = "de";
    expect(await page(b.uid, token)).toContain("Intro · Grace");
    const anonymous = await page(b.uid);
    expect(anonymous).toContain("Intro mit Ada");
    expect(anonymous).not.toContain("Grace");
  });

  it("words the app's own cancel reason in the page's language, a person's as typed", async () => {
    const { booking: b, token } = await book();
    await cancelBySystem(db, { bookingId: b.id, reason: "host_removed", now: NOW });
    expect(await page(b.uid, token)).toContain("The host is no longer available.");
    state.locale = "de";
    const de = await page(b.uid, token);
    expect(de).toContain("Der Gastgeber ist nicht mehr verfügbar.");
    expect(de).not.toContain("The host is no longer available.");

    const typed = await book();
    await cancelByHost(db, { hostId: "host1", bookingId: typed.booking.id, reason: "The host is no longer available.", now: NOW });
    expect(await page(typed.booking.uid, typed.token)).toContain("The host is no longer available.");
  });
});

describe("the host's decide page", () => {
  it("names the request by its default title in the page's language, an owner's pattern as stored", async () => {
    const { booking: b } = await book({ requiresConfirmation: true });
    expect(await decide(b.id, b.uid)).toContain("Intro between Ada and Grace");
    state.locale = "de";
    expect(await decide(b.id, b.uid)).toContain("Intro zwischen Ada und Grace");
    const own = await book({ requiresConfirmation: true, eventNameTemplate: "{event} · {attendee}" });
    expect(await decide(own.booking.id, own.booking.uid)).toContain("Intro · Grace");
  });
});

describe("the .ics download", () => {
  it("is summarized in the request's language, with or without the token", async () => {
    const { booking: b, token } = await book();
    expect(summary(await ics(b.uid, token))).toBe("Intro between Ada and Grace");
    expect(summary(await ics(b.uid))).toBe("Intro with Ada");
    state.locale = "de";
    expect(summary(await ics(b.uid, token))).toBe("Intro zwischen Ada und Grace");
    expect(summary(await ics(b.uid))).toBe("Intro mit Ada");
  });

  it("keeps an owner's own pattern as stored", async () => {
    const { booking: b, token } = await book({ eventNameTemplate: "{event} · {attendee}" });
    state.locale = "de";
    expect(summary(await ics(b.uid, token))).toBe("Intro · Grace");
  });
});
