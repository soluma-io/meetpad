import Link from "next/link";
import { useId } from "react";
import { getDb } from "@/db/client";
import { assetUrl } from "@/features/instance/defaults";
import { getInstanceSettings } from "@/features/instance/server/service";
import { cn } from "@/lib/cn";

/**
 * Uploaded logos are expected cropped tight to the artwork, with the page adding the space around
 * them. They fit a box as tall as the built-in mark (30px) and at most 128px wide: a square mark
 * gets the full height, while a long wordmark (6:1, say) comes out about 20px tall instead of
 * filling the header row.
 */
const LOGO_FIT = "h-auto max-h-[30px] w-auto max-w-32 object-contain";

/** The Sunrise, left to right across the 24 grid (MeetPad's design kit, `artwork/logo/mark.svg`). */
const SUNRISE = [
  ["0", "var(--sunrise-1)"],
  ["0.36", "var(--sunrise-2)"],
  ["0.7", "var(--sunrise-3)"],
  ["1", "var(--sunrise-4)"],
] as const;

/** MeetPad's linked rings on the 24 grid, stroke 2 (the same lines as the design kit's mark). */
const RINGS = ["M9.183 6.117a6 6 0 1 0 4.511 3.986", "M14.813 17.883a6 6 0 1 0 -4.496 -3.954"];

/** Tile and glyph per size: a 16 px glyph on a 24 px tile, corners a quarter of the tile. */
const TILE_SIZES = {
  24: { tile: "size-6", glyph: "size-4" },
  30: { tile: "size-[30px]", glyph: "size-5" },
} as const;

/**
 * The built-in app mark: MeetPad's linked rings in the Sunrise on the theme's tile (ink in light,
 * ivory in dark). Each mark has its own gradient id, so several on one page don't share one.
 */
export function AppTile({ className, size = 24 }: { className?: string; size?: keyof typeof TILE_SIZES }) {
  const gradient = `meetpad-sunrise-${useId().replace(/[^\w-]/g, "")}`;
  const { tile, glyph } = TILE_SIZES[size];
  return (
    <span aria-hidden className={cn("flex shrink-0 items-center justify-center rounded-[25%] bg-tile", tile, className)}>
      <svg viewBox="0 0 24 24" className={glyph} fill="none" stroke={`url(#${gradient})`} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <defs>
          <linearGradient id={gradient} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="24" y2="0">
            {SUNRISE.map(([offset, color]) => (
              <stop key={offset} offset={offset} style={{ stopColor: color }} />
            ))}
          </linearGradient>
        </defs>
        {RINGS.map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
    </span>
  );
}

/**
 * The instance logo (ADM-011): the uploaded image (with its dark-mode variant when there is
 * one), else the built-in mark next to the app name.
 */
export async function BrandLogo({ href, className }: { href: string; className?: string }) {
  const settings = await getInstanceSettings(getDb());
  const { logo, logo_dark: logoDark } = settings.assets;
  return (
    <Link href={href} className={cn("flex items-center gap-2.5 rounded-md text-[15px] font-semibold tracking-[-0.01em]", className)}>
      {logo ? (
        // The row stays 30px tall whatever the image's proportions (and before it has loaded).
        <span className="flex h-[30px] items-center">
          {/* eslint-disable-next-line @next/next/no-img-element -- served from our own route, any size/format */}
          <img src={assetUrl(settings, "logo")} alt={settings.appName} className={cn(LOGO_FIT, logoDark && "dark:hidden")} />
          {logoDark && (
            // eslint-disable-next-line @next/next/no-img-element -- see above
            <img src={assetUrl(settings, "logo_dark")} alt={settings.appName} className={cn(LOGO_FIT, "hidden dark:block")} />
          )}
        </span>
      ) : (
        <>
          <AppTile size={30} />
          {settings.appName}
        </>
      )}
    </Link>
  );
}
