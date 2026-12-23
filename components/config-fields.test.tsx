import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Locale } from "@/lib/i18n/config";
import { MESSAGES } from "@/lib/i18n/messages";
import type { Autosave } from "@/lib/use-autosave";
import { ConfigForm, ReadOnlySetting } from "./config-fields";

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

describe("ReadOnlySetting", () => {
  const LONG = "Set in the server environment (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET)";

  it("shows its whole value: a field as tall as its value, which wraps, never one line that scrolls", () => {
    const out = renderToStaticMarkup(<ReadOnlySetting id="keys" label="Keys" value={LONG} hint="Change them there." />);
    const field = out.match(/<textarea[^>]*>/)?.[0] ?? "";
    expect(out).not.toContain("<input");
    expect(field).toContain('id="keys"');
    expect(field).toContain("readOnly");
    expect(field).toContain('aria-describedby="keys-hint"');
    expect(field).toMatch(/class="[^"]*field-sizing-content/);
    expect(field).toMatch(/class="[^"]*wrap-anywhere/);
    expect(out).toContain(`>${LONG}</textarea>`);
    expect(out).toContain('<label for="keys"');
  });

  it("is as tall as its value without CSS field-sizing: a hidden copy in the same cell sets its height", () => {
    const out = renderToStaticMarkup(<ReadOnlySetting id="keys" label="Keys" value={LONG} code />);
    const cell = out.match(/<div class="grid w-full min-w-0"><textarea[^>]*>[^<]*<\/textarea><span[^>]*>[^<]*<\/span><\/div>/)?.[0] ?? "";
    expect(cell).not.toBe("");
    const field = cell.match(/<textarea[^>]*class="([^"]*)"/)?.[1].split(" ") ?? [];
    const twin = cell.match(/<span[^>]*class="([^"]*)"/)?.[1].split(" ") ?? [];
    expect(cell).toMatch(/<span aria-hidden="true" data-read-only-twin="[^"]*" class="[^"]*invisible/);
    expect(cell).toContain(`>${LONG} </span>`);
    // The copy is set in the field's box and type, so it wraps where the field does.
    for (const c of ["border", "px-2.5", "wrap-anywhere", "whitespace-pre-wrap", "font-mono", "text-xs", "py-[7px]", "max-medium:py-[11px]", "min-h-8", "max-medium:min-h-10", "[grid-area:1/1]"]) {
      expect(field, c).toContain(c);
      expect(twin, c).toContain(c);
    }
  });

  it("puts an action (Copy) beside the value, and sets code in its font", () => {
    const out = renderToStaticMarkup(<ReadOnlySetting id="url" label="Endpoint URL" value="https://x.example/a" code action={<button type="button">Copy</button>} />);
    expect(out).toMatch(/<textarea[^>]*class="[^"]*font-mono[^"]*"[^>]*>https:\/\/x\.example\/a<\/textarea><span[^>]*>[^<]*<\/span><\/div><button type="button">Copy<\/button>/);
  });

  it("keeps its action and hint when the heading names it (`hideLabel`)", () => {
    const out = renderToStaticMarkup(
      <ReadOnlySetting id="secret" label="Signing secret" value="whsec_1" hideLabel hint="Shown once." action={<button type="button">Copy</button>} />,
    );
    expect(out).not.toContain("<label");
    expect(out).toMatch(/<textarea[^>]*aria-label="Signing secret"[^>]*aria-describedby="secret-hint"|<textarea[^>]*aria-describedby="secret-hint"[^>]*aria-label="Signing secret"/);
    expect(out).toMatch(/<\/textarea><span[^>]*>[^<]*<\/span><\/div><button type="button">Copy<\/button>/);
    expect(out).toMatch(/id="secret-hint"[^>]*>Shown once\.</);
  });
});

describe("ConfigForm", () => {
  it("says how a save goes in the page's language", () => {
    const says = (locale: Locale) => [heard(locale, { still: true }), heard(locale, { errors: { name: "No" } }), heard(locale)];
    expect(says("de")).toEqual(["Wird gespeichert …", "Nicht gespeichert.", "Gespeichert."]);
    expect(says("en")).toEqual([MESSAGES.en.ui.configFields.saving, MESSAGES.en.ui.configFields.notSaved, MESSAGES.en.ui.configFields.saved]);
  });
});
