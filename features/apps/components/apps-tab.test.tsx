import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { createTranslator } from "use-intl/core";
import { describe, expect, it, vi } from "vitest";
import enIntegrations from "@/messages/en/integrations.json";
import enUi from "@/messages/en/ui.json";
import type { InstalledApp } from "../server/service";

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({ locale: "en", messages: { integrations: enIntegrations }, namespace: namespace as "integrations" }),
}));

const { AppsTab } = await import("./apps-tab");

const app: InstalledApp = {
  id: "a1",
  name: "Mail Relay",
  scopes: ["profile:read", "bookings:read", "event_types:read", "event_types:write"],
  createdAt: new Date("2026-12-01T09:00:00Z"),
  rotatedAt: null,
  revokedAt: null,
  lastUsedAt: null,
};

const render = async () =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={{ ui: enUi, integrations: enIntegrations }}>
      {await AppsTab({ apps: [app], when: () => "today" })}
    </NextIntlClientProvider>,
  );

describe("Integrations > Apps", () => {
  it("shows every scope of an app, wrapped, never cut", async () => {
    const html = await render();
    const cell = html.match(/<span role="cell"[^>]*data-wrap="true"[^>]*>([^<]*)<\/span>/);
    expect(cell?.[1]).toBe("profile:read, bookings:read, event_types:read, event_types:write");
    expect(cell?.[0]).not.toMatch(/class="[^"]*truncate/);
  });

  it("folds the scopes under the app's name on a phone, where their column is hidden", async () => {
    const html = await render();
    const name = html.match(/<span role="cell"[^>]*>(<span[^>]*>Mail Relay<\/span>.*?)<\/span><\/span>/)?.[1] ?? "";
    expect(name).toMatch(/<span class="[^"]*medium:hidden[^"]*">profile:read, bookings:read, event_types:read, event_types:write$/);
  });
});
