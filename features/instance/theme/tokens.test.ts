import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { contrastRatio } from "./contrast";
import { BUILT_IN, type Scheme } from "./neutrals";

const css = readFileSync(fileURLToPath(new URL("../../../app/tokens.css", import.meta.url)), "utf8");
function vars(selector: RegExp): Record<string, string> {
  const body = selector.exec(css)?.[1];
  if (!body) throw new Error(`no block ${selector}`);
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()]));
}
const TOKENS: Record<Scheme, Record<string, string>> = {
  light: vars(/:root,\s*\.light\s*\{([^}]*)\}/),
  dark: vars(/@utility palette-dark\s*\{([^}]*)\}/),
};

describe.each(["light", "dark"] as const)("app/tokens.css, %s", (scheme) => {
  const t = TOKENS[scheme];
  it("matches neutrals.ts BUILT_IN, which the instance theme derives from", () => {
    const b = BUILT_IN[scheme];
    expect({ background: t.background, card: t.card, muted: t.muted, border: t.border, input: t.input,
      foreground: t.foreground, mutedForeground: t["muted-foreground"], primary: t.primary,
      sidebar: t.sidebar, sidebarAccent: t["sidebar-accent"], sidebarBorder: t["sidebar-border"] }).toEqual(b);
  });
  it.each([
    ["foreground", "background"], ["muted-foreground", "background"], ["muted-foreground", "muted"],
    ["muted-foreground", "sidebar"], ["muted-foreground", "accent"], ["foreground", "popover"],
    ["primary-foreground", "primary"], ["warning-foreground", "warning"], ["destructive", "background"],
    ["attention", "background"], ["attention", "attention-soft"], ["foreground", "attention-soft"],
    ["success", "background"], ["highlight-foreground", "highlight"], ["highlight-text", "background"],
  ])("%s on %s reads at 4.5:1", (fg, bg) => {
    expect(contrastRatio(t[fg], t[bg])).toBeGreaterThanOrEqual(4.5);
  });
  // WCAG 1.4.11: field edges, the switch track when off (knob is the background) and the focus ring.
  it.each([
    ["input", "background"], ["input", "card"], ["input", "popover"],
    ["ring", "background"], ["ring", "popover"], ["ring", "accent"], ["ring", "sidebar"],
  ])("%s against %s reaches 3:1", (a, b) => {
    expect(contrastRatio(t[a], t[b])).toBeGreaterThanOrEqual(3);
  });
});

const globals = readFileSync(fileURLToPath(new URL("../../../app/globals.css", import.meta.url)), "utf8");
it("sets text-sm and text-xs to 13 px: one size for all text", () => {
  expect(globals).toMatch(/--text-sm:\s*0\.8125rem;/);
  expect(globals).toMatch(/--text-xs:\s*0\.8125rem;/);
});
