import type { InstanceTheme, NeutralBase } from "@/db/schema";
import { contrastRatio, HEX_COLOR, mix, readableShade, TEXT_CONTRAST } from "./contrast";

export type Scheme = "light" | "dark";
export const SCHEMES = ["light", "dark"] as const satisfies readonly Scheme[];

/** shadcn/ui's base colors. "slate" is the built-in MeetPad look. */
export const NEUTRAL_BASES = ["slate", "gray", "zinc", "neutral", "stone"] as const satisfies readonly NeutralBase[];

/** The neutral tokens of one scheme: the page, cards (also menus and dialogs), the sidebar, muted areas, lines and text. */
export type Neutrals = {
  background: string;
  card: string;
  muted: string;
  border: string;
  input: string;
  foreground: string;
  mutedForeground: string;
  /** Default primary (buttons) when the theme sets none. */
  primary: string;
  /** The dashboard's side panel, its active item and its edge: the card, muted and border colors unless the theme sets a sidebar color. */
  sidebar: string;
  sidebarAccent: string;
  sidebarBorder: string;
};
type Surfaces = Omit<Neutrals, "sidebar" | "sidebarAccent" | "sidebarBorder">;

/** app/tokens.css as it is: an instance with no neutral base or surface colors looks exactly like this. */
export const BUILT_IN: Record<Scheme, Neutrals> = {
  light: {
    background: "#fefdf8",
    card: "#fefdf8",
    muted: "#f7f4ee",
    border: "#e9e5dc",
    input: "#96928a",
    foreground: "#1c1b17",
    mutedForeground: "#5c5954",
    primary: "#1c1b17",
    sidebar: "#f7f0e6",
    sidebarAccent: "#ede4d6",
    sidebarBorder: "#e9e5dc",
  },
  dark: {
    background: "#131416",
    card: "#131416",
    muted: "#202125",
    border: "#34363c",
    input: "#96928a",
    foreground: "#f6f0e6",
    mutedForeground: "#a8a39a",
    primary: "#f6f0e6",
    sidebar: "#202125",
    sidebarAccent: "#34363c",
    sidebarBorder: "#34363c",
  },
};

/** Other text app/tokens.css draws on the page and on cards: errors, confirmations and links. */
export const ACCENT_TEXT = {
  light: { destructive: "#b7191c", success: "#126635", highlightText: "#1c1b17" },
  dark: { destructive: "#fe8b83", success: "#79cd91", highlightText: "#f6f0e6" },
} as const satisfies Record<Scheme, Record<string, string>>;

/** The sidebar following the cards, for the bases derived from a scale. */
function withCardSidebar(tokens: Surfaces): Neutrals {
  return { ...tokens, sidebar: tokens.card, sidebarAccent: tokens.muted, sidebarBorder: tokens.border };
}

/**
 * Muted text moved toward the text color until it reads on the page, cards, muted areas and the
 * sidebar. (The sidebar's active and hovered items switch to the text color.)
 */
function withReadableMutedText(tokens: Neutrals): Neutrals {
  const surfaces = [tokens.background, tokens.card, tokens.muted, tokens.sidebar];
  return { ...tokens, mutedForeground: readableShade(tokens.mutedForeground, tokens.foreground, surfaces) };
}

/**
 * A base from a Tailwind scale (50 to 950), taking the steps globals.css takes from slate: 50,
 * white, 100, 200, 300, 900 and 500 for muted text in light mode; 950, 900, 800, 800, 700, 200
 * and 400 in dark mode. Primary is 900 in light mode and 50 in dark mode.
 */
function fromScale(scale: readonly string[]): Record<Scheme, Neutrals> {
  const [s50, s100, s200, s300, s400, s500, , s700, s800, s900, s950] = scale;
  return {
    light: withReadableMutedText(withCardSidebar({
      background: s50,
      card: "#ffffff",
      muted: s100,
      border: s200,
      input: s300,
      foreground: s900,
      mutedForeground: s500,
      primary: s900,
    })),
    dark: withReadableMutedText(withCardSidebar({
      background: s950,
      card: s900,
      muted: s800,
      border: s800,
      input: s700,
      foreground: s200,
      mutedForeground: s400,
      primary: s50,
    })),
  };
}

const BASES: Record<NeutralBase, Record<Scheme, Neutrals>> = {
  slate: BUILT_IN,
  gray: fromScale(["#f9fafb", "#f3f4f6", "#e5e7eb", "#d1d5db", "#9ca3af", "#6b7280", "#4b5563", "#374151", "#1f2937", "#111827", "#030712"]),
  zinc: fromScale(["#fafafa", "#f4f4f5", "#e4e4e7", "#d4d4d8", "#a1a1aa", "#71717a", "#52525b", "#3f3f46", "#27272a", "#18181b", "#09090b"]),
  neutral: fromScale(["#fafafa", "#f5f5f5", "#e5e5e5", "#d4d4d4", "#a3a3a3", "#737373", "#525252", "#404040", "#262626", "#171717", "#0a0a0a"]),
  stone: fromScale(["#fafaf9", "#f5f5f4", "#e7e5e4", "#d6d3d1", "#a8a29e", "#78716c", "#57534e", "#44403c", "#292524", "#1c1917", "#0c0a09"]),
};

/**
 * How far muted areas, borders and input outlines sit from a custom surface, toward the muted
 * text. Close to globals.css's slate steps.
 */
const STEPS: Record<Scheme, { muted: number; border: number; input: number }> = {
  light: { muted: 0.06, border: 0.14, input: 0.28 },
  dark: { muted: 0.12, border: 0.12, input: 0.28 },
};

/** Below this contrast a sidebar and the cards read as one color, so a card-colored item wouldn't show. */
const DISTINCT = 1.1;

/** Only #rrggbb strings count; anything else is treated as unset. */
function hex(value: string | undefined): string | undefined {
  return value && HEX_COLOR.test(value) ? value.toLowerCase() : undefined;
}

/** The theme's base; an unknown value (a row that bypassed validation) means slate. */
export function neutralBase(theme: InstanceTheme): NeutralBase {
  return NEUTRAL_BASES.find((base) => base === theme.neutral) ?? "slate";
}

/** Whether the theme changes the neutral tokens of `scheme`; when it does not, tokens.css applies. */
export function customizesNeutrals(theme: InstanceTheme, scheme: Scheme): boolean {
  const palette = theme[scheme];
  return neutralBase(theme) !== "slate" || Boolean(hex(palette?.background) ?? hex(palette?.surface) ?? hex(palette?.sidebar));
}

/**
 * A custom page and cards, everything else derived from them. Cards default to white on a custom
 * light page and to a slight lift of a custom dark page. Muted areas, borders and input outlines
 * step from the surface closer to the text, so they show on both.
 */
function customSurfaces(base: Neutrals, scheme: Scheme, background?: string, surface?: string): Neutrals {
  const page = background ?? base.background;
  const card = surface ?? (background && scheme === "dark" ? mix(background, base.foreground, 0.05) : base.card);
  const anchor = contrastRatio(page, base.foreground) < contrastRatio(card, base.foreground) ? page : card;
  const step = STEPS[scheme];
  return withCardSidebar({
    ...base,
    background: page,
    card,
    muted: mix(anchor, base.mutedForeground, step.muted),
    border: mix(anchor, base.mutedForeground, step.border),
    input: mix(anchor, base.mutedForeground, step.input),
  });
}

/**
 * The neutral tokens of `scheme`: the base's own, or with a custom background or surface, those
 * two and everything else derived from them (see customSurfaces). A sidebar color replaces the
 * cards' color in the dashboard's side panel: its active item is then drawn like a card on it
 * (a muted step when the two are too close to tell apart) and its edge is the page's border.
 * Muted text moves toward the text color until it reads on all of these.
 */
export function neutralTokens(theme: InstanceTheme, scheme: Scheme): Neutrals {
  const base = BASES[neutralBase(theme)][scheme];
  const background = hex(theme[scheme]?.background);
  const surface = hex(theme[scheme]?.surface);
  const sidebar = hex(theme[scheme]?.sidebar);
  if (!background && !surface && !sidebar) return base;

  const surfaces = background || surface ? customSurfaces(base, scheme, background, surface) : base;
  const step = STEPS[scheme];
  const tokens = sidebar
    ? {
        ...surfaces,
        sidebar,
        sidebarAccent: contrastRatio(surfaces.card, sidebar) >= DISTINCT ? surfaces.card : mix(sidebar, base.mutedForeground, step.muted),
        sidebarBorder: surfaces.border,
      }
    : surfaces;
  return withReadableMutedText(tokens);
}

/**
 * The surfaces some text would fail 4.5:1 on (WCAG 1.4.3, NFR-008): body and muted text on the
 * page, cards, muted areas (which count as cards) and the sidebar, body text on the sidebar's
 * active item, error and confirmation text on the page and cards. Muted text and links are
 * derived, so in practice this fails when the body text does.
 */
export function unreadableSurfaces(tokens: Neutrals, scheme: Scheme): ("background" | "card" | "sidebar")[] {
  const { destructive, success } = ACCENT_TEXT[scheme];
  const fails = (surface: string, texts: string[]) => texts.some((text) => contrastRatio(text, surface) < TEXT_CONTRAST);
  const body = [tokens.foreground, tokens.mutedForeground];
  const all = [...body, destructive, success];
  return [
    ...(fails(tokens.background, all) ? (["background"] as const) : []),
    ...(fails(tokens.card, all) || fails(tokens.muted, body) ? (["card"] as const) : []),
    ...(fails(tokens.sidebar, body) || fails(tokens.sidebarAccent, [tokens.foreground]) ? (["sidebar"] as const) : []),
  ];
}
