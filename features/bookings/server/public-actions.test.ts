import { beforeEach, describe, expect, it, vi } from "vitest";

const { state, queued } = vi.hoisted(() => ({ state: { locale: "en", path: "/ada/intro" as string | null }, queued: [] as { queue: string; payload: { sealed: string } }[] }));

vi.mock("next-intl/server", () => ({ getLocale: async () => state.locale }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/lib/security/public-limits", () => ({ clientIp: () => "203.0.113.7", overLimit: async () => false, overAddressLimit: async () => false }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ APP_URL: "https://cal.test" }) }));
vi.mock("@/lib/crypto/encryption", () => ({ cipherFromEnv: () => ({ encrypt: (s: string) => s, decrypt: (s: string) => s }) }));
vi.mock("@/lib/jobs/enqueue", () => ({
  enqueue: async (queue: string, payload: { sealed: string }) => {
    queued.push({ queue, payload });
    return "job";
  },
}));
vi.mock("./targets", () => ({
  resolveBookingTarget: async () => ({ host: { id: "h1" }, eventType: { id: "e1", requiresBookerEmailVerification: true, emailDomainRule: null } }),
}));
vi.mock("./verify-email", () => ({ sendBookerCode: async () => ({ code: "123456" }), checkBookerCode: async () => true }));
vi.mock("./booking-path", () => ({ bookingPagePath: async () => state.path }));
// No database here: nobody is on the blocklist (its own suites cover it).
vi.mock("@/features/blocklist/server/check", () => ({ findBlockedEmail: async () => null, recordBlocked: async () => {} }));

const { sendBookerCodeAction } = await import("./public-actions");

async function sentProps() {
  const res = await sendBookerCodeAction({ username: "ada", slug: "intro", email: "grace@example.com" });
  expect(res).toEqual({ ok: true });
  return JSON.parse(queued.at(-1)!.payload.sealed) as { subject: string; body: string; bookingUrl?: string };
}

describe("sendBookerCodeAction", () => {
  beforeEach(() => {
    queued.length = 0;
    state.path = "/ada/intro";
  });

  it("the button opens the booking page the code is for", async () => {
    expect((await sentProps()).bookingUrl).toBe("https://cal.test/ada/intro");
  });

  it("a booking page that is gone by the time the code is sent gives no button, not one to the app's home", async () => {
    state.path = null;
    const props = await sentProps();
    expect(props).not.toHaveProperty("bookingUrl");
    expect(props.body).toContain("123456");
  });

  it("writes the code email in German for a German request", async () => {
    state.locale = "de";
    const props = await sentProps();
    expect(props.subject).toBe("Ihr Buchungscode: 123456");
    expect(props.body).toContain("10 Minuten");
  });

  it("keeps the English wording byte for byte", async () => {
    state.locale = "en";
    const props = await sentProps();
    expect(props.subject).toBe("Your booking code: 123456");
    expect(props.body).toBe("Your booking code is 123456. It is valid for 10 minutes. If you didn't ask for it, you can ignore this email.");
  });
});
