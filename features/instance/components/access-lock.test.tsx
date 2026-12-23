import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MESSAGES } from "@/lib/i18n/messages";
import { DEFAULT_SETTINGS } from "../defaults";
import { AccessForm, accessValues, type ServerAccessDefaults } from "./organization-forms";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("../server/actions", () => ({ saveAccessAction: vi.fn(), saveDefaultsAction: vi.fn(), saveSecurityAction: vi.fn() }));

const server = (oidcLocked: boolean): ServerAccessDefaults => ({
  signupMode: "open", captcha: "off", oidcOnly: false, embedAllowedOrigins: [], oidcProvider: "Example ID", oidcLocked,
});
const html = (oidcLocked: boolean, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <AccessForm settings={DEFAULT_SETTINGS} server={server(oidcLocked)} providers={[]} signupsThisMonth={0} withoutTwoFactor={0} oidcOnly={oidcLocked} />
    </NextIntlClientProvider>,
  );
const tag = (out: string, id: string) => out.match(new RegExp(`<[a-z]+[^>]*\\sid="${id}"[^>]*>`))?.[0] ?? "";

describe("sign in through the provider only, on Access", () => {
  it("is off with its reason when the operator has fixed it", () => {
    for (const [locale, reason] of [
      ["en", "Everyone signs in through Example ID. Set for this server by its operator."],
      ["de", "Alle melden sich über Example ID an. Vom Betreiber dieses Servers festgelegt."],
    ] as const) {
      const out = html(true, locale);
      const control = tag(out, "oidcOnly");
      expect(control).toContain('disabled=""');
      expect(control).toContain("data-locked");
      expect(control).toContain('aria-describedby="oidcOnly-locked"');
      expect(tag(out, "oidcOnly-locked")).not.toBe("");
      expect(out).toContain(reason);
    }
  });

  it("is left out of what the form saves while it is fixed, and without a provider", () => {
    expect(accessValues({ ...DEFAULT_SETTINGS, oidcOnly: false }, server(true))).not.toHaveProperty("oidcOnly");
    expect(accessValues(DEFAULT_SETTINGS, { ...server(false), oidcProvider: null })).not.toHaveProperty("oidcOnly");
    expect(accessValues(DEFAULT_SETTINGS, server(false))).toHaveProperty("oidcOnly", "env");
    expect(accessValues({ ...DEFAULT_SETTINGS, oidcOnly: false }, server(false))).toHaveProperty("oidcOnly", "off");
  });

  it("works when the organization may choose", () => {
    const control = tag(html(false), "oidcOnly");
    expect(control).not.toBe("");
    expect(control).not.toContain('disabled=""');
    expect(control).not.toContain("data-locked");
  });
});
