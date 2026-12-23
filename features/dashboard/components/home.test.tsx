import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MESSAGES } from "@/lib/i18n/messages";
import type { OverviewBooking } from "../overview";
import { BookingPageLine } from "./booking-page-line";
import { ComingUp } from "./coming-up";
import { NeedsRow } from "./needs-row";
import { NeedsYou } from "./needs-you";
import { PaymentsToCheck, paymentRowCount } from "./payments-to-check";
import { openSteps, SetupSteps, type SetupStep } from "./setup-steps";

vi.mock("@/features/teams/server/actions", () => ({ respondToInvitationAction: vi.fn() }));
vi.mock("@/features/settings/server/actions", () => ({ setTimeZoneAction: vi.fn() }));

const html = (node: ReactNode, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );
const text = (out: string) => out.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const TZ = "Europe/Istanbul";
const NOW = Date.parse("2026-09-29T10:00:00Z"); // Tuesday, 13:00 in Istanbul
const prefs = { locale: "en", timeZone: TZ, hour12: false };
let n = 0;
function booking(start: string, minutes: number, extra: Partial<OverviewBooking> = {}): OverviewBooking {
  const startAt = Date.parse(start);
  n += 1;
  return {
    id: `b${n}`,
    uid: `uid${n}`,
    status: "accepted",
    startAt,
    endAt: startAt + minutes * 60_000,
    eventTitle: "Intro call",
    teamName: null,
    attendeeName: "Bob Booker",
    locationKind: null,
    locationValue: null,
    ...extra,
  };
}

describe("ComingUp", () => {
  it("groups the week by day, Today and Tomorrow by name, later days by weekday and date", () => {
    const out = html(
      <ComingUp
        prefs={prefs}
        now={NOW}
        bookings={[
          booking("2026-09-29T09:45:00Z", 30),
          booking("2026-09-29T12:00:00Z", 30, { status: "pending", attendeeName: null }),
          booking("2026-09-30T07:00:00Z", 30),
          booking("2026-10-03T07:00:00Z", 60, { teamName: "Sales" }),
        ]}
      />,
    );
    const words = text(out);
    expect(words).toContain("Coming up");
    expect(words.indexOf("Today")).toBeLessThan(words.indexOf("Tomorrow"));
    expect(words.indexOf("Tomorrow")).toBeLessThan(words.indexOf("Saturday, October 3"));
    // time · title · invitee, the one in progress marked Now, the pending one Unconfirmed.
    expect(words).toMatch(/12:45 Intro call · Bob Booker Now/);
    expect(words).toMatch(/15:00 Intro call Unconfirmed/);
    expect(out).toContain('href="/bookings?booking=uid1"');
    expect(out).toContain('href="/bookings"');
    expect(words).toContain("Sales");
    // A long title or name wraps on a phone: it is never cut.
    expect(out).not.toMatch(/class="[^"]*truncate[^"]*"><span class="font-medium">/);
  });

  it("marks a booking that still awaits payment", () => {
    const words = text(html(<ComingUp prefs={prefs} now={NOW} bookings={[booking("2026-09-30T07:00:00Z", 30, { status: "awaiting_payment" })]} />));
    expect(words).toMatch(/10:00 Intro call · Bob Booker Awaiting payment/);
    expect(text(html(<ComingUp prefs={{ ...prefs, locale: "de" }} now={NOW} bookings={[booking("2026-09-30T07:00:00Z", 30, { status: "awaiting_payment" })]} />, "de"))).toContain("Zahlung ausstehend");
  });

  it("shows the empty state when nothing is booked in the next seven days", () => {
    const out = html(<ComingUp prefs={prefs} now={NOW} bookings={[]} />);
    expect(out).toContain("data-empty-state");
    expect(text(out)).toContain("Nothing in the next 7 days");
  });

  it("speaks German", () => {
    const out = html(<ComingUp prefs={{ ...prefs, locale: "de" }} now={NOW} bookings={[booking("2026-09-30T07:00:00Z", 30)]} />, "de");
    expect(text(out)).toContain("Demnächst");
    expect(text(out)).toContain("Morgen");
  });
});

describe("NeedsYou", () => {
  it("says one quiet line when nothing needs the person", () => {
    const out = html(<NeedsYou rows={null} count={0} invitations={[]} />);
    expect(text(out)).toContain("Nothing needs you right now.");
    expect(out).not.toContain("<ul");
  });

  it("lists the page's rows, then a row per invitation with Decline and Accept", () => {
    const out = html(
      <NeedsYou
        rows={<NeedsRow id="requests" title="2 booking requests to confirm" />}
        count={1}
        invitations={[{ id: "i1", teamName: "Sales", inviterName: "Ada", until: "Oct 9, 2026" }]}
      />,
    );
    const words = text(out);
    expect(words.indexOf("2 booking requests to confirm")).toBeLessThan(words.indexOf("Join Sales"));
    expect(words).toContain("Invited by Ada · open until Oct 9, 2026");
    expect(out).toContain('aria-label="Accept the invitation to Sales"');
    expect(out).toContain('aria-label="Decline the invitation to Sales"');
    expect(words).not.toContain("Nothing needs you");
  });

  it("only counts invitations to an unverified address", () => {
    const words = text(html(<NeedsYou rows={null} count={0} invitations={[]} unverified={2} />));
    expect(words).toContain("2 team invitations are waiting for your email address.");
  });
});

describe("PaymentsToCheck", () => {
  const item = (id: string, extra = {}) => ({ id, amount: 4500, currency: "EUR", expectedAmount: 5000, expectedCurrency: "EUR", bookingUid: `uid-${id}`, bookerName: "Bob Booker", ...extra });
  const rows = (mine: { items: ReturnType<typeof item>[]; total: number }, others: number) => paymentRowCount(mine, others);
  const list = (mine: { items: ReturnType<typeof item>[]; total: number }, others = 0, locale: "en" | "de" = "en") =>
    html(
      <ul>
        <PaymentsToCheck mine={mine} others={others} />
      </ul>,
      locale,
    );

  it("draws no row when there is nothing to check", () => {
    expect(list({ items: [], total: 0 })).not.toContain("<li");
    expect(rows({ items: [], total: 0 }, 0)).toBe(0);
  });

  it("gives a host one row per payment: the booker, the amounts, and the way to the booking", () => {
    const mine = { items: [item("p1")], total: 1 };
    const out = list(mine);
    expect(out.match(/<li/g)).toHaveLength(1);
    expect(rows(mine, 0)).toBe(1);
    expect(text(out)).toContain("Check the payment from Bob Booker");
    expect(text(out)).toContain("Charged €45.00, the price was €50.00.");
    expect(out).toContain('href="/bookings?booking=uid-p1"');
    expect(out).toContain('aria-label="Open booking with Bob Booker"');
    const de = text(list(mine, 0, "de"));
    expect(de).toContain("Zahlung von Bob Booker prüfen");
    expect(de).toContain("Belastet: 45,00 €, der Preis war 50,00 €.");
  });

  it("names the price only when the charge reported could not be recorded, and nobody when the booker is gone", () => {
    const words = text(list({ items: [item("p1", { amount: 5000, bookerName: null })], total: 1 }));
    expect(words).toContain("Check a payment");
    expect(words).toContain("doesn’t match the price of €50.00");
  });

  it("ends a longer list with how many more there are, leading to Bookings", () => {
    const mine = { items: ["p1", "p2", "p3", "p4", "p5"].map((id) => item(id)), total: 7 };
    const out = list(mine);
    expect(out.match(/<li/g)).toHaveLength(6);
    expect(rows(mine, 0)).toBe(6);
    expect(text(out)).toContain("and 2 more payments to check");
    expect(out).toContain('href="/bookings"');
    expect(text(list({ ...mine, total: 6 }, 0, "de"))).toContain("und 1 weitere Zahlung zu prüfen");
  });

  it("gives an administrator one row for everyone else's, leading to Settings > Payments", () => {
    const out = list({ items: [], total: 0 }, 3);
    expect(out.match(/<li/g)).toHaveLength(1);
    expect(rows({ items: [], total: 0 }, 3)).toBe(1);
    expect(text(out)).toContain("3 payments to check");
    expect(out).toContain('href="/settings/payments"');
    expect(text(list({ items: [], total: 0 }, 1, "de"))).toContain("1 Zahlung zu prüfen");
    expect(rows({ items: [item("p1")], total: 1 }, 3)).toBe(2);
  });
});

describe("SetupSteps", () => {
  const steps: SetupStep[] = [
    { id: "email", done: true },
    { id: "username", done: false, description: "Your booking page lives at example.com/your-name." },
    { id: "timeZone", done: true },
    { id: "eventType", done: false },
    { id: "calendar", done: true },
  ];

  it("leaves out the steps already done", () => {
    expect(openSteps(steps).map((s) => s.id)).toEqual(["username", "eventType"]);
    const out = html(
      <ul>
        <SetupSteps steps={steps} />
      </ul>,
    );
    const words = text(out);
    expect(words).not.toContain("Verify your email address");
    expect(words).not.toContain("Connect a calendar");
    expect(words).toContain("Choose a username for your booking page");
    expect(out).toContain('href="/settings"');
    expect(out).toContain('href="/event-types/new"');
  });

  it("offers the time zone while it is UTC", () => {
    const out = html(
      <ul>
        <SetupSteps steps={[{ id: "timeZone", done: false }]} />
      </ul>,
    );
    expect(text(out)).toContain("Set your time zone");
    expect(out).toContain('href="/settings/preferences"');
  });
});

describe("BookingPageLine", () => {
  it("shows the public link without its scheme and a Copy link button", () => {
    const out = html(<BookingPageLine url="https://meet.example.com/hana" />);
    expect(out).toContain('href="https://meet.example.com/hana"');
    expect(text(out)).toContain("meet.example.com/hana");
    expect(text(out)).toContain("Copy link");
  });
});
