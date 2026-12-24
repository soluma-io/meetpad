import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import deUi from "@/messages/de/ui.json";
import enUi from "@/messages/en/ui.json";
import { formatDay } from "@/lib/format";
import { DatePicker } from "./date-picker";

const render = (value: string, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={{ ui: locale === "en" ? enUi : deUi }}>
      <DatePicker aria-label="Date" value={value} onValueChange={() => {}} />
    </NextIntlClientProvider>,
  );

/** What the closed picker shows. */
const shown = (html: string) => html.match(/<span class="truncate">([^<]*)<\/span>/)?.[1];

describe("DatePicker", () => {
  it("writes its day the way the rest of the app writes days, so a page never shows one date two ways", () => {
    expect(shown(render("2027-01-04"))).toBe(formatDay("2027-01-04", "en"));
    expect(shown(render("2027-01-04", "de"))).toBe(formatDay("2027-01-04", "de"));
  });

  it("shows the placeholder with no date", () => {
    expect(shown(render(""))).toBe(enUi.datePicker.pick);
  });
});
