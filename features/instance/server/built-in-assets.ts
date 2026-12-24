import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { AssetKind } from "@/features/instance/defaults";
import { errorSummary, logger } from "@/lib/logger";

export type BrandingAsset = { bytes: Buffer; mimeType: string; sha256: string };

/**
 * The built-in images, shipped in public/brand (the standalone image copies public/). Logos have
 * none: without an uploaded logo the app draws its mark itself (components/brand/logo.tsx).
 */
const BUILT_IN: Partial<Record<AssetKind, { file: string; mimeType: string }>> = {
  favicon: { file: "default-favicon.ico", mimeType: "image/x-icon" },
  apple_icon: { file: "apple-touch-icon.png", mimeType: "image/png" },
};

const loaded = new Map<AssetKind, Promise<BrandingAsset | null>>();

/** The built-in image for `kind`, read once; null when there is none (or the file is missing). */
export function builtInAsset(kind: AssetKind): Promise<BrandingAsset | null> {
  const source = BUILT_IN[kind];
  if (!source) return Promise.resolve(null);
  let asset = loaded.get(kind);
  if (!asset) {
    asset = readFile(path.join(process.cwd(), "public/brand", source.file))
      .then((bytes) => ({ bytes, mimeType: source.mimeType, sha256: createHash("sha256").update(bytes).digest("hex") }))
      .catch((error: unknown) => {
        logger.error("branding.default_asset_missing", { kind, ...errorSummary(error) });
        loaded.delete(kind);
        return null;
      });
    loaded.set(kind, asset);
  }
  return asset;
}

/** A branding image (ADM-011): the uploaded one, else the built-in default. */
export async function brandingAsset(kind: AssetKind, uploaded: () => Promise<BrandingAsset | null>): Promise<BrandingAsset | null> {
  return (await uploaded()) ?? (await builtInAsset(kind));
}
