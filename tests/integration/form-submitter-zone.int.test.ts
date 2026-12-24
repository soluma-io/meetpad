import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routingFormResponse } from "@/db/schema";
import { routingFormSchema } from "@/features/routing-forms/schemas";
import { createForm, submitResponse } from "@/features/routing-forms/server/service";
import type { TeamActor } from "@/features/teams/server/access";
import { resetApiRates } from "@/lib/api/auth";
import { testDatabase } from "./helpers";
import { apiAuth, NOW, world } from "./team-fixtures";

/**
 * A routing form submission keeps the submitter's time zone and language, as a booking keeps an
 * attendee's: from the public page and its embed (the submit action), from the headless URL and in
 * the API's response list. The server checks both; a missing or invalid one is stored as null, so
 * texts to the submitter fall back to the form owner's, as before.
 */

const { db, close } = testDatabase();
afterAll(close);

vi.mock("@/db/client", async (orig) => ({ ...(await orig<typeof import("@/db/client")>()), getDb: () => db }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "203.0.113.9" }) }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("@/lib/env", () => ({
  getEnv: () => ({ APP_URL: "https://cal.test", AUTH_SECRET: "test-secret-test-secret-test-secret-00", WEBHOOK_ALLOW_PRIVATE: true, meetingServer: null }),
}));
vi.mock("@/lib/security/public-limits", async (orig) => ({ ...(await orig<typeof import("@/lib/security/public-limits")>()), clientIp: () => "203.0.113.9" }));
vi.mock("@/lib/jobs/enqueue", () => ({ enqueue: async () => "job" }));

const { submitRoutingFormAction } = await import("@/features/routing-forms/server/actions");
const headless = await import("@/app/(site)/forms/[id]/route/route");
const responsesRoute = await import("@/app/api/v1/routing-forms/[id]/responses/route");

const who = (id: string): TeamActor => ({ id, role: "user" });
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) }) as never;
const deps = { enqueueWorkflow: (async () => {}) as never, enqueueJob: (async () => {}) as never, enqueueDelivery: async () => {}, now: () => NOW };

let formId: string;

const intake = (extra: { key: string; label: string; type: "text" }[] = []) =>
  routingFormSchema.parse({
    name: "Intake",
    fields: [{ key: "email", label: "Email", type: "email", required: true }, ...extra],
    rules: [],
    fallback: { kind: "message", message: "Thanks" },
  });

const stored = async () =>
  db.select({ answers: routingFormResponse.answers, timeZone: routingFormResponse.timeZone, locale: routingFormResponse.locale }).from(routingFormResponse).where(eq(routingFormResponse.formId, formId));

const post = (payload: unknown) => {
  const data = new FormData();
  data.set("payload", JSON.stringify(payload));
  return submitRoutingFormAction(formId, { status: "idle" } as never, data);
};

beforeEach(async () => {
  await world(db);
  resetApiRates();
  formId = await createForm(db, who("ada"), null, intake());
});
afterEach(() => vi.useRealTimers());

describe("the public form and its embed (submit action)", () => {
  it("stores the zone and the language the page sent", async () => {
    expect((await post({ answers: { email: "lead@example.com" }, timeZone: "America/New_York", locale: "de-DE" })).status).toBe("success");
    expect(await stored()).toEqual([{ answers: { email: "lead@example.com" }, timeZone: "America/New_York", locale: "de-DE" }]);
  });

  it("writes the language tag the canonical way", async () => {
    await post({ answers: { email: "lead@example.com" }, timeZone: "Europe/Berlin", locale: "en-gb" });
    expect(await stored()).toMatchObject([{ timeZone: "Europe/Berlin", locale: "en-GB" }]);
  });

  it("writes the zone the way Intl names it, whatever its case", async () => {
    await post({ answers: { email: "lead@example.com" }, timeZone: "america/new_york", locale: "en" });
    expect(await stored()).toMatchObject([{ timeZone: "America/New_York" }]);
  });

  it.each([
    ["missing", {}],
    ["empty", { timeZone: "", locale: "" }],
    ["unknown or malformed", { timeZone: "Mars/Olympus", locale: "not a tag!" }],
    ["too long", { timeZone: `America/${"x".repeat(80)}`, locale: `de-${"x".repeat(40)}` }],
    ["not text", { timeZone: 5, locale: ["de"] }],
  ])("stores no zone or language when they are %s, and the submission still goes through", async (_, visitor) => {
    expect((await post({ answers: { email: "lead@example.com" }, ...visitor })).status).toBe("success");
    expect(await stored()).toEqual([{ answers: { email: "lead@example.com" }, timeZone: null, locale: null }]);
  });

  it("keeps a valid zone when only the language is bad, and the other way round", async () => {
    await post({ answers: { email: "a@example.com" }, timeZone: "Asia/Tokyo", locale: "!!" });
    await post({ answers: { email: "b@example.com" }, timeZone: "Nowhere/Land", locale: "fr" });
    const rows = await stored();
    expect(rows.find((r) => r.answers.email === "a@example.com")).toMatchObject({ timeZone: "Asia/Tokyo", locale: null });
    expect(rows.find((r) => r.answers.email === "b@example.com")).toMatchObject({ timeZone: null, locale: "fr" });
  });
});

describe("the headless URL", () => {
  const route = (query: string) => headless.GET(new Request(`https://cal.test/forms/${formId}/route?${query}`), ctx({ id: formId }));

  it("takes the zone and the language as optional parameters", async () => {
    expect((await route("email=lead%40example.com&timeZone=America%2FNew_York&locale=de")).status).toBe(303);
    expect(await stored()).toEqual([{ answers: { email: "lead@example.com" }, timeZone: "America/New_York", locale: "de" }]);
  });

  it("stores neither when they are left out or invalid", async () => {
    await route("email=a%40example.com");
    await route("email=b%40example.com&timeZone=Mars%2FOlympus&locale=%21%21");
    expect((await stored()).map((r) => [r.timeZone, r.locale])).toEqual([
      [null, null],
      [null, null],
    ]);
  });

  it("reads a question named `locale` as the answer, not as the submitter's language", async () => {
    formId = await createForm(db, who("ada"), null, intake([{ key: "locale", label: "Office", type: "text" }]));
    await route("email=lead%40example.com&locale=de");
    expect(await stored()).toEqual([{ answers: { email: "lead@example.com", locale: "de" }, timeZone: null, locale: null }]);
  });
});

describe("the API's response list", () => {
  it("shows each response's zone and language, null when none was stored", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    const ada = await apiAuth(db, "ada", ["routing_forms:read"]);
    const kept = (await submitResponse(db, formId, { email: "a@example.com" }, deps, { timeZone: "Australia/Sydney", locale: "en-AU" })).responseId;
    const none = (await submitResponse(db, formId, { email: "b@example.com" }, deps)).responseId;
    const res = await responsesRoute.GET(new Request(`https://cal.test/api/v1/routing-forms/${formId}/responses`, { headers: ada }), ctx({ id: formId }));
    const rows = ((await res.json()) as { data: { id: string; timeZone: string | null; locale: string | null }[] }).data;
    expect(rows.find((r) => r.id === kept)).toMatchObject({ timeZone: "Australia/Sydney", locale: "en-AU" });
    expect(rows.find((r) => r.id === none)).toMatchObject({ timeZone: null, locale: null });
  });
});
