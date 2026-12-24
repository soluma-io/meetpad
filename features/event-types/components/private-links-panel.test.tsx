import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import commonDe from "@/messages/de/common.json";
import commonEn from "@/messages/en/common.json";
import eventTypesDe from "@/messages/de/event-types.json";
import eventTypesEn from "@/messages/en/event-types.json";
import type { PrivateLinkItem } from "./private-links-panel";

// The panel reads its address to open the sheet, and deletes through a server action; neither matters here.
vi.mock("next/navigation", () => ({ usePathname: () => "/event-types/et1", useSearchParams: () => new URLSearchParams() }));
vi.mock("../server/extras-actions", () => ({ deletePrivateLinkAction: async () => {} }));

const { PrivateLinksPanel } = await import("./private-links-panel");

const link = (over: Partial<PrivateLinkItem>): PrivateLinkItem => ({
  id: "l1",
  url: "https://cal.test/ada/intro?link=abc123",
  status: "active",
  expires: null,
  used: null,
  ...over,
});

const render = (links: PrivateLinkItem[], locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      timeZone="UTC"
      messages={{ common: locale === "en" ? commonEn : commonDe, eventTypes: locale === "en" ? eventTypesEn : eventTypesDe }}
    >
      <PrivateLinksPanel eventTypeId="et1" linkOnly={false} links={links} />
    </NextIntlClientProvider>,
  );

/** The quiet line under each link's code. */
const lines = (html: string) => [...html.matchAll(/<span class="text-xs text-muted-foreground">(.*?)<\/span>/g)].map((m) => m[1]);

describe("the single-use links list", () => {
  it("says when a link was used or ran out, not only that it did", () => {
    const html = render([
      link({ id: "a", status: "used", used: "2026-09-28", expires: "2026-12-31" }),
      link({ id: "b", status: "expired", expires: "2026-09-01" }),
      link({ id: "c", expires: "2026-12-31" }),
      link({ id: "d" }),
    ]);
    // The app's own way of writing a day, as the sheet's date picker writes the same date.
    expect(lines(html)).toEqual(["Used Mon, Sep 28, 2026", "Expired Tue, Sep 1, 2026", "Expires Thu, Dec 31, 2026, unused", "Never expires, unused"]);
  });

  it("says a status once when there is no date to add to its badge", () => {
    const words = (html: string) => html.replace(/<[^>]+>/g, " ");
    for (const locale of ["en", "de"] as const) {
      const html = render([link({ id: "a", status: "used" }), link({ id: "b", status: "expired" })], locale);
      expect(lines(html)).toEqual([]);
      const [used, expired] = locale === "en" ? ["Used", "Expired"] : ["Verwendet", "Abgelaufen"];
      expect(words(html).match(new RegExp(`\\b${used}\\b`, "g"))).toHaveLength(1);
      expect(words(html).match(new RegExp(`\\b${expired}\\b`, "g"))).toHaveLength(1);
    }
  });

  it("reads in German", () => {
    const html = render([link({ status: "used", used: "2026-09-28" }), link({ id: "b", status: "expired", expires: "2026-09-01" })], "de");
    expect(lines(html)).toEqual(["Am Mo., 28. Sept. 2026 verwendet", "Am Di., 1. Sept. 2026 abgelaufen"]);
  });
});
