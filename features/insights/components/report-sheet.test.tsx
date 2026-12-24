import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MESSAGES } from "@/lib/i18n/messages";
import { ReportSheet } from "./report-sheet";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/bookings",
  useSearchParams: () => new URLSearchParams(),
}));

const render = (props: Partial<ComponentProps<typeof ReportSheet>> = {}) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={MESSAGES.en}>
      <ReportSheet
        closeHref="/bookings"
        scope={{ teamId: null, teamName: null }}
        today="2026-10-05"
        zone="UTC"
        eventTypes={[{ id: "e1", name: "Intro" }]}
        members={[]}
        forms={[]}
        {...props}
      />
    </NextIntlClientProvider>,
  );

describe("ReportSheet", () => {
  it("sends, before any choice, your bookings over the last 30 days as a plain GET", () => {
    const html = render();
    expect(html).toContain('action="/api/insights/over-time" method="get"');
    expect(html).toContain('<input type="hidden" name="from" value="2026-09-06"/>');
    expect(html).toContain('<input type="hidden" name="to" value="2026-10-05"/>');
    expect(html).not.toContain('name="teamId"');
    expect(html).toContain("A CSV file of the bookings you host.");
    expect(html).not.toContain("Member");
  });

  it("reports on a team with its name, and offers its members", () => {
    const html = render({ scope: { teamId: "t1", teamName: "Acme" }, members: [{ id: "m1", name: "Cy" }] });
    expect(html).toContain('<input type="hidden" name="teamId" value="t1"/>');
    expect(html).toContain("A CSV file of Acme&#x27;s bookings, every host&#x27;s.");
    expect(html).toContain('id="report-member"');
  });
});
