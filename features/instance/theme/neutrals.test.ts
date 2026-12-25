import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { NeutralBase } from "@/db/schema";
import { contrastRatio, relativeLuminance, TEXT_CONTRAST, UI_CONTRAST } from "./contrast";
import { textShade } from "./css";
import { ACCENT_TEXT, customizesNeutrals, NEUTRAL_BASES, neutralTokens, type Scheme, SCHEMES, unreadableSurfaces } from "./neutrals";

/** The custom properties of one rule in app/tokens.css, by the rule's selector. */
function tokenValues(selector: string): Record<string, string> {
  const css = readFileSync(fileURLToPath(new URL("../../../app/tokens.css", import.meta.url)), "utf8");
  const body = css.split(`${selector} {`)[1].split("}")[0];
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
}

describe("neutral bases", () => {
  it("leave the built-in look of app/tokens.css as it is", () => {
    for (const [scheme, selector] of [["light", ":root,\n.light"], ["dark", "@utility palette-dark"]] as const) {
      const css = tokenValues(selector);
      expect(neutralTokens({}, scheme)).toEqual({
        background: css.background,
        card: css.card,
        muted: css.muted,
        border: css.border,
        input: css.input,
        foreground: css.foreground,
        mutedForeground: css["muted-foreground"],
        primary: css.primary,
        sidebar: css.sidebar,
        sidebarAccent: css["sidebar-accent"],
        sidebarBorder: css["sidebar-border"],
      });
      expect(ACCENT_TEXT[scheme]).toEqual({ destructive: css.destructive, success: css.success, highlightText: css["highlight-text"] });
      // The stylesheet draws secondary like accent, and the sidebar's active item with the same fill.
      expect([css.secondary, css["sidebar-accent"]]).toEqual([css.accent, css.accent]);
    }
  });

  it("use their Tailwind scale", () => {
    expect(neutralTokens({ neutral: "stone" }, "light")).toMatchObject({ background: "#fafaf9", card: "#ffffff", muted: "#f5f5f4", border: "#e7e5e4", foreground: "#1c1917" });
    expect(neutralTokens({ neutral: "zinc" }, "dark")).toMatchObject({ background: "#09090b", card: "#18181b", muted: "#27272a", foreground: "#e4e4e7", primary: "#fafafa" });
  });

  it("all keep text, muted text and buttons readable", () => {
    for (const neutral of NEUTRAL_BASES) {
      for (const scheme of SCHEMES) {
        const n = neutralTokens({ neutral }, scheme);
        expect(unreadableSurfaces(n, scheme), `${neutral} ${scheme}`).toEqual([]);
        for (const surface of [n.background, n.card, n.muted]) expect(contrastRatio(n.mutedForeground, surface)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
        for (const surface of [n.background, n.card]) expect(contrastRatio(n.primary, surface)).toBeGreaterThanOrEqual(UI_CONTRAST);
      }
    }
  });

  it("change the stylesheet only when a base other than slate or a surface color is set", () => {
    expect(SCHEMES.map((s) => customizesNeutrals({}, s))).toEqual([false, false]);
    expect(SCHEMES.map((s) => customizesNeutrals({ neutral: "slate" }, s))).toEqual([false, false]);
    expect(SCHEMES.map((s) => customizesNeutrals({ neutral: "stone" }, s))).toEqual([true, true]);
    expect(SCHEMES.map((s) => customizesNeutrals({ dark: { background: "#202125" } }, s))).toEqual([false, true]);
    expect(SCHEMES.map((s) => customizesNeutrals({ light: { sidebar: "#f6f0e6" } }, s))).toEqual([true, false]);
    expect(SCHEMES.map((s) => customizesNeutrals({ neutral: "plaid" as NeutralBase, light: { surface: "white" } }, s))).toEqual([false, false]);
  });
});

describe("custom surfaces", () => {
  it("keep white cards on a custom light page and derive the rest between page and text", () => {
    const n = neutralTokens({ neutral: "stone", light: { background: "#FFFDF8" } }, "light");
    expect(n).toMatchObject({ background: "#fffdf8", card: "#ffffff", foreground: "#1c1917" });
    // Muted areas and borders are darker than both surfaces, so they show on either.
    for (const token of [n.muted, n.border, n.input]) {
      expect(relativeLuminance(token)).toBeLessThan(relativeLuminance(n.background));
    }
    expect(relativeLuminance(n.input)).toBeLessThan(relativeLuminance(n.border));
  });

  it("lift cards a little above a custom dark page", () => {
    const n = neutralTokens({ dark: { background: "#202125" } }, "dark");
    expect(n.background).toBe("#202125");
    expect(relativeLuminance(n.card)).toBeGreaterThan(relativeLuminance(n.background));
    expect(contrastRatio(n.card, n.background)).toBeLessThan(1.2);
  });

  it("use an exact surface color when one is given", () => {
    expect(neutralTokens({ light: { background: "#fffdf8", surface: "#f6f0e6" } }, "light")).toMatchObject({ background: "#fffdf8", card: "#f6f0e6" });
    expect(neutralTokens({ dark: { surface: "#2a2b2f" } }, "dark")).toMatchObject({ background: "#131416", card: "#2a2b2f" });
  });

  it("ignore anything that is not #rrggbb", () => {
    expect(neutralTokens({ light: { background: "red", surface: "#fff", sidebar: "#f6f0e6;" } }, "light")).toEqual(neutralTokens({}, "light"));
  });

  it("give the sidebar its own color, its active item drawn like a card and its edge the page border", () => {
    const light = neutralTokens({ neutral: "stone", light: { background: "#fffdf8", sidebar: "#F6F0E6" } }, "light");
    expect(light).toMatchObject({ background: "#fffdf8", card: "#ffffff", sidebar: "#f6f0e6", sidebarAccent: "#ffffff" });
    expect(light.sidebarBorder).toBe(light.border);
    const dark = neutralTokens({ neutral: "stone", dark: { background: "#202125", surface: "#2a2b30", sidebar: "#1a1b1e" } }, "dark");
    expect(dark).toMatchObject({ background: "#202125", sidebar: "#1a1b1e", sidebarAccent: "#2a2b30" });
    // A sidebar the cards can't be told apart from gets a muted step for its active item instead.
    const close = neutralTokens({ light: { sidebar: "#fdfdfd" } }, "light");
    expect(relativeLuminance(close.sidebarAccent)).toBeLessThan(relativeLuminance(close.sidebar));
    for (const n of [light, dark]) {
      expect(contrastRatio(n.mutedForeground, n.sidebar)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
      expect(contrastRatio(n.foreground, n.sidebarAccent)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
    }
  });

  it("follow the surface in the sidebar when it has no color of its own", () => {
    const n = neutralTokens({ light: { surface: "#fcf8f2" } }, "light");
    expect([n.sidebar, n.sidebarAccent, n.sidebarBorder]).toEqual([n.card, n.muted, n.border]);
  });

  it("flag a page or surface the text can't be read on", () => {
    expect(unreadableSurfaces(neutralTokens({ light: { background: "#3f3f46" } }, "light"), "light")).toContain("background");
    expect(unreadableSurfaces(neutralTokens({ dark: { surface: "#d4d4d8" } }, "dark"), "dark")).toEqual(["card", "sidebar"]);
    expect(unreadableSurfaces(neutralTokens({ light: { sidebar: "#52525b" } }, "light"), "light")).toEqual(["sidebar"]);
    // A red error message needs a darker dark page than body text does.
    expect(unreadableSurfaces(neutralTokens({ dark: { background: "#4b5563" } }, "dark"), "dark")).toContain("background");
  });

  it("whenever they pass the check, derive readable muted text, links and buttons", () => {
    // Mostly light colors for light mode and dark ones for dark mode, so most samples are valid.
    const channel = (scheme: Scheme) => (scheme === "light" ? fc.integer({ min: 150, max: 255 }) : fc.integer({ min: 0, max: 100 }));
    const color = (scheme: Scheme) => fc.tuple(channel(scheme), channel(scheme), channel(scheme)).map((rgb) => `#${rgb.map((c) => c.toString(16).padStart(2, "0")).join("")}`);
    const optional = (scheme: Scheme) => fc.option(color(scheme), { nil: undefined });
    const input = fc.constantFrom(...SCHEMES).chain((scheme) => fc.tuple(fc.constant(scheme), color(scheme), optional(scheme), optional(scheme)));
    fc.assert(
      fc.property(fc.constantFrom(...NEUTRAL_BASES), input, (neutral, [scheme, background, surface, sidebar]) => {
        const palette = { background, surface, sidebar };
        const n = neutralTokens(scheme === "light" ? { neutral, light: palette } : { neutral, dark: palette }, scheme);
        fc.pre(unreadableSurfaces(n, scheme).length === 0);
        expect(contrastRatio(n.foreground, n.sidebarAccent)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
        for (const s of [n.background, n.card, n.muted, n.sidebar]) {
          expect(contrastRatio(n.foreground, s)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
          expect(contrastRatio(n.mutedForeground, s)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
        }
        const link = textShade(ACCENT_TEXT[scheme].highlightText, n.background, n.card);
        for (const s of [n.background, n.card]) {
          expect(contrastRatio(link, s)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
          expect(contrastRatio(n.primary, s)).toBeGreaterThanOrEqual(UI_CONTRAST);
        }
      }),
    );
  });
});
