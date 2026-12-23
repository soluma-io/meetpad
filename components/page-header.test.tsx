import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import deSettings from "@/messages/de/settings.json";
import deShell from "@/messages/de/shell.json";
import deUi from "@/messages/de/ui.json";
import enSettings from "@/messages/en/settings.json";
import enShell from "@/messages/en/shell.json";
import enUi from "@/messages/en/ui.json";

const { at } = vi.hoisted(() => ({ at: { pathname: "/" } }));
vi.mock("next/navigation", () => ({ usePathname: () => at.pathname }));
// The hamburger needs the shell around it; it plays no part here.
vi.mock("@/components/shell/menu-button", () => ({ MenuButton: () => null }));

const { PageHeader } = await import("./page-header");

const render = (pathname: string, node: ReactNode, locale: "en" | "de" = "en") => {
  at.pathname = pathname;
  const messages = locale === "en" ? { ui: enUi, shell: enShell, settings: enSettings } : { ui: deUi, shell: deShell, settings: deSettings };
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={messages}>
      {node}
    </NextIntlClientProvider>,
  );
};

const back = (html: string) => html.match(/<a [^>]*aria-label="(?:Back to|Zurück zu)[^"]*"[^>]*>/)?.[0];
const title = (html: string) => html.match(/<h1[^>]*>(.*?)<\/h1>/)?.[1];

describe("PageHeader", () => {
  it("names the place from the address, with the icon of the sidebar row it lights up", () => {
    const html = render("/availability", <PageHeader />);
    expect(html).toContain('data-icon="availability"');
    expect(title(html)).toBe("Availability");
    expect(back(html)).toBeUndefined();
  });

  it("is the same on a page that used to have no icon", () => {
    for (const [path, icon, name] of [
      ["/event-types", "event-types", "Event types"],
      ["/teams/t1", "teams", "Teams"],
      ["/routing-forms/f1", "routing-forms", "Routing forms"],
      ["/availability/troubleshoot", "availability", "Availability"],
    ] as const) {
      const html = render(path, <PageHeader />);
      expect(html, path).toContain(`data-icon="${icon}"`);
      expect(title(html), path).toContain(name);
    }
  });

  it("inside Settings names the Settings section, not Settings", () => {
    const html = render("/settings/users/u1", <PageHeader crumbs={[{ label: "Ana Ruiz" }]} />);
    expect(html).toContain('data-icon="users"');
    expect(html).toMatch(/<h1[^>]*><a [^>]*href="\/settings\/users"[^>]*>Users<\/a><\/h1>/);
  });

  it("puts the levels after the place, the place's name linking back to its list", () => {
    const html = render("/event-types/e1", <PageHeader crumbs={[{ label: "Intro call" }]} />);
    expect(html).toMatch(/<h1[^>]*><a [^>]*href="\/event-types"[^>]*>Event types<\/a><\/h1><span data-shell="crumb"[^>]*>.*Intro call<\/span>/);
    expect(back(html)).toContain('href="/event-types"');
    expect(back(html)).toContain('aria-label="Back to Event types"');
  });

  it("links the place's name where the page says, when its list is a tab", () => {
    const html = render("/settings/integrations/apps/a1", <PageHeader crumbs={[{ label: "Zapier" }]} placeHref="/settings/integrations?tab=apps" />);
    expect(html).toMatch(/<h1[^>]*><a [^>]*href="\/settings\/integrations\?tab=apps"[^>]*>Integrations<\/a>/);
  });

  it("gives a phone a back arrow to the last level that is a page", () => {
    const html = render("/teams/t1/schedules/s1", <PageHeader crumbs={[{ label: "Support", href: "/teams/t1?tab=availability" }, { label: "Office hours" }]} />);
    const link = back(html);
    expect(link).toContain('href="/teams/t1?tab=availability"');
    expect(link).toContain('aria-label="Back to Support"');
    expect(link).toContain("medium:hidden");
    // From 600 px up the levels themselves are shown, each one that is a page as a link.
    expect(html).toMatch(/data-shell="crumb" class="hidden[^"]*medium:inline"><span[^>]*>\/ <\/span><a [^>]*href="\/teams\/t1\?tab=availability">Support<\/a>/);
  });

  it("names the page itself on a phone: its own level as the title, the place's name kept for assistive technology", () => {
    const html = render("/availability/s1", <PageHeader crumbs={[{ label: "Working hours" }]} />);
    expect(html).toMatch(/<h1 data-shell="title" class="[^"]*max-medium:sr-only[^"]*">/);
    expect(html).toMatch(/<span data-shell="phone-title" class="[^"]*medium:hidden[^"]*">Working hours<\/span>/);
    // A place's own page has no levels: its name is the title at every width.
    const top = render("/availability", <PageHeader />);
    expect(top).not.toContain("phone-title");
    expect(top).not.toContain("sr-only");
  });

  it("reads in German", () => {
    const html = render("/teams/t1/event-types/e1", <PageHeader crumbs={[{ label: "Support", href: "/teams/t1" }, { label: "30 Min" }]} />, "de");
    expect(back(html)).toContain('href="/teams/t1"');
    expect(html).not.toContain("Back to");
  });

  it("puts the actions at the right end of the bar", () => {
    const html = render("/event-types", <PageHeader actions={<button type="button">New</button>} />);
    expect(html).toMatch(/<div data-shell="top-bar-actions" class="ml-auto[^"]*"><button type="button">New<\/button><\/div><\/div><\/header>$/);
  });

  it("draws levels that share a name, each once", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = render("/teams/t1", <PageHeader crumbs={[{ label: "Support", href: "/teams/t1?tab=availability" }, { label: "Support" }]} />);
    // Each level once, and the phone's title (the page's own level) once more.
    expect(html.replace(/<span data-shell="phone-title".*?<\/span>/, "").match(/>Support</g)).toHaveLength(2);
    expect(errors.mock.calls.flat().join(" ")).not.toMatch(/same key/);
    errors.mockRestore();
  });
});
