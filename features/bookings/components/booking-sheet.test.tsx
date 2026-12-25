import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MESSAGES } from "@/lib/i18n/messages";
import type { HostBooking } from "../server/service";
import { BookingSheet } from "./booking-sheet";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/bookings",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../server/host-actions", () => ({ hostCancelAction: vi.fn(), requestRescheduleAction: vi.fn() }));
vi.mock("../server/team-actions", () => ({ teamAdminCancelAction: vi.fn() }));
vi.mock("../server/decision-actions", () => ({ decideBookingAction: vi.fn(), decideBySignatureAction: vi.fn(), noShowAction: vi.fn() }));
vi.mock("../server/reassign-actions", () => ({ reassignAction: vi.fn(), loadReassignCandidates: vi.fn() }));
vi.mock("@/features/payments/server/actions", () => ({ markPaymentReviewedAction: vi.fn() }));
vi.mock("../server/edit-actions", () => ({ changeLocationAction: vi.fn(), addGuestsAction: vi.fn() }));

const START = Date.parse("2026-10-05T09:00:00Z");
const b = {
  id: "b1",
  uid: "u1",
  title: "Intro between Hana and Bob",
  status: "accepted",
  startAt: new Date(START),
  endAt: new Date(START + 30 * 60_000),
  eventTitle: "Intro",
  teamName: null,
  locationKind: null,
  locationValue: null,
  rescheduleRequestedAt: null,
  recurringSeriesId: null,
  syncFailed: false,
  canRequestReschedule: true,
  hostReasonRequired: false,
  hostNoShow: false,
  organizerId: "h1",
  payment: null,
  responses: {},
  attendees: [{ id: "a1", name: "Bob Booker", email: "bob@example.com", isGuest: false, noShow: false }],
  mailedHosts: [{ id: "h1", name: "Hana" }],
  seated: false,
} as unknown as HostBooking;

const render = (locale: "en" | "de" = "en", props: Partial<ComponentProps<typeof BookingSheet>> = {}) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} timeZone="UTC" messages={MESSAGES[locale]}>
      <BookingSheet b={b} tab="upcoming" prefs={{ locale, timeZone: "UTC", hour12: false }} now={START - 60_000} closeHref="/bookings?booking=none" defaultOpen={false} viewerId="h1" {...props} />
    </NextIntlClientProvider>,
  );
const footer = (html: string) => {
  const at = html.indexOf('data-shell="sheet-foot"');
  expect(at, "the sheet has a footer").toBeGreaterThanOrEqual(0);
  return html.slice(at);
};
const dismiss = (html: string) => footer(html).match(/<a[^>]*data-sheet-cancel[^>]*>([^<]*)<\/a>/);

describe("BookingSheet footer", () => {
  it("closes with Close, never a bare Cancel that reads as cancelling the booking", () => {
    const html = render();
    expect(dismiss(html)?.[0]).toContain('href="/bookings?booking=none"');
    expect(dismiss(html)?.[1]).toBe("Close");
    expect(footer(html)).not.toMatch(/>Cancel</);
    // Cancelling the booking stays in the ⋮ (Cancel booking, with its dialog).
    expect(footer(html)).toContain('aria-label="More actions"');
  });

  it("says Schließen in German", () => {
    expect(dismiss(render("de"))?.[1]).toBe("Schließen");
  });
});

describe("BookingSheet, a calendar that did not take the booking", () => {
  const failed = { ...b, syncFailed: true } as HostBooking;
  const others = [{ id: "h2", name: "Cy" }];

  it("leads a host to their own calendars", () => {
    expect(render("en", { b: failed })).toContain('href="/availability/calendars"');
    expect(render("en", { b: failed, team: { teamId: "t1", hosts: [{ id: "h1", name: "Hana" }, ...others], canReassign: false } })).toContain('href="/availability/calendars"');
  });

  it("tells someone who does not host it, without a link to calendars that are not the booking's", () => {
    for (const props of [{ team: { teamId: "t1", hosts: others, canReassign: false } }, { admin: { hosts: others } }]) {
      const en = render("en", { b: failed, ...props });
      expect(en).toContain("Calendar sync failed for this booking.");
      expect(en).not.toContain('href="/availability/calendars"');
      expect(render("de", { b: failed, ...props })).toContain("Die Kalendersynchronisierung dieser Buchung ist fehlgeschlagen.");
    }
  });
});

describe("BookingSheet, the app's own words in the reader's language", () => {
  const made = { ...b, title: "Intro between Hana and Bob Booker", wording: { title: { kind: "between", event: "Intro", host: "Hana", attendee: "Bob Booker" } } } as HostBooking;
  const owned = { ...b, title: "Intro · Bob Booker", wording: null } as HostBooking;
  const cancelled = (patch: Partial<HostBooking>) => ({ ...b, status: "cancelled", cancelledBy: "system", ...patch }) as HostBooking;

  it("words the app's own title in English and German, an owner's pattern as stored", () => {
    expect(render("en", { b: made })).toContain("Intro between Hana and Bob Booker");
    const de = render("de", { b: made });
    expect(de).toContain("Intro zwischen Hana und Bob Booker");
    expect(de).not.toContain("Intro between Hana");
    expect(render("de", { b: owned })).toContain("Intro · Bob Booker");
  });

  it("words the app's own cancel reason in the reader's language, also one cancelled before wording was kept", () => {
    const removed = cancelled({ cancellationReason: "The host is no longer available.", wording: { reason: "host_removed" } });
    expect(render("en", { b: removed, tab: "cancelled" })).toContain("Cancelled by system: The host is no longer available.");
    expect(render("de", { b: removed, tab: "cancelled" })).toContain("Vom System abgesagt: Der Gastgeber ist nicht mehr verfügbar.");
    const legacy = cancelled({ cancellationReason: "The host deleted their account.", wording: null });
    expect(render("de", { b: legacy, tab: "cancelled" })).toContain("Vom System abgesagt: Der Gastgeber hat sein Konto gelöscht.");
  });

  it("shows a reason a person typed as they typed it, in any language", () => {
    const typed = cancelled({ cancelledBy: "attendee", cancellationReason: "The host deleted their account.", wording: null });
    expect(render("de", { b: typed, tab: "cancelled" })).toContain("Vom Teilnehmer abgesagt: The host deleted their account.");
  });
});
