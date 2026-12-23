import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import deUi from "@/messages/de/ui.json";
import enUi from "@/messages/en/ui.json";
import { ConfigCell } from "./config-list";

const render = (node: ReactNode, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={{ ui: locale === "en" ? enUi : deUi }}>
      {node}
    </NextIntlClientProvider>,
  );

describe("ConfigCell", () => {
  it("shows the empty mark, read out as None, for a value that is not there", () => {
    for (const value of [null, undefined, false, ""]) {
      const html = render(<ConfigCell>{value}</ConfigCell>);
      expect(html).toContain("data-empty-mark");
      expect(html).toContain('<span aria-hidden="true">—</span>');
      expect(html).toContain('<span class="sr-only">None</span>');
    }
    expect(render(<ConfigCell>{null}</ConfigCell>, "de")).toContain("Keine Angabe");
  });

  it("wraps a value it may not cut (`wrap`): no ellipsis, the words break onto more lines", () => {
    const html = render(<ConfigCell wrap>bookings:read, event_types:read</ConfigCell>);
    const classes = html.match(/class="([^"]*)"/)?.[1].split(" ") ?? [];
    expect(html).toContain('data-wrap="true"');
    expect(classes).not.toContain("truncate");
    expect(classes).toContain("wrap-anywhere");
    expect(render(<ConfigCell>/ana</ConfigCell>)).toMatch(/class="[^"]*truncate/);
  });

  it("shows a value as it is, zero included", () => {
    expect(render(<ConfigCell>/ana</ConfigCell>)).not.toContain("data-empty-mark");
    expect(render(<ConfigCell>{0}</ConfigCell>)).toContain(">0<");
  });
});
