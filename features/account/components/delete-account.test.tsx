import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MESSAGES } from "@/lib/i18n/messages";
import { DeleteAccount } from "./delete-account";

vi.mock("../server/actions", () => ({ deleteAccountAction: vi.fn() }));

const html = (node: ReactNode, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      {node}
    </NextIntlClientProvider>,
  );

describe("Delete account on Profile", () => {
  it("is a working button for an account that may go", () => {
    const out = html(<DeleteAccount email="ada@example.com" />);
    expect(out).toContain("Delete account");
    expect(out).not.toMatch(/\sdisabled=""/);
    expect(out).not.toContain("only administrator");
  });

  it("is switched off with the reason while an admin is signed in as the member", () => {
    const out = html(<DeleteAccount email="ada@example.com" locked="Only Ada can change this." />);
    const button = out.match(/<button[^>]*>/)![0];
    expect(button).toContain('disabled=""');
    expect(button).toContain('aria-describedby="delete-account-locked"');
    expect(out).toContain("<span>Only Ada can change this.</span>");
  });

  it("is switched off for the only administrator, with the reason and the way out", () => {
    const out = html(<DeleteAccount email="ada@example.com" onlyAdmin />);
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*aria-describedby="delete-account-locked"|<button[^>]*aria-describedby="delete-account-locked"[^>]*disabled=""/);
    expect(out).toContain('id="delete-account-locked"');
    expect(out).toContain("You are the only administrator.");
    expect(out).toContain('href="/settings/users"');
  });

  it("gives the reason in German too", () => {
    const out = html(<DeleteAccount email="ada@example.com" onlyAdmin />, "de");
    expect(out).toContain("Sie sind der einzige Administrator.");
  });
});
