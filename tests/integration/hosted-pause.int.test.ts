import { eq, sql } from "drizzle-orm";
import type { Metadata } from "next";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { booking, hostedAccount, membership, organization, routingFormResponse, slotReservation, user } from "@/db/schema";
import { createTenantDatabase, runAsTenant } from "@/db/tenant";
import { hostCreateBooking } from "@/features/bookings/server/host-booking";
import { createBooking } from "@/features/bookings/server/create";
import { requestReschedule } from "@/features/bookings/server/reschedule-request";
import { findBookingForManage, holdSlot } from "@/features/bookings/server/service";
import { createEventType, findPublicEventType, findPublicHost } from "@/features/event-types/server/service";
import { clearHostedCache } from "@/features/hosted/server/account";
import { DAY_MS } from "@/features/hosted/state";
import { routingFormSchema } from "@/features/routing-forms/schemas";
import { createForm } from "@/features/routing-forms/server/service";
import { createTeamEventType, setHosts } from "@/features/teams/server/event-types";
import { createTeam } from "@/features/teams/server/service";
import { resetApiRates } from "@/lib/api/auth";
import { createCipher } from "@/lib/crypto/encryption";
import { newId } from "@/lib/ids";
import { clearAuditLog, resetDatabase, testDatabase } from "./helpers";
import { type ApiAuth, apiAuth, booker, code, form, MON, NOW, person } from "./team-fixtures";
import { appRoleUrl, createAppRole, removeOtherOrganizations } from "./tenant-helpers";

/**
 * A paused organization takes no new bookings, by any way in (ADR-0024), while the bookings it has
 * can be seen and cancelled. "acme" signed itself up and its trial is over; "beta" was made by the
 * platform, has no trial, and books as ever. Requests run as the app role, under row-level security.
 */

const VISITOR = "This page isn't taking bookings right now. Please contact the organizer directly.";
const HOST = "New bookings are paused until billing is added.";
/** Nothing a visitor reads may tell why. */
const REASONS = /trial|billing|plan|paid|payment|subscri|invoice|test|abo\b|zahl|rechnung|tarif/i;

const ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
const SELF_SERVE = { url: "https://app.meetpad.test", host: "app.meetpad.test", offer: null, baseDomain: "meetpad.test", trialDays: 7, retentionDays: 30 };
const ENV = {
  APP_URL: "https://meet.example.com",
  AUTH_SECRET: "test-secret-test-secret-test-secret-00",
  ENCRYPTION_KEY,
  CAPTCHA: "none",
  JITSI_BASE_URL: "https://meet.jit.si",
  PAYMENT_HOLD_MINUTES: 15,
  TRUSTED_PROXIES: [],
  meetingServer: null,
  selfServe: SELF_SERVE,
  billing: { currency: "USD", monthlyPrice: 1000, yearlyPrice: 800, minSeats: 3, stripe: { secretKey: "sk_test_x", webhookSecret: "whsec_x" } },
};
const state = vi.hoisted(() => ({
  env: {} as Record<string, unknown>,
  db: undefined as unknown,
  locale: "en" as "en" | "de",
  jobs: [] as { key: string; payload: Record<string, unknown> }[],
}));
vi.mock("@/lib/env", () => ({ getEnv: () => state.env }));
vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => state.db }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }) }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next-intl/server", async () => {
  const { translator } = await import("@/lib/i18n/translator");
  return {
    getLocale: async () => state.locale,
    getTranslations: async (path: string) => {
      const [namespace, ...rest] = path.split(".");
      const t = translator(state.locale, namespace as never) as unknown as (key: string, values?: object) => string;
      return (key: string, values?: object) => t([...rest, key].join("."), values);
    },
  };
});
vi.mock("@/lib/security/public-limits", async (orig) => ({ ...(await orig<typeof import("@/lib/security/public-limits")>()), clientIp: () => "203.0.113.7" }));
vi.mock("@/lib/tenant/origin", async (orig) => ({ ...(await orig<typeof import("@/lib/tenant/origin")>()), organizationAppUrl: async () => "https://acme.meetpad.test" }));
vi.mock("@/lib/jobs/enqueue", async (orig) => ({
  ...(await orig<typeof import("@/lib/jobs/enqueue")>()),
  enqueue: async (key: string, payload: Record<string, unknown>) => {
    state.jobs.push({ key, payload });
    return "job";
  },
}));

const actions = await import("@/features/bookings/server/public-actions");
const { submitRoutingFormAction } = await import("@/features/routing-forms/server/actions");
const slotsRoute = await import("@/app/api/public/slots/route");
const apiBookings = await import("@/app/api/v1/bookings/route");
const apiReschedule = await import("@/app/api/v1/bookings/[uid]/reschedule/route");
const apiAsk = await import("@/app/api/v1/bookings/[uid]/reschedule-request/route");
const apiCancel = await import("@/app/api/v1/bookings/[uid]/cancel/route");
const apiSlots = await import("@/app/api/v1/slots/route");
const apiReserve = await import("@/app/api/v1/slots/reservations/route");
const headless = await import("@/app/(site)/forms/[id]/route/route");
const { BookingPaused } = await import("@/features/hosted/components/booking-paused");
const pages = {
  profile: await import("@/app/(site)/[username]/page"),
  event: await import("@/app/(site)/[username]/[slug]/page"),
  team: await import("@/app/(site)/team/[team]/page"),
  teamEvent: await import("@/app/(site)/team/[team]/[slug]/page"),
  form: await import("@/app/(site)/forms/[id]/page"),
  booking: await import("@/app/(site)/booking/[uid]/page"),
};

let owner: ReturnType<typeof testDatabase>;
let app: { db: Database; close: () => Promise<void> };
const cipher = createCipher({ current: ENCRYPTION_KEY });

type World = { org: string; ada: string; intro: string; secret: string; team: string; teamType: string; form: string; api: ApiAuth };
const worlds: Record<string, World> = {};
const as = <T>(org: string, fn: () => Promise<T>) => runAsTenant(org, fn);

/** One organization with a person, a group partner, a personal and a team event type, a form and an app. */
async function build(org: string): Promise<World> {
  await owner.db.insert(organization).values({ id: org, name: org, slug: org });
  return as(org, async () => {
    const db = app.db;
    const ada = `${org}-ada`;
    const bob = `${org}-bob`;
    await person(db, ada, "Ada", { username: "ada", role: "admin", email: `ada@${org}.example` });
    await person(db, bob, "Bob", { username: "bob", email: `bob@${org}.example` });
    const admin = { id: ada, role: "admin" as const };
    const team = await createTeam(db, ada, { name: "Sales", slug: "sales", logoUrl: null, brandColor: null });
    await db.insert(membership).values({ teamId: team, userId: ada, isManager: true }).onConflictDoNothing();
    await db.insert(membership).values({ teamId: team, userId: bob }).onConflictDoNothing();
    const intro = await createEventType(db, ada, form({ slug: "intro", title: "Intro" }), { defaultReminder: false });
    const secret = await createEventType(db, ada, form({ slug: "secret", title: "Secret", linkOnly: true }), { defaultReminder: false });
    await createEventType(db, ada, form({ slug: "checked", title: "Checked", requiresBookerEmailVerification: true }), { defaultReminder: false });
    const teamType = await createTeamEventType(db, admin, team, "round_robin", form({ slug: "demo", title: "Demo" }));
    await setHosts(db, admin, team, teamType, { hosts: [{ userId: bob, isFixed: false, weight: 100, priority: 2 }], roundRobinWindowDays: 30 });
    const routing = await createForm(
      db,
      admin,
      null,
      routingFormSchema.parse({ name: "Contact us", fields: [{ key: "company", label: "Company", type: "text", required: false }], rules: [], fallback: { kind: "event_type", eventTypeId: intro } }),
    );
    const api = await apiAuth(db, ada, ["bookings:create", "bookings:write", "bookings:read", "slots:read"]);
    return { org, ada, intro, secret, team, teamType, form: routing, api };
  });
}

const setTrialEnd = async (org: string, at: number) => {
  await owner.db
    .insert(hostedAccount)
    .values({ id: newId(), organizationId: org, plan: "organization", trialEndsAt: new Date(at) })
    .onConflictDoUpdate({ target: hostedAccount.organizationId, set: { trialEndsAt: new Date(at) } });
  clearHostedCache();
};
const pause = () => setTrialEnd("acme", NOW - DAY_MS);
const open = () => setTrialEnd("acme", NOW + 3 * DAY_MS);

const rows = (table: typeof booking | typeof slotReservation | typeof routingFormResponse, org: string) => owner.db.$count(table, eq(table.organizationId, org));
const bookInput = (hhmm: string, extra: Record<string, unknown> = {}) =>
  ({ username: "ada", slug: "intro", start: MON(hhmm), duration: 30, booker: booker(1), idempotencyKey: crypto.randomUUID(), ...extra }) as never;
/** A booking made on the public page, with the link its booker got. */
async function made(org: string, hhmm = "09:00"): Promise<{ uid: string; token: string; id: string }> {
  const result = await as(org, () => actions.createBookingAction(bookInput(hhmm)));
  if (!result.ok) throw new Error(result.message);
  const [row] = await owner.db.select({ id: booking.id }).from(booking).where(eq(booking.uid, result.data.uid));
  return { uid: result.data.uid, id: row.id, token: new URL(result.data.redirect, "https://x.test").searchParams.get("token")! };
}

const request = (path: string, api: ApiAuth, body?: unknown, idem?: string) =>
  new Request(`https://acme.meetpad.test${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...api, "content-type": "application/json", ...(idem && { "idempotency-key": idem }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
const iso = (hhmm: string) => new Date(MON(hhmm)).toISOString();
const guest = { name: "Grace", email: "grace@example.com", timeZone: "UTC" };
const answer = async (res: Response) => ({ status: res.status, code: ((await res.json()) as { error?: { code?: string } }).error?.code });
const PAUSED_ANSWER = { status: 403, code: "booking_paused" };

/** Follows the page's own components (server components are functions) down to its first element. */
async function resolved(element: unknown): Promise<{ paused: boolean; element: ReactElement }> {
  let current = element as ReactElement<Record<string, unknown>>;
  let paused = false;
  while (typeof current.type === "function") {
    paused ||= current.type === BookingPaused;
    current = (await (current.type as (props: unknown) => unknown)(current.props)) as typeof current;
  }
  return { paused, element: current };
}

/** Where a rendered tree's links lead, and the booking its cancel form is for. */
function linksIn(node: unknown): string {
  if (Array.isArray(node)) return node.map(linksIn).join(" ");
  const props = (node as ReactElement<{ href?: string; uid?: string; children?: unknown }> | null)?.props;
  if (!props) return "";
  return [props.href, props.uid && `cancel:${props.uid}`, linksIn(props.children)].filter(Boolean).join(" ");
}

type AnyPage = { default: (props: never) => Promise<unknown>; generateMetadata: (props: never) => Promise<Metadata> };
async function visit(org: string, page: unknown, params: Record<string, string>, query: Record<string, string> = {}) {
  const { default: Page, generateMetadata } = page as AnyPage;
  const props = { params: Promise.resolve(params), searchParams: Promise.resolve(query) } as never;
  return as(org, async () => {
    const { paused, element } = await resolved(await Page(props));
    return { paused, html: paused ? renderToStaticMarkup(element) : "", metadata: await generateMetadata(props) };
  });
}

beforeAll(async () => {
  owner = testDatabase();
  await createAppRole(owner.db);
  app = createTenantDatabase(appRoleUrl(owner.url), 5);
  state.db = app.db;
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await clearAuditLog(owner.db);
  await removeOtherOrganizations(owner.db);
  await app.close();
  await owner.close();
});
beforeEach(async () => {
  vi.stubEnv("MULTI_TENANT", "true");
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  state.env = ENV;
  state.locale = "en";
  clearHostedCache();
  resetApiRates();
  await resetDatabase(owner.db);
  await clearAuditLog(owner.db);
  await removeOtherOrganizations(owner.db);
  for (const org of ["acme", "beta"]) worlds[org] = await build(org);
  await open();
  state.jobs.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe("every way to make a booking", () => {
  it("refuses createBooking itself, whoever calls it", async () => {
    const target = await as("acme", async () => {
      const host = (await findPublicHost(app.db, "ada"))!;
      return { host, eventType: (await findPublicEventType(app.db, host.id, "intro"))! };
    });
    const attempt = () => as("acme", () => createBooking(app.db, { ...target, start: MON("09:00"), durationMin: 30, booker: booker(1), guests: [], now: NOW }));
    await pause();
    expect(await code(attempt())).toBe("PAUSED");
    expect(await rows(booking, "acme")).toBe(0);
    await open();
    expect(await code(attempt())).toBe("OK");
  });

  it("refuses the booking page's form, for a person, a team and a new time for an old booking", async () => {
    const old = await made("acme");
    await pause();
    const refused = { ok: false, message: VISITOR };
    expect(await as("acme", () => actions.createBookingAction(bookInput("10:00")))).toEqual(refused);
    expect(await as("acme", () => actions.createBookingAction(bookInput("10:00", { username: undefined, team: "sales", slug: "demo" })))).toEqual(refused);
    expect(await as("acme", () => actions.createBookingAction(bookInput("10:00", { embed: true })))).toEqual(refused);
    expect(await as("acme", () => actions.createBookingAction(bookInput("10:00", { reschedule: { uid: old.uid, token: old.token } })))).toEqual(refused);
    expect(await rows(booking, "acme")).toBe(1);
  });

  it("says the operator's own words, when it has some", async () => {
    state.env = { ...ENV, selfServe: { ...SELF_SERVE, pausedText: "Back soon." } };
    await pause();
    expect(await as("acme", () => actions.createBookingAction(bookInput("10:00")))).toEqual({ ok: false, message: "Back soon." });
  });

  it("holds no time, on the page or for anyone who calls holdSlot", async () => {
    await pause();
    const hold = { username: "ada", slug: "intro", start: MON("09:00"), duration: 30, holdToken: "h".repeat(24) };
    expect(await as("acme", () => actions.holdSlotAction(hold))).toEqual({ ok: false, message: VISITOR });
    // A team's time is never held; the page still says why nothing can be picked.
    expect(await as("acme", () => actions.holdSlotAction({ ...hold, username: "", team: "sales", slug: "demo" }))).toEqual({ ok: false, message: VISITOR });
    const direct = as("acme", async () => {
      const host = (await findPublicHost(app.db, "ada"))!;
      await holdSlot(app.db, { host, eventType: (await findPublicEventType(app.db, host.id, "intro"))!, start: MON("09:00"), durationMin: 30, token: "t".repeat(24), now: NOW });
    });
    expect(await code(direct)).toBe("PAUSED");
    expect(await rows(slotReservation, "acme")).toBe(0);
  });

  it("sends no email code", async () => {
    await pause();
    expect(await as("acme", () => actions.sendBookerCodeAction({ username: "ada", slug: "checked", email: "grace@example.com" }))).toEqual({ ok: false, message: VISITOR });
    expect(state.jobs).toEqual([]);
  });

  it("answers the calendar's question for times with 403", async () => {
    const window = { start: MON("00:00"), end: MON("23:00"), duration: 30 };
    const ask = (query: Record<string, unknown>) =>
      as("acme", () => slotsRoute.POST(new Request("https://acme.meetpad.test/api/public/slots", { method: "POST", body: JSON.stringify({ ...window, ...query }) })));
    expect((await ask({ username: "ada", slug: "intro" })).status).toBe(200);
    await pause();
    for (const query of [{ username: "ada", slug: "intro" }, { team: "sales", slug: "demo" }]) {
      const res = await ask(query);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "PAUSED", message: VISITOR });
    }
    const viaGet = await as("acme", () =>
      slotsRoute.GET(new Request(`https://acme.meetpad.test/api/public/slots?username=ada&slug=intro&duration=30&start=${window.start}&end=${window.end}`)),
    );
    expect(viaGet.status).toBe(403);
    // What isn't there, or is only for people with its link, says no more than before.
    expect((await ask({ username: "ada", slug: "nope" })).status).toBe(404);
    expect((await ask({ username: "ada", slug: "secret" })).status).toBe(404);
  });

  it("refuses a host's own booking, and says what to do", async () => {
    await pause();
    const input = { eventTypeId: worlds.acme.intro, start: MON("09:00"), durationMin: 30, attendee: booker(1), guests: [], responses: {}, anyTime: false };
    const deps = { cipher, enqueue: (async () => "job") as never, now: NOW };
    const result = await as("acme", () => hostCreateBooking(app.db, { id: worlds.acme.ada, role: "admin" }, input, deps));
    expect(result).toEqual({ ok: false, message: HOST });
    expect(await rows(booking, "acme")).toBe(0);
  });

  it("doesn't ask a booker for a new time they couldn't pick", async () => {
    const old = await made("acme");
    await pause();
    const result = await as("acme", () => requestReschedule(app.db, cipher.forOrganization("acme"), { hostId: worlds.acme.ada, bookingId: old.id, now: NOW, appUrl: "https://x.test" }));
    expect(result).toEqual({ ok: false, reason: "PAUSED" });
    expect((await owner.db.select({ at: booking.rescheduleRequestedAt }).from(booking))[0].at).toBeNull();
  });

  it("refuses the API with 403 booking_paused", async () => {
    const old = await made("acme");
    await pause();
    const { api, intro } = worlds.acme;
    const body = { eventTypeId: intro, start: iso("10:00"), attendee: guest };
    const uid = { params: Promise.resolve({ uid: old.uid }) } as never;
    expect(await answer(await as("acme", () => apiBookings.POST(request("/api/v1/bookings", api, body, "k1"))))).toEqual(PAUSED_ANSWER);
    expect(await answer(await as("acme", () => apiReschedule.POST(request(`/api/v1/bookings/${old.uid}/reschedule`, api, { start: iso("11:00") }), uid)))).toEqual(PAUSED_ANSWER);
    expect(await answer(await as("acme", () => apiAsk.POST(request(`/api/v1/bookings/${old.uid}/reschedule-request`, api, {}), uid)))).toEqual(PAUSED_ANSWER);
    expect(await answer(await as("acme", () => apiReserve.POST(request("/api/v1/slots/reservations", api, { eventTypeId: intro, start: iso("10:00") }))))).toEqual(PAUSED_ANSWER);
    const query = new URLSearchParams({ eventTypeId: intro, start: iso("00:00"), end: iso("23:00") });
    expect(await answer(await as("acme", () => apiSlots.GET(request(`/api/v1/slots?${query}`, api))))).toEqual(PAUSED_ANSWER);
    expect(await rows(booking, "acme")).toBe(1);

    // The refusal is not kept for the key: once billing is added, the same request books.
    await open();
    expect((await as("acme", () => apiBookings.POST(request("/api/v1/bookings", api, body, "k1")))).status).toBe(201);
  });

  it("routes nobody on from a form, and stores no answers", async () => {
    await pause();
    const data = new FormData();
    data.set("payload", JSON.stringify({ answers: { company: "Globex" } }));
    expect(await as("acme", () => submitRoutingFormAction(worlds.acme.form, { status: "idle" }, data))).toEqual({ status: "error", message: VISITOR });
    const path = `/forms/${worlds.acme.form}`;
    const res = await as("acme", () => headless.GET(new Request(`https://acme.meetpad.test${path}/route?company=Globex`), { params: Promise.resolve({ id: worlds.acme.form }) } as never));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${path}?company=Globex`);
    expect(await rows(routingFormResponse, "acme")).toBe(0);
  });
});

describe("the public pages", () => {
  const PUBLIC: [string, () => unknown, () => Record<string, string>][] = [
    ["a person's page", () => pages.profile, () => ({ username: "ada" })],
    ["an event's page", () => pages.event, () => ({ username: "ada", slug: "intro" })],
    ["a team's page", () => pages.team, () => ({ team: "sales" })],
    ["a team event's page", () => pages.teamEvent, () => ({ team: "sales", slug: "demo" })],
    ["a routing form", () => pages.form, () => ({ id: worlds.acme.form })],
  ];

  it.each(PUBLIC)("shows one neutral card on %s, kept out of search engines", async (_name, page, params) => {
    const before = await visit("acme", page(), params());
    expect(before.paused).toBe(false);
    expect(before.metadata.robots).toBeUndefined();
    await pause();
    const { paused, html, metadata } = await visit("acme", page(), params());
    expect(paused).toBe(true);
    expect(html).toContain("This page isn&#x27;t taking bookings right now. Please contact the organizer directly.");
    expect(html).not.toMatch(REASONS);
    expect(html).not.toContain("<form");
    expect(metadata.robots).toEqual({ index: false });
  });

  it("reads in the visitor's language, or in the operator's words, never as markup", async () => {
    await pause();
    state.locale = "de";
    const german = (await visit("acme", pages.event, { username: "ada", slug: "intro" })).html;
    expect(german).toContain("Bitte wenden Sie sich direkt");
    expect(german).not.toMatch(REASONS);
    state.env = { ...ENV, selfServe: { ...SELF_SERVE, pausedText: 'Closed <a href="https://x.test">here</a>.' } };
    const own = (await visit("acme", pages.event, { username: "ada", slug: "intro" })).html;
    expect(own).toContain("Closed &lt;a href=");
    expect(own).not.toContain("<a ");
    expect(own).not.toContain("Bitte wenden Sie sich direkt");
  });

  it("shows the same card inside an embed, without the page around it", async () => {
    await pause();
    for (const [page, params] of [[pages.event, { username: "ada", slug: "intro" }], [pages.form, { id: worlds.acme.form }]] as const) {
      const { paused, html } = await visit("acme", page, params, { embed: "1", theme: "dark" });
      expect(paused).toBe(true);
      expect(html).not.toContain("data-public-card");
      expect(html).toMatch(/<main class="[^"]*\bdark\b/);
    }
  });

  it("shows it for a new time, and says nothing more about what isn't there or needs a link", async () => {
    const old = await made("acme");
    await pause();
    expect((await visit("acme", pages.event, { username: "ada", slug: "intro" }, { reschedule: old.uid, token: old.token })).paused).toBe(true);
    await expect(visit("acme", pages.event, { username: "ada", slug: "secret" })).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    await expect(visit("acme", pages.profile, { username: "nobody" })).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
  });
});

describe("what keeps working", () => {
  it("lets a booker see and cancel the booking they have, and offers no new time", async () => {
    const one = await made("acme");
    const two = await made("acme", "10:00");
    const links = async (uid: string, token: string) => {
      const tree = await as("acme", () => pages.booking.default({ params: Promise.resolve({ uid }), searchParams: Promise.resolve({ token }) } as never));
      return linksIn(tree);
    };
    expect(await links(one.uid, one.token)).toContain("?reschedule=");
    await pause();
    const page = await links(one.uid, one.token);
    expect(page).not.toContain("?reschedule=");
    expect(page).toContain(`cancel:${one.uid}`);
    expect((await as("acme", () => findBookingForManage(app.db, one.uid, one.token)))?.canManage).toBe(true);
    expect(await as("acme", () => actions.cancelBookingAction({ uid: one.uid, token: one.token }))).toEqual({ ok: true });
    // Cancelled: the way to book again is gone too, until booking opens.
    expect(await links(one.uid, one.token)).not.toContain("/ada/intro");
    const uid = { params: Promise.resolve({ uid: two.uid }) } as never;
    expect((await as("acme", () => apiCancel.POST(request(`/api/v1/bookings/${two.uid}/cancel`, worlds.acme.api, {}), uid))).status).toBe(200);
    expect(await owner.db.$count(booking, sql`${booking.organizationId} = 'acme' AND ${booking.status} = 'cancelled'`)).toBe(2);
    await open();
    expect(await links(one.uid, one.token)).toContain("/ada/intro");
  });

  it("books as ever in an organization that did not sign itself up", async () => {
    await pause();
    const { api, intro, ada } = worlds.beta;
    await made("beta");
    expect((await as("beta", () => apiBookings.POST(request("/api/v1/bookings", api, { eventTypeId: intro, start: iso("10:00"), attendee: guest }, "k1")))).status).toBe(201);
    expect((await visit("beta", pages.event, { username: "ada", slug: "intro" })).paused).toBe(false);
    expect(await rows(booking, "beta")).toBe(2);
    expect(await owner.db.$count(user, eq(user.id, ada))).toBe(1);
  });

  it("asks nothing of the database where nobody signs up", async () => {
    await pause();
    state.env = { ...ENV, selfServe: null };
    await made("acme");
    expect(await rows(booking, "acme")).toBe(1);
  });
});
