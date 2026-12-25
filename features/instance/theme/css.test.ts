import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { NeutralBase } from "@/db/schema";
import { contrastRatio, TEXT_CONTRAST } from "./contrast";
import { textShade, themeCss } from "./css";
import { neutralTokens } from "./neutrals";

const hexColor = fc.integer({ min: 0, max: 0xffffff }).map((n) => `#${n.toString(16).padStart(6, "0")}`);
const LIGHT = neutralTokens({}, "light");
const DARK = neutralTokens({}, "dark");

/** The declarations of one scheme's rule, by custom property. */
function rule(css: string, scheme: "light" | "dark"): Record<string, string> {
  const line = css.split("\n").find((l) => l.startsWith(scheme === "light" ? ":root:not(.dark)" : ".dark.dark"));
  const body = line?.slice(line.indexOf("{") + 1, -1) ?? "";
  return Object.fromEntries(body ? body.split(";").map((d) => [d.slice(0, d.indexOf(":")), d.slice(d.indexOf(":") + 1)]) : []);
}

describe("themeCss", () => {
  it("is empty for an uncustomized instance", () => {
    expect(themeCss({}, null)).toBe("");
    expect(themeCss({ neutral: "slate" }, null)).toBe("");
  });

  it("overrides primary, its foreground and the focus ring per scheme", () => {
    const css = themeCss({ light: { primary: "#1d4ed8" }, dark: { primary: "#fde68a" } }, null);
    expect(css).toContain("{--primary:#1d4ed8;--primary-foreground:#ffffff;--ring:#1d4ed8}");
    expect(css).toContain("{--primary:#fde68a;--primary-foreground:#0f172a;--ring:#fde68a}");
  });

  it("reaches the page root, elements that force a scheme (embeds with theme=dark) and a page no script has set the look of", () => {
    const css = themeCss({ light: { primary: "#1d4ed8" }, dark: { primary: "#fde68a" } }, null);
    expect(css).toBe(
      ':root:not(.dark):not([data-scheme]:not([data-theme-set])),:root[data-scheme="light"]:not([data-theme-set]),.light.light{--primary:#1d4ed8;--primary-foreground:#ffffff;--ring:#1d4ed8}\n' +
        '@media (prefers-color-scheme: light){:root[data-scheme="device"]:not([data-theme-set]){--primary:#1d4ed8;--primary-foreground:#ffffff;--ring:#1d4ed8}}\n' +
        '.dark.dark,:root[data-scheme="dark"]:not([data-theme-set]){--primary:#fde68a;--primary-foreground:#0f172a;--ring:#fde68a}\n' +
        '@media (prefers-color-scheme: dark){:root[data-scheme="device"]:not([data-theme-set]){--primary:#fde68a;--primary-foreground:#0f172a;--ring:#fde68a}}',
    );
  });

  it("derives the highlight family from one color", () => {
    const css = themeCss({ light: { highlight: "#0d9488" } }, null);
    expect(css).toMatch(/--highlight:#0d9488;--highlight-foreground:#[0-9a-f]{6};--highlight-text:#[0-9a-f]{6}/);
    expect(css).toContain("--highlight-soft:color-mix(in srgb, #0d9488 12%, var(--background))");
  });

  it("applies the radius to both schemes", () => {
    const css = themeCss({}, "1rem");
    expect(css).toContain(".light.light{--radius:1rem}");
    expect(css).toContain(':root[data-scheme="dark"]:not([data-theme-set]){--radius:1rem}');
  });

  it("sets every neutral token for a neutral base", () => {
    const css = themeCss({ neutral: "stone" }, null);
    const light = neutralTokens({ neutral: "stone" }, "light");
    expect(rule(css, "light")).toMatchObject({
      "--background": light.background,
      "--foreground": light.foreground,
      "--card": light.card,
      "--card-foreground": light.foreground,
      "--popover": light.card,
      "--popover-foreground": light.foreground,
      "--primary": light.primary,
      "--secondary": light.muted,
      "--muted": light.muted,
      "--muted-foreground": light.mutedForeground,
      "--accent": light.muted,
      "--border": light.border,
      "--input": light.input,
    });
    expect(rule(css, "dark")["--background"]).toBe("#0c0a09");
  });

  it("changes only the scheme that has surface colors", () => {
    const css = themeCss({ dark: { background: "#202125" } }, null);
    expect(rule(css, "light")).toEqual({});
    expect(rule(css, "dark")).toMatchObject({ "--background": "#202125", "--foreground": DARK.foreground });
  });

  it("leaves the sidebar to globals.css (the card tokens) unless it has a color of its own", () => {
    expect(themeCss({ neutral: "stone", light: { background: "#fffdf8" } }, null)).not.toContain("--sidebar");
    const css = themeCss({ light: { sidebar: "#f6f0e6" } }, null);
    const n = neutralTokens({ light: { sidebar: "#f6f0e6" } }, "light");
    expect(rule(css, "light")).toMatchObject({
      "--sidebar": "#f6f0e6",
      "--sidebar-foreground": n.foreground,
      "--sidebar-accent": n.sidebarAccent,
      "--sidebar-accent-foreground": n.foreground,
      "--sidebar-border": n.sidebarBorder,
      "--background": LIGHT.background,
      "--muted-foreground": n.mutedForeground,
    });
    expect(rule(css, "dark")).toEqual({});
  });

  it("lets the theme's primary and highlight win over the neutral base", () => {
    const vars = rule(themeCss({ neutral: "stone", light: { primary: "#1d4ed8", highlight: "#0d9488" } }, null), "light");
    expect(vars).toMatchObject({ "--primary": "#1d4ed8", "--primary-foreground": "#ffffff", "--ring": "#1d4ed8", "--highlight": "#0d9488" });
  });

  it("re-derives link text for custom surfaces, from the highlight or the built-in one", () => {
    const page = "#e7e5e4";
    const builtIn = rule(themeCss({ light: { background: page } }, null), "light")["--highlight-text"];
    const custom = rule(themeCss({ light: { background: page, highlight: "#14b8a6" } }, null), "light")["--highlight-text"];
    for (const color of [builtIn, custom]) expect(contrastRatio(color, page)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
    expect(custom).not.toBe("#14b8a6");
  });

  it("never lets a non-hex value into the stylesheet", () => {
    expect(themeCss({ light: { primary: "red;}body{display:none", highlight: "#123" } }, null)).toBe("");
    expect(themeCss({ neutral: "x}body{" as NeutralBase, dark: { background: "black;}", surface: "#12345", sidebar: "#fff}" } }, null)).toBe("");
  });
});

describe("textShade", () => {
  it("keeps a color that already reads on the background", () => {
    expect(textShade("#4f46e5", LIGHT.background)).toBe("#4f46e5");
  });

  it("always reaches text contrast on the page and on cards, in both schemes", () => {
    fc.assert(
      fc.property(hexColor, fc.constantFrom(LIGHT, DARK), (color, n) => {
        const shade = textShade(color, n.background, n.card);
        expect(contrastRatio(shade, n.background)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
        expect(contrastRatio(shade, n.card)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
      }),
    );
  });
});
