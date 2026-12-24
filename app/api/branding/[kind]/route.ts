import { getDb } from "@/db/client";
import { assetHeaders } from "@/features/instance/assets";
import { ASSET_KINDS, type AssetKind } from "@/features/instance/defaults";
import { brandingAsset } from "@/features/instance/server/built-in-assets";
import { getAsset, getInstanceSettings } from "@/features/instance/server/service";

export const dynamic = "force-dynamic";

/** Public branding images (ADM-011): uploaded bytes from PostgreSQL, else MeetPad's built-in favicon and apple touch icon. */
export async function GET(request: Request, ctx: RouteContext<"/api/branding/[kind]">) {
  const { kind: raw } = await ctx.params;
  const kind = ASSET_KINDS.find((k) => k === raw) as AssetKind | undefined;
  if (!kind) return new Response("Not found", { status: 404 });

  const db = getDb();
  const version = new URL(request.url).searchParams.get("v");
  // Revalidation (browsers, crawlers hitting /favicon.ico) is answered from the cached settings,
  // without reading the image bytes.
  const known = (await getInstanceSettings(db)).assets[kind];
  if (known && request.headers.get("if-none-match") === `"${known.sha256}"`) {
    return new Response(null, { status: 304, headers: assetHeaders(known, version) });
  }

  const asset = await brandingAsset(kind, () => getAsset(db, kind));
  if (!asset) return new Response("Not found", { status: 404 });

  const headers = assetHeaders(asset, version);
  if (request.headers.get("if-none-match") === headers.etag) return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(asset.bytes), { headers });
}
