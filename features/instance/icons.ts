import type { Metadata } from "next";
import { assetUrl, type ResolvedSettings } from "./defaults";

/**
 * The page's icons (ADM-011): an uploaded favicon or home screen icon wins. Without an uploaded
 * favicon the browser gets MeetPad's two: the ICO from the branding route, and the SVG, whose
 * tile turns ivory in a dark browser theme. The home screen icon is always there (the branding
 * route serves MeetPad's when none is uploaded). `href` makes each address one the page can ask
 * for (at the front door, under its path).
 */
export function brandIcons(settings: Pick<ResolvedSettings, "assets">, href: (path: string) => string = (path) => path): NonNullable<Metadata["icons"]> {
  const favicon = href(assetUrl(settings, "favicon"));
  return {
    icon: settings.assets.favicon
      ? favicon
      : [
          { url: favicon, sizes: "32x32" },
          { url: href("/brand/favicon.svg"), type: "image/svg+xml" },
        ],
    apple: href(assetUrl(settings, "apple_icon")),
  };
}
