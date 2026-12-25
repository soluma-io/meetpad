import type { InstanceTheme, ThemePalette } from "@/db/schema";
import type { Radius } from "../defaults";
import { HEX_COLOR, readableForeground, readableShade } from "./contrast";
import { ACCENT_TEXT, customizesNeutrals, type Neutrals, neutralTokens, type Scheme, SCHEMES } from "./neutrals";

/**
 * The brand color itself when it reads as text on every one of `backgrounds`; otherwise the
 * closest shade (mixed toward black or white) that does. Used for links and accents drawn as text.
 */
export function textShade(color: string, ...backgrounds: [string, ...string[]]): string {
  const toward = readableForeground(backgrounds[0]) === "#ffffff" ? "#ffffff" : "#000000";
  return readableShade(color, toward, backgrounds);
}

type Vars = Record<string, string>;

/**
 * The neutral tokens, only when the theme changes them; links are re-derived for the new surfaces.
 * Without a sidebar color the --sidebar tokens are left to globals.css, which points them at the
 * card tokens.
 */
function neutralVars(theme: InstanceTheme, scheme: Scheme): Vars {
  if (!customizesNeutrals(theme, scheme)) return {};
  const n = neutralTokens(theme, scheme);
  const sidebar = HEX_COLOR.test(theme[scheme]?.sidebar ?? "") && {
    "--sidebar": n.sidebar,
    "--sidebar-foreground": n.foreground,
    "--sidebar-accent": n.sidebarAccent,
    "--sidebar-accent-foreground": n.foreground,
    "--sidebar-border": n.sidebarBorder,
  };
  return {
    "--background": n.background,
    "--foreground": n.foreground,
    "--card": n.card,
    "--card-foreground": n.foreground,
    "--popover": n.card,
    "--popover-foreground": n.foreground,
    "--primary": n.primary,
    "--primary-foreground": readableForeground(n.primary),
    "--secondary": n.muted,
    "--secondary-foreground": n.foreground,
    "--muted": n.muted,
    "--muted-foreground": n.mutedForeground,
    "--accent": n.muted,
    "--accent-foreground": n.foreground,
    "--border": n.border,
    "--input": n.input,
    "--highlight-text": textShade(ACCENT_TEXT[scheme].highlightText, n.background, n.card),
    ...sidebar,
  };
}

function paletteVars(palette: ThemePalette, neutrals: Neutrals): Vars {
  const { primary, highlight } = palette;
  // Only #rrggbb strings ever reach the stylesheet: anything else is dropped, so a bad row can
  // never inject CSS even if it bypassed validation.
  return {
    ...(primary &&
      HEX_COLOR.test(primary) && { "--primary": primary, "--primary-foreground": readableForeground(primary), "--ring": primary }),
    ...(highlight &&
      HEX_COLOR.test(highlight) && {
        "--highlight": highlight,
        "--highlight-foreground": readableForeground(highlight),
        "--highlight-text": textShade(highlight, neutrals.background, neutrals.card),
        "--highlight-soft": `color-mix(in srgb, ${highlight} 12%, var(--background))`,
        "--highlight-border": `color-mix(in srgb, ${highlight} 35%, var(--background))`,
      }),
  };
}

/** A document no script has set the look of yet: it follows its `data-scheme` (app/layout.tsx, app/tokens.css). */
const UNSET = ":not([data-theme-set])";

/**
 * Rules per scheme: the page root, and any element that forces a scheme with a `.light` or `.dark`
 * class (embeds with `theme=light|dark`), which globals.css would otherwise reset to the built-in
 * palette. Before a script has run (or without scripts) the root takes the scheme of its `data-scheme`:
 * the instance's default, or the device's. The doubled selectors beat globals.css regardless of
 * stylesheet order, while inline brand colors on booking pages (team, user, embed `brand`) still win.
 */
const RULES: Record<Scheme, (body: string) => string> = {
  light: (body) =>
    `:root:not(.dark):not([data-scheme]${UNSET}),:root[data-scheme="light"]${UNSET},.light.light{${body}}\n` +
    `@media (prefers-color-scheme: light){:root[data-scheme="device"]${UNSET}{${body}}}`,
  dark: (body) =>
    `.dark.dark,:root[data-scheme="dark"]${UNSET}{${body}}\n` + `@media (prefers-color-scheme: dark){:root[data-scheme="device"]${UNSET}{${body}}}`,
};

/** Instance theme as a stylesheet overriding the globals.css tokens. */
export function themeCss(theme: InstanceTheme, radius: Radius | null): string {
  const rules: string[] = [];
  for (const scheme of SCHEMES) {
    // Later entries win: the palette's primary and highlight over the neutral base's defaults.
    const vars: Vars = {
      ...neutralVars(theme, scheme),
      ...paletteVars(theme[scheme] ?? {}, neutralTokens(theme, scheme)),
      ...(radius && { "--radius": radius }),
    };
    const declarations = Object.entries(vars).map(([name, value]) => `${name}:${value}`);
    if (declarations.length) rules.push(RULES[scheme](declarations.join(";")));
  }
  return rules.join("\n");
}
