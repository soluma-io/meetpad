import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MESSAGES } from "@/lib/i18n/messages";
import type { Autosave } from "@/lib/use-autosave";
import { ColorSetting, ComboboxSetting, SelectSetting, SwitchSetting, TextSetting } from "./config-fields";
import { LockedReason } from "./locked-reason";

const html = (node: ReactNode) => renderToStaticMarkup(<NextIntlClientProvider locale="en" messages={MESSAGES.en}>{node}</NextIntlClientProvider>);

type Values = { field: string | boolean };
const form = (value: string | boolean, errors: Record<string, string> = {}) =>
  ({ values: { field: value }, errors, saving: false, dirty: false, set: () => {}, flush: () => {} }) as unknown as Autosave<Values>;
const WHY = "Set for this server by its operator.";
const HINT = "What it does.";

/** Every bound control, drawn with the lock props given. */
const controls = (lock: { locked?: ReactNode; lockedBy?: string }, errors?: Record<string, string>): [string, ReactNode][] => [
  ["text", <TextSetting key="t" form={form("a", errors)} name="field" label="Field" hint={HINT} {...lock} />],
  ["text with a prefix", <TextSetting key="p" form={form("a", errors)} name="field" label="Field" hint={HINT} prefix="x/" {...lock} />],
  ["long text", <TextSetting key="m" form={form("a", errors)} name="field" label="Field" hint={HINT} multiline {...lock} />],
  ["select", <SelectSetting key="s" form={form("a", errors)} name="field" label="Field" hint={HINT} options={{ a: "A", b: "B" }} {...lock} />],
  ["list", <ComboboxSetting key="c" form={form("a", errors)} name="field" label="Field" hint={HINT} options={[{ value: "a", label: "A" }]} searchPlaceholder="s" emptyText="e" {...lock} />],
  ["switch", <SwitchSetting key="w" form={form(true, errors)} name="field" title="Field" description={HINT} {...lock} />],
  ["colour", <ColorSetting key="o" form={form("teal", errors)} name="field" label="Field" placeholder="black" hint={HINT} {...lock} />],
];
/** The opening tag of the element with this id. */
const tag = (out: string, id: string) => out.match(new RegExp(`<[a-z]+[^>]*\\sid="${id}"[^>]*>`))?.[0] ?? "";

describe("LockedReason", () => {
  it("is one line with its id, a lock no reader hears and the reason", () => {
    const out = html(<LockedReason id="x-locked">{WHY}</LockedReason>);
    expect(out).toMatch(/^<p id="x-locked" data-locked-reason=""/);
    expect(out).toMatch(/<svg[^>]*aria-hidden="true"/);
    expect(out).toContain(`<span>${WHY}</span>`);
  });
});

describe("a locked setting", () => {
  for (const [name, node] of controls({ locked: WHY }, { field: "Refused." })) {
    it(`${name}: is off, and its reason describes it in the hint's place`, () => {
      const out = html(node);
      const control = tag(out, "field");
      expect(control).toContain('disabled=""');
      expect(control).toContain("data-locked");
      expect(control).toContain('aria-describedby="field-locked"');
      expect(tag(out, "field-locked")).toContain("data-locked-reason");
      expect(out).toContain(WHY);
      expect(out).not.toContain(HINT);
      expect(out).not.toContain("Refused.");
    });
  }
  it("a field with a prefix keeps one frame: the group's, with nothing painted over it", () => {
    const control = tag(html(controls({ locked: WHY })[1][1]), "field");
    expect(control).toContain("data-[locked]:disabled:bg-transparent");
    expect(control).not.toContain("data-[locked]:disabled:bg-background");
  });
  it("a colour has nothing left to press", () => {
    const out = html(controls({ locked: WHY }).at(-1)![1]);
    expect(out).not.toContain("<button");
    expect(out.match(/<input/g)).toHaveLength(2);
    expect(out.match(/disabled=""/g)).toHaveLength(2);
  });
});

describe("a setting locked with its whole form", () => {
  for (const [name, node] of controls({ lockedBy: "form-locked" })) {
    it(`${name}: is off, keeps its hint and is described by the form's reason`, () => {
      const out = html(node);
      const control = tag(out, "field");
      expect(control).toContain('disabled=""');
      expect(control).toContain("data-locked");
      expect(control).toContain('aria-describedby="field-hint form-locked"');
      expect(out).toContain(HINT);
      expect(out).not.toContain("data-locked-reason");
    });
  }
});

describe("a setting locked with its whole form, after a save was refused", () => {
  for (const [name, node] of controls({ lockedBy: "form-locked" }, { field: "Refused." })) {
    it(`${name}: is described by its error, which is drawn, and the form's reason`, () => {
      const out = html(node);
      expect(tag(out, "field")).toContain('aria-describedby="field-error form-locked"');
      expect(tag(out, "field-error")).not.toBe("");
    });
  }
});

describe("a setting that is not locked", () => {
  for (const [name, node] of controls({})) {
    it(`${name}: works as before`, () => {
      const out = html(node);
      expect(tag(out, "field")).not.toMatch(/disabled=""|data-locked/);
      expect(tag(out, "field")).toContain('aria-describedby="field-hint"');
    });
  }
});

describe("a reason inside a menu", () => {
  it("has no role of its own, as a menu may hold items only", () => {
    expect(tag(html(<LockedReason id="why" role="none">{WHY}</LockedReason>), "why")).toContain('role="none"');
    expect(tag(html(<LockedReason id="why">{WHY}</LockedReason>), "why")).not.toContain("role=");
  });
});
