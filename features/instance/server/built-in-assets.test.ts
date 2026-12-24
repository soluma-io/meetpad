import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { brandingAsset, builtInAsset } from "./built-in-assets";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** MeetPad's own files, as the design kit lists them (artwork.json). */
const MEETPAD_FAVICON_ICO = "e31ccb47cfb2ebcca3f7edb45cc043d79afe2b78d235af8e3cef254cc8440446";
const MEETPAD_APPLE_TOUCH_ICON = "03abbb46e2b5f3f7b1183daae764129744b94b8c5d2183a520d9fac00f5bbbc8";

describe("built-in branding images", () => {
  it("serves MeetPad's favicon and apple touch icon when none is uploaded", async () => {
    const favicon = await brandingAsset("favicon", async () => null);
    expect(favicon).toMatchObject({ mimeType: "image/x-icon", sha256: MEETPAD_FAVICON_ICO });
    expect(sha256(favicon!.bytes)).toBe(MEETPAD_FAVICON_ICO);

    const apple = await brandingAsset("apple_icon", async () => null);
    expect(apple).toMatchObject({ mimeType: "image/png", sha256: MEETPAD_APPLE_TOUCH_ICON });
    expect(sha256(apple!.bytes)).toBe(MEETPAD_APPLE_TOUCH_ICON);
  });

  it("serves the upload when there is one", async () => {
    const uploaded = { bytes: Buffer.from("png"), mimeType: "image/png", sha256: "b".repeat(64) };
    expect(await brandingAsset("favicon", async () => uploaded)).toBe(uploaded);
    expect(await brandingAsset("apple_icon", async () => uploaded)).toBe(uploaded);
  });

  it("has no built-in logo: the app draws its mark itself", async () => {
    expect(await builtInAsset("logo")).toBeNull();
    expect(await brandingAsset("logo_dark", async () => null)).toBeNull();
  });
});
