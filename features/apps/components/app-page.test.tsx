import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ShellProvider } from "@/components/shell/shell-provider";
import { API_SCOPES } from "@/lib/api/keys";
import { MESSAGES } from "@/lib/i18n/messages";
import { AppPage, type AppPageData, nextScopes } from "./app-page";
import { InstallAppPage } from "./install-app-page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/settings/integrations/apps/a1",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../server/actions", () => ({
  installAppAction: vi.fn(),
  rotateAppSecretAction: vi.fn(),
  revokeAppAction: vi.fn(),
  updateAppAction: vi.fn(),
}));

const html = (node: ReactNode, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <ShellProvider>{node}</ShellProvider>
    </NextIntlClientProvider>,
  );

const data: AppPageData = {
  app: {
    id: "a1",
    name: "Mail Relay",
    scopes: ["profile:read", "bookings:read"],
    installedOn: "1 Dec 2026",
    revokedOn: null,
  },
  people: [{ userId: "u1", name: "Ana Ruiz", email: "ana@example.com", lastUsed: "7 Dec 2026, 09:12" }],
  writes: [
    {
      id: "r1",
      at: "7 Dec 2026, 09:13",
      atIso: "2026-12-07T09:13:00.000Z",
      name: "Ana Ruiz",
      method: "POST",
      path: "/api/v1/bookings/x/cancel",
      status: 200,
    },
  ],
  shown: 100,
  scopes: API_SCOPES,
};

/** Where each text first shows in the page. */
const at = (out: string, text: string) => {
  const i = out.indexOf(text);
  expect(i, text).toBeGreaterThan(-1);
  return i;
};

describe("AppPage", () => {
  it("names the place: Integrations (back to its Apps tab) / the app", () => {
    const out = html(<AppPage {...data} />);
    expect(out).toContain('data-icon="integrations"');
    expect(out).toMatch(/<h1[^>]*><a [^>]*href="\/settings\/integrations\?tab=apps"[^>]*>Integrations<\/a><\/h1>/);
    expect(out).toMatch(/data-shell="crumb"[^>]*>.*Mail Relay<\/span>/);
  });

  it("stacks name, scopes, per-person last use, recent writes, then Rotate secret and, last in red, Revoke", () => {
    const out = html(<AppPage {...data} />);
    const order = [
      "Installed on 1 Dec 2026.",
      "profile:read",
      "See your bookings and who booked them",
      "ana@example.com",
      "7 Dec 2026, 09:12",
      "The latest 100 changes",
      "/api/v1/bookings/x/cancel",
      "Rotate secret",
      "Revoke",
    ].map((text) => at(out, text));
    expect(order).toEqual([...order].sort((x, y) => x - y));
    const revoke = out.slice(
      out.lastIndexOf("<button", at(out, 'data-testid="revoke-app"')),
      at(out, 'data-testid="revoke-app"'),
    );
    expect(revoke).toContain("text-destructive");
    expect(out.indexOf("Revoke", at(out, 'data-testid="revoke-app"'))).toBe(out.lastIndexOf("Revoke"));
  });

  it("says so when nobody has been acted for and nothing was written", () => {
    const out = html(<AppPage {...data} people={[]} writes={[]} />);
    expect(out).toContain("It has not acted for anyone yet.");
    expect(out).toContain("No writes yet.");
  });

  it("edits the name and the scopes, every scope offered and the app's own ticked, saved from the footer", () => {
    const out = html(<AppPage {...data} />);
    const name = out.match(/<input[^>]*id="name"[^>]*>/)?.[0] ?? "";
    expect(name).toContain('value="Mail Relay"');
    expect(name).toContain('maxLength="60"');
    expect(name).not.toContain("readOnly");
    // Cancel back to the apps, and a Save for the app's form that waits for a change.
    expect(out).toMatch(/<button[^>]*type="submit"[^>]*form="app-form"|<button[^>]*form="app-form"[^>]*type="submit"/);
    expect(out).toContain('id="app-form"');
    expect(out).toContain('href="/settings/integrations?tab=apps"');
    for (const scope of API_SCOPES) expect(out).toContain(`>${scope}<`);
    const ticked = [...out.matchAll(/<button[^>]*role="checkbox"[^>]*>/g)].map((m) => m[0]);
    expect(ticked).toHaveLength(API_SCOPES.length);
    expect(ticked.filter((b) => b.includes('aria-checked="true"')).map((b) => b.match(/id="([^"]+)"/)?.[1])).toEqual([
      "scope-profile-read",
      "scope-bookings-read",
    ]);
    expect(out).toContain("A change applies at once, from the app&#x27;s next request.");
  });

  it("shows a revoked app read-only, without Rotate or Revoke", () => {
    const out = html(<AppPage {...data} app={{ ...data.app, revokedOn: "6 Dec 2026" }} />);
    expect(out).toContain("Revoked on 6 Dec 2026.");
    expect(out).not.toContain("Rotate secret");
    expect(out).not.toContain('data-testid="revoke-app"');
    expect(out.match(/<textarea[^>]*id="app-name"[^>]*>/)?.[0]).toContain("readOnly");
    expect(out).not.toContain('role="checkbox"');
    expect(out).not.toContain(">event_types:read<");
    expect(out).not.toContain("applies at once");
  });

  it("speaks German", () => {
    const out = html(<AppPage {...data} />, "de");
    expect(out).toContain("Geheimnis erneuern");
    expect(out).toContain("Widerrufen");
    expect(out).toContain(">Integrationen</a></h1>");
    expect(out).toContain("Eine Änderung gilt sofort, ab der nächsten Anfrage der App.");
  });

  it("confirms a rotation with the words the app's admin needs", () => {
    expect(MESSAGES.en.integrations.app.rotateBody).toBe(
      "The app stops working until its new secret is entered where it is configured.",
    );
  });
});

describe("nextScopes", () => {
  const all = ["profile:read", "event_types:read", "bookings:read"];

  it("adds a ticked scope in the list's order and drops an unticked one", () => {
    expect(nextScopes(all, ["bookings:read"], "profile:read", true)).toEqual(["profile:read", "bookings:read"]);
    expect(nextScopes(all, ["profile:read", "bookings:read"], "profile:read", false)).toEqual(["bookings:read"]);
  });

  it("refuses to untick the last scope", () => {
    expect(nextScopes(all, ["bookings:read"], "bookings:read", false)).toBeNull();
  });
});

describe("InstallAppPage", () => {
  it("offers every scope with none ticked, and Install disabled until one is", () => {
    const out = html(<InstallAppPage scopes={API_SCOPES} />);
    for (const scope of API_SCOPES) expect(out).toContain(`>${scope}<`);
    expect(out).not.toMatch(/data-state="checked"|aria-checked="true"/);
    expect(out).toMatch(/<button[^>]*type="submit"[^>]*form="install-app-form"[^>]*disabled=""/);
    expect(out).toContain('href="/settings/integrations?tab=apps"');
  });
});
