import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ShellProvider } from "@/components/shell/shell-provider";
import { MESSAGES } from "@/lib/i18n/messages";
import { expectNamespaceComplete, expectServerTextCataloged } from "@/lib/i18n/testing";
import { type BillingView, quote } from "../plan";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => {}, refresh: () => {} }), usePathname: () => "/settings/billing" }));
vi.mock("../server/actions", () => ({ addBillingAction: async () => ({ status: "idle" }), manageBillingAction: async () => ({ status: "idle" }) }));

const { BillingPage } = await import("./billing-page");

const AT = Date.UTC(2030, 2, 17, 12);
const TRIAL: BillingView = { state: { kind: "trial", endsAt: AT, daysLeft: 5 }, used: 2, billed: 3, canAdd: true, canManage: false };
const PAID: BillingView = { state: { kind: "active", nextAt: AT }, used: 4, billed: 4, canAdd: false, canManage: true };
type Props = Parameters<typeof BillingPage>[0];

const html = (view: BillingView, over: Partial<Props> = {}, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} timeZone="UTC" messages={MESSAGES[locale]}>
      <ShellProvider>
        <BillingPage
          view={view}
          prices={quote({ monthlyPrice: 1000, yearlyPrice: 800 }, view.billed)}
          currency="USD"
          minSeats={3}
          interval="monthly"
          chargedOn={AT}
          enabled
          testMode={false}
          notice={null}
          prefs={{ locale, timeZone: "UTC", hour12: false }}
          {...over}
        />
      </ShellProvider>
    </NextIntlClientProvider>,
  );
const buttons = (out: string) => [...out.matchAll(/<button[^>]*type="submit"[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);

describe("Settings > Billing (ADR-0024)", () => {
  it("shows the trial's days left, the seats, both prices with the saving, and one button", () => {
    const out = html(TRIAL);
    expect(out).toContain(">Billing</h1>");
    expect(out).toContain("5 days left. Your trial ends on Sunday, March 17, 2030.");
    expect(out).toMatch(/Seats in use<\/dt><dd[^>]*>2</);
    expect(out).toMatch(/Seats billed<\/dt><dd[^>]*>3</);
    for (const text of ["$10.00 per seat a month", "$30.00 a month for 3 seats", "$8.00 per seat a month", "$288.00 a year for 3 seats", "Saves $72.00 a year"]) expect(out).toContain(text);
    expect(out).toContain("The first payment is due when your trial ends, on Sunday, March 17, 2030.");
    expect(buttons(out)).toEqual(["Add billing"]);
    expect(out).not.toContain("Test mode");
  });

  it("chooses with plain form fields, which work before JavaScript loads", () => {
    const radios = [...html(TRIAL, { interval: "yearly" }).matchAll(/<input[^>]*type="radio"[^>]*>/g)].map((m) => m[0]);
    expect(radios).toHaveLength(2);
    expect(radios.map((r) => /name="interval"/.test(r))).toEqual([true, true]);
    expect(radios.find((r) => /value="yearly"/.test(r))).toContain("checked");
    expect(radios.find((r) => /value="monthly"/.test(r))).not.toContain("checked");
  });

  it("says when the first payment is due today, and names no saving there isn't", () => {
    const out = html(TRIAL, { chargedOn: null, prices: quote({ monthlyPrice: 800, yearlyPrice: 800 }, 3) });
    expect(out).toContain("The first payment is due today.");
    expect(out).not.toContain("Saves");
  });

  it("shows an active plan with its next date, and only Manage billing", () => {
    const out = html(PAID);
    expect(out).toContain("The next payment is due on Sunday, March 17, 2030.");
    expect(buttons(out)).toEqual(["Manage billing"]);
    expect(out).not.toContain('type="radio"');
  });

  it.each([
    [{ kind: "starts", at: AT }, "The first payment is due on Sunday, March 17, 2030."],
    [{ kind: "starts", at: null }, "when your trial ends"],
    [{ kind: "payment_failed" }, "Your last payment failed."],
    [{ kind: "ending", at: AT }, "Your plan ends on Sunday, March 17, 2030."],
    [{ kind: "ending", at: null }, "ends soon"],
    [{ kind: "active", nextAt: null }, "Your plan is paid."],
  ] as [BillingView["state"], string][])("says where a paying plan stands: %o", (state, text) => {
    expect(html({ ...PAID, state })).toContain(text);
  });

  it("shows a pause with the date of the deletion, or that data is kept", () => {
    const paused = { ...PAID, canAdd: true, state: { kind: "paused", deleteAt: AT } } as BillingView;
    const out = html(paused, { chargedOn: null });
    expect(out).toContain("Add billing to open them again. Your data will be deleted on Sunday, March 17, 2030.");
    expect(buttons(out)).toEqual(["Add billing", "Manage billing"]);
    expect(html({ ...paused, state: { kind: "paused", deleteAt: null } })).toContain("Your data is kept.");
    // Stripe gave up collecting: paying it is done in the portal.
    const unpaid = html({ ...paused, canAdd: false });
    expect(unpaid).toContain("Stripe could not collect your last payment");
    expect(buttons(unpaid)).toEqual(["Manage billing"]);
  });

  it("says plainly that billing isn't set up, without a button or a price", () => {
    const out = html({ ...TRIAL, canAdd: false }, { enabled: false });
    expect(out).toContain("Billing isn&#x27;t set up on this server yet");
    expect(out).toContain("Nothing is charged.");
    expect(buttons(out)).toEqual([]);
    expect(out).not.toContain("$");
    expect(out).not.toContain("Seats billed");
    expect(html({ ...TRIAL, canAdd: false, state: { kind: "free" } }, { enabled: false })).toContain("You can go on using MeetPad.");
  });

  it("shows Stripe's test mode, and why the page may be behind", () => {
    expect(html(TRIAL, { testMode: true })).toContain(">Test mode<");
    expect(html(TRIAL, { notice: "unconfirmed" })).toContain("has not confirmed your payment yet");
    expect(html(TRIAL, { notice: "outOfDate" })).toContain("may be out of date");
  });

  it("speaks German", () => {
    const out = html(TRIAL, {}, "de");
    expect(out).toContain(">Abrechnung</h1>");
    expect(out).toContain("Noch 5 Tage. Ihre Testphase endet am Sonntag, 17. März 2030.");
    expect(buttons(out)).toEqual(["Zahlung hinterlegen"]);
  });

  it("has every message in both languages, the actions' answers too", () => {
    expectNamespaceComplete("billing");
    expectServerTextCataloged(["features/billing/server/actions.ts"], "billing");
  });
});
