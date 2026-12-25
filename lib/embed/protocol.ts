/**
 * Embed postMessage protocol, version 1 (EMB-003). Messages from the booking iframe to the
 * host page look like `{ source: "meetpad", version: 1, type, data }`. The loader script
 * (public/embed.js) only accepts messages whose origin is this instance's origin.
 *
 * The frame says `source: "meetpad"` when its URL asks for it with `embedSource=meetpad`, as the
 * loader and the embed builder's iframe code do. A frame without that parameter keeps the source
 * protocol v1 started with, "opencalendar": host pages written before the rename listen to the
 * frame directly and check it (docs/03-architecture/embeds.md). The loader accepts both.
 */
import type { BookingLayout } from "@/features/embed/target";
import { parseLayout } from "./booking-link";

export const EMBED_SOURCE = "meetpad";
/** The source of frames whose URL has no `embedSource=meetpad` (pages written before the rename). */
export const LEGACY_EMBED_SOURCE = "opencalendar";
/** The query parameter that asks the frame for the MeetPad source. */
export const EMBED_SOURCE_PARAM = "embedSource";
export type EmbedSource = typeof EMBED_SOURCE | typeof LEGACY_EMBED_SOURCE;
export const EMBED_VERSION = 1;

/** The source a frame whose query string is `search` posts its messages with. */
export const embedSourceFor = (search: string): EmbedSource =>
  new URLSearchParams(search).get(EMBED_SOURCE_PARAM) === EMBED_SOURCE ? EMBED_SOURCE : LEGACY_EMBED_SOURCE;

export const EMBED_EVENTS = ["ready", "dateSelected", "slotSelected", "bookingSuccessful", "bookingFailed", "dimensionsChanged"] as const;
export type EmbedEvent = (typeof EMBED_EVENTS)[number];

export type EmbedMessage = { source: EmbedSource; version: typeof EMBED_VERSION; type: EmbedEvent; data: Record<string, unknown> };

/** Query parameters the booking page understands in embed mode (EMB-004); a routing form passes them on. */
export const EMBED_PARAMS = ["embed", "theme", "brand", "hideDetails", "layout", EMBED_SOURCE_PARAM] as const;
export type EmbedOptions = { theme: "light" | "dark" | "auto"; brand: string | null; hideDetails: boolean; layout: BookingLayout };

export function parseEmbedOptions(params: Record<string, string | string[] | undefined>): EmbedOptions | null {
  const one = (k: string) => (Array.isArray(params[k]) ? params[k]?.[0] : params[k]) as string | undefined;
  if (one("embed") !== "1") return null;
  const theme = one("theme");
  const brand = one("brand");
  return {
    theme: theme === "light" || theme === "dark" ? theme : "auto",
    // Only plain hex colors: the value ends up in a style attribute.
    brand: brand && /^#?[0-9a-f]{6}$/i.test(brand) ? `#${brand.replace(/^#/, "")}` : null,
    hideDetails: one("hideDetails") === "1",
    layout: parseLayout(one("layout")) ?? "month",
  };
}

/** The embed options of a query string (`?embed=1&theme=dark…`), or null outside an embed. */
export const embedOptionsOf = (search: string | URLSearchParams): EmbedOptions | null =>
  parseEmbedOptions(Object.fromEntries(new URLSearchParams(search)));
