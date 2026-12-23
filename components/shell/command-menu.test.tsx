import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CommandGroup } from "@/features/dashboard/commands";
import { MESSAGES } from "@/lib/i18n/messages";
import { CommandButton, CommandSearch } from "./command-menu";
import { ShellProvider } from "./shell-provider";
import { isCommandKey } from "./shell-shortcuts";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const html = (node: ReactNode, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <ShellProvider>{node}</ShellProvider>
    </NextIntlClientProvider>,
  );

const groups: CommandGroup[] = [
  { id: "places", label: "Go to", items: [{ id: "place:/home", label: "Home", href: "/home", icon: "home" }] },
  { id: "settings", label: "Your account", items: [{ id: "settings:/settings", label: "Settings: Profile", href: "/settings", icon: "profile" }] },
];
const labels = { title: "Go to or do", description: "Search", placeholder: "Go to or do…", empty: "Nothing found." };
const key = (over: Partial<Parameters<typeof isCommandKey>[0]>) => ({ key: "k", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...over });

describe("the command menu's key", () => {
  it("is ⌘K on an Apple keyboard and Ctrl K elsewhere, and neither on the other", () => {
    expect(isCommandKey(key({ metaKey: true }), true)).toBe(true);
    expect(isCommandKey(key({ ctrlKey: true }), true)).toBe(false);
    expect(isCommandKey(key({ ctrlKey: true }), false)).toBe(true);
    expect(isCommandKey(key({ ctrlKey: true, key: "K" }), false)).toBe(true);
    expect(isCommandKey(key({ metaKey: true }), false)).toBe(false);
  });
  it("is nothing else", () => {
    for (const other of [key({}), key({ ctrlKey: true, shiftKey: true }), key({ ctrlKey: true, altKey: true }), key({ ctrlKey: true, key: "j" })]) {
      expect(isCommandKey(other, false)).toBe(false);
    }
  });
});

describe("CommandSearch", () => {
  it("draws a search field and the groups with their names, each row its icon and label", () => {
    const out = html(<CommandSearch groups={groups} labels={labels} onPick={() => {}} />);
    expect(out).toContain('placeholder="Go to or do…"');
    for (const text of ["Go to", "Home", "Your account", "Settings: Profile"]) expect(out).toContain(`>${text}<`);
    expect(out.match(/role="option"/g)).toHaveLength(2);
    expect(out).not.toContain("Suggestions");
  });
});

describe('"Go to…" in the sidebar', () => {
  it("is a button with its key, not a place", () => {
    const out = html(<CommandButton />);
    expect(out).toMatch(/^<button[^>]*data-shell="command-button"/);
    expect(out).toContain('aria-keyshortcuts="Meta+K Control+K"');
    expect(out).toContain("Go to…");
    expect(out).toContain("Ctrl K");
    expect(out).not.toContain("aria-current");
    expect(html(<CommandButton />, "de")).toContain("Strg K");
  });
});
