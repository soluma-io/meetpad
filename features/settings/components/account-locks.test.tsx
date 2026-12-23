import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TwoFactorSettings } from "@/features/account/components/two-factor-settings";
import { ConsentSettings } from "@/features/impersonation/components/consent-settings";
import { MESSAGES } from "@/lib/i18n/messages";
import type { Profile } from "../server/service";
import { PreferencesForm, ProfileForm } from "./account-forms";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("../server/actions", () => ({ saveSettingsAction: vi.fn() }));
vi.mock("@/features/impersonation/server/actions", () => ({ saveImpersonationConsentAction: vi.fn() }));
vi.mock("@/features/account/server/two-factor-actions", () => ({
  startTwoFactorSetupAction: vi.fn(), confirmTwoFactorAction: vi.fn(), disableTwoFactorAction: vi.fn(), regenerateBackupCodesAction: vi.fn(),
}));

const html = (node: ReactNode, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      {node}
    </NextIntlClientProvider>,
  );
const tag = (out: string, id: string) => out.match(new RegExp(`<[a-z]+[^>]*\\sid="${id}"[^>]*>`))?.[0] ?? "";
/** Buttons, fields and radios that carry `data-locked`, and those that work. */
const controls = (out: string) => {
  const all = [...out.matchAll(/<(?:button|input|textarea)\b[^>]*>/g)].map((m) => m[0]).filter((c) => !/type="hidden"|aria-hidden="true"/.test(c));
  return { locked: all.filter((c) => c.includes("data-locked")), working: all.filter((c) => !c.includes('disabled=""')) };
};

const profile = {
  name: "Ana", username: "ana", email: "ana@example.com", timeZone: "UTC", locale: "en", weekStart: 1, timeFormat: 24, theme: "system", allowDynamicGroup: false,
} as unknown as Profile;
const profileForm = (viewOnly?: string) => <ProfileForm profile={profile} image={null} appUrl="https://cal.example.com" deleteAccount={null} viewOnly={viewOnly} />;
const LOOK = "Ana allowed administrators to look, not to change.";
const ONLY = "Only Ana can change this.";

describe("the email on Profile", () => {
  it("is always off, and says that it cannot be changed", () => {
    for (const locale of ["en", "de"] as const) {
      const out = html(profileForm(), locale);
      expect(tag(out, "email")).toContain('disabled=""');
      expect(tag(out, "email")).toContain('aria-describedby="email-locked"');
      expect(out).toContain(MESSAGES[locale].settings.profile.emailLocked);
    }
  });
  it("is the only field off for the person themselves", () => {
    expect(controls(html(profileForm())).locked).toHaveLength(1);
    expect(controls(html(<PreferencesForm profile={profile} timeZones={["UTC"]} />)).locked).toHaveLength(0);
  });
});

describe("signed in as a member who allowed looking only", () => {
  it("has every field of Profile off, described by one reason at the top", () => {
    const out = html(profileForm(LOOK));
    expect(out.match(new RegExp(LOOK, "g"))).toHaveLength(1);
    expect(tag(out, "view-only-locked")).toContain("data-locked-reason");
    for (const id of ["name", "username", "allowDynamicGroup"]) {
      expect(tag(out, id), id).toContain('disabled=""');
      expect(tag(out, id), id).toMatch(/aria-describedby="[^"]*view-only-locked"/);
    }
  });
  it("has every field of Preferences off", () => {
    const out = html(<PreferencesForm profile={profile} timeZones={["UTC"]} viewOnly={LOOK} />);
    expect(out.match(new RegExp(LOOK, "g"))).toHaveLength(1);
    // Four lists and the three theme tiles.
    expect(controls(out).locked).toHaveLength(7);
    expect(controls(out).working).toEqual([]);
    for (const control of controls(out).locked) expect(control).toMatch(/aria-describedby="[^"]*view-only-locked"/);
  });
});

describe("Security while an admin is signed in as the member", () => {
  it("has the two-factor controls off, on or off", () => {
    for (const enabled of [true, false]) {
      const out = html(<TwoFactorSettings enabled={enabled} hasPassword email="ana@example.com" required={false} locked={ONLY} />);
      expect(controls(out).working).toEqual([]);
      expect(controls(out).locked).toHaveLength(enabled ? 2 : 1);
      for (const control of controls(out).locked) expect(control).toContain('aria-describedby="two-factor-locked"');
      expect(tag(out, "two-factor-locked")).toContain("data-locked-reason");
      expect(out).toContain(ONLY);
    }
    expect(controls(html(<TwoFactorSettings enabled hasPassword email="ana@example.com" required={false} />)).locked).toEqual([]);
  });
  it("has the admin access choice off", () => {
    const out = html(<ConsentSettings consent="read" history={[]} locked={ONLY} />);
    expect(tag(out, "consent")).toContain('disabled=""');
    expect(tag(out, "consent")).toContain('aria-describedby="consent-locked"');
    expect(out).toContain(ONLY);
  });
});
