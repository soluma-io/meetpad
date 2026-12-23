import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import deCommon from "@/messages/de/common.json";
import deUi from "@/messages/de/ui.json";
import enCommon from "@/messages/en/common.json";
import enUi from "@/messages/en/ui.json";
import { NOT_SAVED_FIELDS, SAVE_OFFLINE } from "@/lib/save-form";
import { type FooterForm, FormSaveFooter, SaveFooter } from "./save-footer";

const form = (patch: Partial<FooterForm> = {}): FooterForm => ({ dirty: false, saving: false, saved: false, reset: () => {}, ...patch });
const render = (f: FooterForm, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? { ui: enUi, common: enCommon } : { ui: deUi, common: deCommon }}>
      <FormSaveFooter form={f} formId="f" cancelHref="/teams" />
    </NextIntlClientProvider>,
  );

describe("SaveFooter", () => {
  it("is told by every page whether it holds unsaved changes (leaving then asks first)", () => {
    const cancel = { href: "/teams", label: "Cancel" };
    // @ts-expect-error `dirty` is required: a page with a Save footer says whether leaving it drops changes.
    const unsaid = <SaveFooter form="f" label="Save" cancel={cancel} />;
    const said = [<SaveFooter key="a" form="f" label="Save" dirty={false} cancel={cancel} />, <SaveFooter key="b" form="f" label="Save" dirty={null} cancel={cancel} />];
    expect(unsaid.props).not.toHaveProperty("dirty");
    expect(said.map((el) => el.props.dirty)).toEqual([false, null]);
  });
});

describe("FormSaveFooter", () => {
  it("is Cancel and a Save that waits for a change", () => {
    const html = render(form());
    expect(html).toContain('href="/teams"');
    expect(html).toContain("Cancel");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>[\s\S]*Save/);
    expect(html).not.toContain("Unsaved changes");
  });

  it("says a change is unsaved, with Discard", () => {
    const html = render(form({ dirty: true }));
    expect(html).toContain("Unsaved changes");
    expect(html).toContain("Discard");
  });

  it("names a refused save in the page's language, and says Saved. after a save", () => {
    expect(render(form({ dirty: true, message: NOT_SAVED_FIELDS }))).toContain("Not saved: fix the highlighted fields.");
    expect(render(form({ dirty: true, message: SAVE_OFFLINE }), "de")).toContain("Speichern fehlgeschlagen.");
    expect(render(form({ dirty: true, message: NOT_SAVED_FIELDS }), "de")).toContain("Korrigieren Sie die markierten Felder.");
    expect(render(form({ saved: true }))).toContain('role="status">Saved.');
  });
});
