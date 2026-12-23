import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MESSAGES } from "@/lib/i18n/messages";
import { AVAILABILITY_VIEWS, type AvailabilityView } from "../views";
import { AvailabilityTabs } from "./availability-tabs";

const html = (current: AvailabilityView, toReconnect = 0, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <AvailabilityTabs current={current} toReconnect={toReconnect} />
    </NextIntlClientProvider>,
  );
/** The tab links in order: address, words (with the count after them), and whether it is the current one. */
const tabs = (out: string) =>
  [...out.matchAll(/<a ([^>]*)>(.*?)<\/a>/g)].map(([, attributes, body]) => [
    /href="([^"]*)"/.exec(attributes)![1],
    body.replace(/<[^>]+>/g, " ").trim().replace(/\s+/g, " "),
    attributes.includes('aria-current="page"'),
  ]);

describe("AvailabilityTabs", () => {
  it("shows the four views in order, each at its own address, the current one marked", () => {
    expect(tabs(html("calendars"))).toEqual([
      ["/availability", "Schedules", false],
      ["/availability/calendars", "Calendars", true],
      ["/availability/time-off", "Time off", false],
      ["/availability/limits", "Limits", false],
    ]);
    for (const view of AVAILABILITY_VIEWS) {
      expect(tabs(html(view.id)).filter(([, , current]) => current).map(([href]) => href)).toEqual([view.href]);
    }
  });

  it("counts the calendars to connect again on Calendars, and nothing at zero", () => {
    expect(tabs(html("schedules", 2)).map(([, label]) => label)).toEqual(["Schedules", "Calendars 2", "Time off", "Limits"]);
    expect(tabs(html("schedules", 0)).map(([, label]) => label)).toEqual(["Schedules", "Calendars", "Time off", "Limits"]);
  });

  it("reads in German", () => {
    expect(tabs(html("schedules", 0, "de")).map(([, label]) => label)).toEqual(["Zeitpläne", "Kalender", "Abwesenheit", "Limits"]);
  });
});
