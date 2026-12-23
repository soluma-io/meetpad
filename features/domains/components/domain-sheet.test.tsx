import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ShellProvider } from "@/components/shell/shell-provider";
import { MESSAGES } from "@/lib/i18n/messages";
import { AddDomainSheet } from "./add-domain-sheet";
import { DomainBadges } from "./domain-badges";
import { DomainSheet } from "./domain-sheet";
import type { DomainRowView } from "./view";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/settings/general",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../server/actions", () => ({
  addDomainAction: vi.fn(),
  verifyDomainAction: vi.fn(),
  removeDomainAction: vi.fn(),
  makePrimaryDomainAction: vi.fn(),
}));

const html = (node: ReactNode, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <ShellProvider>{node}</ShellProvider>
    </NextIntlClientProvider>,
  );
const text = (out: string) => out.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const pending: DomainRowView = {
  host: "book.acme.com",
  kind: "custom",
  isPrimary: false,
  serving: false,
  state: "pending",
  added: "9 Dec 2026, 10:00",
  checked: null,
  checkResult: null,
  failing: null,
  expired: false,
};
const records = {
  txt: { name: "_meetpad-challenge.book.acme.com", value: "mp-0123456789abcdef0123456789abcdef" },
  cname: { name: "book.acme.com", value: "acme.meetpad.example" },
};

describe("DomainSheet", () => {
  it("shows the two DNS records with copy buttons, Verify now and how verification works", () => {
    const out = html(<DomainSheet domain={pending} records={records} closeHref="/settings/general" signIn="acme.meetpad.example" graceHours={72} allowed />);
    expect(out).toContain('data-testid="domain-txt-name"');
    expect(out).toContain(">_meetpad-challenge.book.acme.com</code>");
    expect(out).toContain(">mp-0123456789abcdef0123456789abcdef</code>");
    expect(out).toContain(">CNAME</code>");
    expect(out).toContain(">acme.meetpad.example</code>");
    expect(out).toContain('aria-label="Copy TXT Value"');
    expect(out).toContain('aria-label="Copy CNAME Name"');
    const words = text(out);
    expect(words).toContain("Waiting for verification");
    expect(words).toContain("Verify now");
    expect(words).toContain("Not checked yet");
    expect(words).toContain("checked every hour");
    expect(words).toContain("stops serving after 72 hours");
    expect(words).toContain("People sign in on acme.meetpad.example");
    expect(out).toMatch(/<button[^>]*form="verify-domain-form"/);
  });

  it("shows a failing domain's last check and when it stops serving, with Check now", () => {
    const failing: DomainRowView = {
      ...pending,
      serving: true,
      state: "failing",
      checked: "10 Dec 2026, 09:00",
      checkResult: "missing",
      failing: { since: "9 Dec 2026, 12:00", until: "12 Dec 2026, 12:00" },
    };
    const words = text(html(<DomainSheet domain={failing} records={records} closeHref="/settings/general" signIn="acme.meetpad.example" graceHours={72} allowed />));
    expect(words).toContain("Record missing");
    expect(words).toContain("10 Dec 2026, 09:00 · No TXT record found");
    expect(words).toContain("missing since 9 Dec 2026, 12:00");
    expect(words).toContain("on 12 Dec 2026, 12:00");
    expect(words).toContain("Check now");
  });

  it("switches Verify now off with the reason when the plan has no own domains", () => {
    const sheet = (domain: DomainRowView, locale: "en" | "de" = "en") =>
      html(<DomainSheet domain={domain} records={records} closeHref="/settings/general" signIn="acme.meetpad.example" graceHours={72} allowed={false} />, locale);
    const button = (out: string) => out.match(/<button[^>]*form="verify-domain-form"[^>]*>/)![0];
    const out = sheet(pending);
    expect(button(out)).toContain('disabled=""');
    expect(button(out)).toContain('aria-describedby="verify-domain-locked"');
    expect(out).toMatch(/<p id="verify-domain-locked" data-locked-reason/);
    expect(text(out)).toContain(MESSAGES.en.domains.notAllowed);
    expect(text(sheet(pending, "de"))).toContain(MESSAGES.de.domains.notAllowed);
    // A domain that is verified already can still be checked: the server allows that without the plan.
    expect(button(sheet({ ...pending, serving: true, state: "serving" }))).not.toContain('disabled=""');
  });

  it("needs no records for the organization's own subdomain", () => {
    const own: DomainRowView = { ...pending, host: "acme.meetpad.example", kind: "subdomain", isPrimary: true, serving: true, state: "serving" };
    const out = html(<DomainSheet domain={own} records={null} closeHref="/settings/general" signIn="acme.meetpad.example" graceHours={72} allowed />);
    expect(out).not.toContain("domain-txt-name");
    expect(out).not.toContain("verify-domain-form");
    expect(text(out)).toContain("It needs no DNS records");
  });

  it("speaks German", () => {
    const words = text(html(<DomainSheet domain={pending} records={records} closeHref="/settings/general" signIn="acme.meetpad.example" graceHours={72} allowed />, "de"));
    expect(words).toContain("Wartet auf Bestätigung");
    expect(words).toContain("Jetzt bestätigen");
    expect(words).toContain("nach 72 Stunden");
  });
});

describe("AddDomainSheet", () => {
  it("asks for one host, with the example and the hint", () => {
    const out = html(<AddDomainSheet closeHref="/settings/general" recordsHrefPrefix="/settings/general?domain=" />);
    expect(out).toContain('placeholder="book.example.com"');
    expect(out).toContain('name="payload" value="{&quot;host&quot;:&quot;&quot;}"');
    expect(text(out)).toContain("A subdomain of a domain you own");
  });
});

describe("DomainBadges", () => {
  it("shows Primary alone for a primary that serves, and the state otherwise", () => {
    expect(text(html(<DomainBadges domain={{ isPrimary: true, state: "serving" }} />)).trim()).toBe("Primary");
    expect(text(html(<DomainBadges domain={{ isPrimary: true, state: "failing" }} />)).trim()).toBe("Primary Record missing");
    expect(text(html(<DomainBadges domain={{ isPrimary: false, state: "verified" }} />)).trim()).toBe("Verified");
  });
});
