import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createTranslator } from "use-intl/core";
import { describe, expect, it, vi } from "vitest";
import deEventTypes from "@/messages/de/event-types.json";
import enEventTypes from "@/messages/en/event-types.json";
import enUi from "@/messages/en/ui.json";
import type { CoveringWebhook } from "@/features/webhooks/server/emit";

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({ locale: "en", messages: { eventTypes: enEventTypes }, namespace: namespace as "eventTypes" }),
}));

const { AppsSection, WebhooksSection } = await import("./automation");

const render = (node: ReactElement) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={{ ui: enUi, eventTypes: enEventTypes }}>
      {node}
    </NextIntlClientProvider>,
  );

/** Each table row's cells, and how many columns its grid has at each width. */
function rows(html: string) {
  return [...html.matchAll(/<div role="row" class="([^"]*)"[^>]*>(.*?)<\/div>/g)].map(([, classes, inner]) => {
    const cols = (prefix: string) => classes.match(new RegExp(`(?:^| )${prefix}grid-cols-\\[([^\\]]*)\\]`))?.[1].split("_").length;
    const cells = [...inner.matchAll(/<span role="(?:cell|columnheader)" ?(?:[^>]*class="([^"]*)")?/g)].map((m) => m[1] ?? "");
    return { phone: cols(""), wide: cols("medium:") ?? cols(""), shownOnPhone: cells.filter((c) => !c.includes("max-medium:hidden")).length, cells: cells.length };
  });
}

const hook = (scope: CoveringWebhook["scope"]): CoveringWebhook => ({ id: `h-${scope}`, url: "https://crm.example.com/hook", triggers: [], active: true, scope });

describe("the editor's Webhooks section", () => {
  it("keeps every row on one line: as many cells as its grid has columns, on a phone and wide", async () => {
    const html = render(await WebhooksSection({ hooks: [hook("organization"), hook("team")], manageHref: "/settings/integrations" }));
    for (const r of rows(html)) {
      expect(r.cells).toBe(r.wide);
      expect(r.shownOnPhone).toBe(r.phone);
    }
  });

  it("says on a phone who each webhook was made for, under its host", async () => {
    const html = render(await WebhooksSection({ hooks: [hook("organization")], manageHref: null }));
    expect(html).toMatch(/<span class="[^"]*medium:hidden[^"]*">Made for: The whole organization<\/span>/);
  });

  it("has the line in German too", () => {
    expect(deEventTypes.webhooks.scopeLine).toBe("Angelegt für: {scope}");
  });
});

describe("the editor's Apps section", () => {
  it("keeps every row on one line", async () => {
    const html = render(
      await AppsSection({ connections: [{ id: "c1", provider: "google", providerName: "Google", label: "ana@example.com", invalid: false }], team: false }),
    );
    for (const r of rows(html)) {
      expect(r.cells).toBe(r.wide);
      expect(r.shownOnPhone).toBe(r.phone);
    }
  });
});
