import { describe, expect, it } from "vitest";
import { shortcutApplies } from "./sheet-shortcut";

const at = (focus: "none" | "main" | "sheet" | "elsewhere", open: { layer?: boolean; sheet?: boolean } = {}) => ({ focus, layer: open.layer ?? false, sheet: open.sheet ?? false });

describe("the main button's shortcut", () => {
  it("presses a sheet's button with focus in the sheet or on nothing", () => {
    expect(shortcutApplies("sheet", at("sheet", { sheet: true }))).toBe(true);
    expect(shortcutApplies("sheet", at("none", { sheet: true }))).toBe(true);
    expect(shortcutApplies("sheet", at("main", { sheet: true }))).toBe(false);
    expect(shortcutApplies("sheet", at("elsewhere", { sheet: true }))).toBe(false);
  });

  it("presses a page's Save with focus in the page or on nothing", () => {
    expect(shortcutApplies("page", at("main"))).toBe(true);
    expect(shortcutApplies("page", at("none"))).toBe(true);
    expect(shortcutApplies("page", at("elsewhere"))).toBe(false);
  });

  it("never presses a page's Save while a sheet is open, wherever focus is", () => {
    // Focus drops to nothing after a click on a blank part of the sheet: only the sheet's button answers.
    for (const focus of ["none", "main", "sheet", "elsewhere"] as const) {
      expect(shortcutApplies("page", at(focus, { sheet: true })), focus).toBe(false);
    }
  });

  it("stands down under an open dialog, menu or list", () => {
    expect(shortcutApplies("sheet", at("sheet", { sheet: true, layer: true }))).toBe(false);
    expect(shortcutApplies("page", at("main", { layer: true }))).toBe(false);
  });
});
