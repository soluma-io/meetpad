import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ShellProvider } from "@/components/shell/shell-provider";
import { MESSAGES } from "@/lib/i18n/messages";
import type { PaymentSettingsView } from "../server/config";
import type { PaymentToReview } from "../server/review";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => {}, refresh: () => {} }), usePathname: () => "/settings/payments" }));
vi.mock("../server/actions", () => ({
  savePaymentKeysAction: async () => ({ status: "idle" }),
  disconnectPaymentsAction: async () => ({ status: "idle" }),
  markPaymentReviewedAction: async () => ({ status: "idle" }),
}));

const { PaymentKeysSheet, PaymentsPage } = await import("./payments-page");

const URL = "https://cal.test/api/payments/stripe/webhook/default";
const none: PaymentSettingsView = { source: null, mode: null, secretKeyHint: null, webhookSecretHint: null };
const prefs = { locale: "en", timeZone: "UTC", hour12: false };
const html = (view: PaymentSettingsView, locale: "en" | "de" = "en", review: PaymentToReview[] = [], formerEndpoint = false) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} timeZone="UTC" messages={MESSAGES[locale]}>
      <ShellProvider>
        <PaymentsPage view={view} webhookUrl={URL} formerEndpoint={formerEndpoint} review={review} prefs={{ ...prefs, locale }} />
      </ShellProvider>
    </NextIntlClientProvider>,
  );

describe("Settings > Payments (PAY-001)", () => {
  it("shows a fresh instance as not connected, with Connect Stripe, the endpoint and its five events", () => {
    const out = html(none);
    expect(out).toContain(">Payments</h1>");
    expect(out).toContain(">Not connected<");
    expect(out).not.toContain("Test mode");
    expect(out).toContain(">Connect Stripe</a>");
    expect(out).not.toContain("Disconnect");
    // Read-only values are shown whole, wrapping: a read-only textarea, its value its content.
    expect(out).toContain(`>${URL}</textarea>`);
    expect(out).toContain("checkout.session.async_payment_failed");
    expect(out).toContain("Use test keys (sk_test_…) to try it");
  });

  it("says the former endpoint still works, only for the organization that had one", () => {
    expect(html(none)).not.toContain("Changed in MeetPad 0.30");
    expect(html(none, "en", [], true)).toContain("keeps working for now");
    expect(html(none, "de", [], true)).toContain("funktioniert vorerst weiter");
  });

  it("shows saved test keys by their ends only, with Change keys and Disconnect", () => {
    const out = html({ source: "settings", mode: "test", secretKeyHint: "…1234", webhookSecretHint: "…5678" });
    expect(out).toContain(">Connected<");
    expect(out).toContain(">Test mode<");
    expect(out).toContain(">…1234</textarea>");
    expect(out).toContain(">…5678</textarea>");
    expect(out).toContain(">Change keys</a>");
    expect(out).toContain("Disconnect");
  });

  it("shows keys from the environment read-only: Live, where they come from, nothing to change", () => {
    const out = html({ source: "env", mode: "live", secretKeyHint: "…abcd", webhookSecretHint: "…efgh" });
    expect(out).toContain(">Live<");
    expect(out).toContain(">Set in the server environment (STRIPE_SECRET_KEY)</textarea>");
    expect(out).not.toContain("…abcd");
    expect(out).not.toContain("Change keys");
    expect(out).not.toContain("Disconnect");
    expect(html({ source: "env", mode: "live", secretKeyHint: null, webhookSecretHint: null }, "de")).toContain(">Zahlungen</h1>");
  });

  it("asks for both secrets as hidden fields, with Save in the sheet's footer", () => {
    const out = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={MESSAGES.en}>
        <PaymentKeysSheet connected={false} />
      </NextIntlClientProvider>,
    );
    expect(out).toMatch(/<label for="stripe-secret-key"[^>]*>Secret key<\/label><input[^>]*type="password"/);
    expect(out).toMatch(/<label for="stripe-webhook-secret"[^>]*>Webhook signing secret<\/label><input[^>]*type="password"/);
    expect(out).toMatch(/data-shell="sheet-foot".*>Save<kbd/);
  });

  describe("To review", () => {
    const item = (patch: Partial<PaymentToReview> = {}): PaymentToReview => ({
      id: "pay1",
      amount: 4500,
      currency: "EUR",
      expectedAmount: 5000,
      expectedCurrency: "EUR",
      stripeId: "pi_123",
      paidAt: new Date("2026-10-01T08:00:00Z"),
      booking: { uid: "u1", title: "Consultation between Ada and Grace", startAt: new Date("2026-10-05T10:00:00Z"), hostName: "Ada", wording: null },
      ...patch,
    });

    it("isn't there while nothing needs a check", () => {
      expect(html(none)).not.toContain("To review");
    });

    it("lists each payment first: its booking, what was charged and the price, the Stripe id, a link and Mark as checked", () => {
      const out = html(none, "en", [item(), item({ id: "pay2", booking: null, amount: 5000, currency: "USD", stripeId: "pi_456" })]);
      expect(out.indexOf(">To review</h2>")).toBeGreaterThan(-1);
      expect(out.indexOf(">To review</h2>")).toBeLessThan(out.indexOf(">Stripe</h2>"));
      expect(out).toContain("Consultation between Ada and Grace, hosted by Ada, Monday, October 5, 2026, 10:00");
      expect(out).toContain("Charged €45.00, the price was €50.00.");
      expect(out).toContain(">pi_123<");
      expect(out).toContain('href="/bookings?booking=u1"');
      expect(out).toContain(">Booking deleted<");
      expect(out).toContain("Charged $50.00, the price was €50.00.");
      expect(out.match(/Mark as checked/g)).toHaveLength(2);
      expect(out.match(/Open booking/g)).toHaveLength(1);
    });

    it("speaks German", () => {
      const out = html(none, "de", [item()]);
      expect(out).toContain(">Zu prüfen</h2>");
      expect(out).toContain("Belastet: 45,00\u00a0€, der Preis war 50,00\u00a0€.");
      expect(out).toContain("Als geprüft markieren");
    });

    it("words a booking's default title in the reader's language, an owner's own title as stored", () => {
      const made = item({ booking: { uid: "u1", title: "Consultation between Ada and Grace", startAt: new Date("2026-10-05T10:00:00Z"), hostName: "Ada", wording: { title: { kind: "between", event: "Consultation", host: "Ada", attendee: "Grace" } } } });
      expect(html(none, "en", [made])).toContain("Consultation between Ada and Grace, hosted by Ada,");
      expect(html(none, "de", [made])).toContain("Consultation zwischen Ada und Grace, Gastgeber: Ada,");
      const owned = item({ booking: { uid: "u1", title: "Consultation · Grace", startAt: new Date("2026-10-05T10:00:00Z"), hostName: "Ada", wording: null } });
      expect(html(none, "de", [owned])).toContain("Consultation · Grace, Gastgeber: Ada,");
    });
  });
});
