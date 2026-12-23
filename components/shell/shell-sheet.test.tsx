import { CalendarDays } from "lucide-react";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MESSAGES } from "@/lib/i18n/messages";
import type { SheetDismiss } from "./sheet-close";
import { ShellSheet } from "./shell-sheet";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

const dismissOf = (dismiss?: SheetDismiss) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={MESSAGES.en}>
      <ShellSheet icon={CalendarDays} title="T" closeHref="/back" footer={{ action: <button type="submit">Save</button>, dismiss }}>
        body
      </ShellSheet>
    </NextIntlClientProvider>,
  ).match(/<a[^>]*data-sheet-cancel[^>]*>([^<]*)<\/a>/)?.[1];

const footClasses = () =>
  (
    renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={MESSAGES.en}>
        <ShellSheet icon={CalendarDays} title="T" closeHref="/back" footer={{ action: <button type="submit">Save</button> }}>
          body
        </ShellSheet>
      </NextIntlClientProvider>,
    ).match(/data-shell="sheet-foot" class="([^"]*)"/)?.[1] ?? ""
  ).split(" ");

describe("ShellSheet footer", () => {
  it("keeps its buttons off the bar's edges and above a phone's home indicator", () => {
    const foot = footClasses();
    // From 600 px: the 48 px bar, its 32 px buttons 8 px off each edge. On a phone the buttons are 48 high: the bar
    // grows round them, as the save footer does.
    expect(foot).toContain("medium:h-[var(--shell-bar)]");
    expect(foot).not.toContain("h-[var(--shell-bar)]");
    expect(foot).toContain("max-medium:pt-2");
    expect(foot).toContain("max-medium:px-4");
    expect(foot).toContain("max-medium:pb-[max(0.5rem,env(safe-area-inset-bottom))]");
  });

  it("is Cancel on a form sheet, and Close on a sheet that edits nothing", () => {
    expect(dismissOf()).toBe("Cancel");
    expect(dismissOf("close")).toBe("Close");
  });
});
