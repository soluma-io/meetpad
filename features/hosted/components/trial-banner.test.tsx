import { NextIntlClientProvider } from "next-intl";
import { createFormatter, createTranslator } from "use-intl/core";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGES } from "@/lib/i18n/messages";
import { DAY_MS } from "../state";
import { openOrganizationSteps, OrganizationSteps } from "./organization-steps";

/** What an administrator and a member read at the top of the app, and an administrator's setup rows. */

const NOW = Date.parse("2026-12-16T12:00:00Z");
const setup = vi.hoisted(() => ({ stripe: true, path: "/home", account: null as object | null }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ selfServe: { retentionDays: 30 }, billing: { stripe: setup.stripe ? {} : null } }) }));
vi.mock("@/db/client", () => ({ getDb: () => ({ select: () => ({ from: () => ({ where: async () => (setup.account ? [setup.account] : []) }) }) }) }));
vi.mock("@/db/tenant", async (orig) => ({ ...(await orig<typeof import("@/db/tenant")>()), isMultiTenant: () => true, currentOrganization: async () => "acme" }));
vi.mock("@/lib/clock", () => ({ requestTime: () => NOW }));
vi.mock("../server/onboarding-actions", () => ({ markSetupDoneAction: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => setup.path }));
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: "shell.trial") => createTranslator({ locale: "en", messages: MESSAGES.en, namespace }),
  getFormatter: async () => createFormatter({ locale: "en" }),
}));
const { TrialBannerSlot } = await import("./trial-banner-slot");

const account = (trialEndsInDays: number, extra: object = {}) => ({ trialEndsAt: new Date(NOW + trialEndsInDays * DAY_MS), subscriptionStatus: null, endedAt: null, pausedNoticeAt: trialEndsInDays > 0 ? null : new Date(NOW + trialEndsInDays * DAY_MS), ...extra });
async function banner(role: "admin" | "user") {
  const node = await TrialBannerSlot({ user: { role, timeZone: "Europe/Berlin" } as never });
  return node && renderToStaticMarkup(node);
}
const words = (out: string | null) => out?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() ?? null;

beforeEach(() => {
  setup.stripe = true;
  setup.path = "/home";
  setup.account = account(5);
});

describe("the trial banner", () => {
  it("tells administrators the days left and where to add billing", async () => {
    const out = await banner("admin");
    expect(words(out)).toBe("5 days left in your trial It ends on December 21, 2026. Add billing to keep your booking pages open after that. Add billing");
    expect(out).toContain('href="/settings/billing"');
    setup.account = account(0.2);
    expect(words(await banner("admin"))).toContain("1 day left");
    expect(await banner("user")).toBeNull();
  });

  it("tells everyone when booking pages are paused, and administrators when the data goes", async () => {
    setup.account = account(-1);
    expect(words(await banner("admin"))).toContain("On January 14, 2027 your organization's data will be deleted.".replace("'", "&#x27;"));
    const member = await banner("user");
    expect(words(member)).toContain("Ask an administrator");
    expect(member).not.toContain("/settings/billing");
  });

  it("has no link to Billing on the Billing page itself", async () => {
    setup.path = "/settings/billing";
    const out = await banner("admin");
    expect(words(out)).toContain("5 days left in your trial");
    expect(out).not.toContain("href=");
  });

  it("says nothing while a subscription pays, without a trial, or where nothing can be bought", async () => {
    setup.account = account(-1, { subscriptionStatus: "active" });
    expect(await banner("admin")).toBeNull();
    setup.account = null;
    expect(await banner("admin")).toBeNull();
    setup.account = account(5);
    setup.stripe = false;
    expect(await banner("admin")).toBeNull();
  });
});

describe("the organization's setup rows", () => {
  it("lists what is open, each with its way there and a way to say it is done", () => {
    const open = openOrganizationSteps({ hours: true, share: false, invite: false, sso: true, domain: false });
    expect(open).toEqual(["share", "invite", "domain"]);
    const out = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={MESSAGES.en} timeZone="UTC">
        <OrganizationSteps steps={open} bookingPage="https://acme.meetpad.test/maya" />
      </NextIntlClientProvider>,
    );
    expect([...out.matchAll(/data-needs="([^"]+)"/g)].map((m) => m[1])).toEqual(["setup-share", "setup-invite", "setup-domain"]);
    expect(out).toContain('href="/settings/users?sheet=invite"');
    expect(out).toContain('href="/settings/general?domains=add"');
    expect(out).toContain('aria-label="Mark as done: Share your booking link"');
  });
});
