import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Locale } from "@/lib/i18n/config";
import { MESSAGES } from "@/lib/i18n/messages";
import type { Autosave } from "@/lib/use-autosave";
import { ConfigForm } from "./config-fields";

/**
 * What a screen reader hears after a save. The form has something to say only once a save has begun, so
 * the first look at `saving` finds one running and the ones after it find how it went.
 */
function heard(locale: Locale, { still = false, errors = {} }: { still?: boolean; errors?: Record<string, string> } = {}) {
  let looks = 0;
  const form = {
    values: { name: "" },
    errors,
    dirty: false,
    get saving() {
      looks += 1;
      return still || looks === 1;
    },
    set: () => {},
    flush: () => {},
  } as unknown as Autosave<{ name: string }>;
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <ConfigForm form={form}>{null}</ConfigForm>
    </NextIntlClientProvider>,
  );
  return /<p role="status"[^>]*>([^<]*)<\/p>/.exec(html)?.[1];
}

describe("ConfigForm", () => {
  it("says how a save goes in the page's language", () => {
    const says = (locale: Locale) => [heard(locale, { still: true }), heard(locale, { errors: { name: "No" } }), heard(locale)];
    expect(says("de")).toEqual(["Wird gespeichert …", "Nicht gespeichert.", "Gespeichert."]);
    expect(says("en")).toEqual([MESSAGES.en.ui.configFields.saving, MESSAGES.en.ui.configFields.notSaved, MESSAGES.en.ui.configFields.saved]);
  });
});
