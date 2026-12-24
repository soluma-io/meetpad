import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "./defaults";
import { brandIcons } from "./icons";

const uploaded = (c: string) => ({ sha256: c.repeat(64), mimeType: "image/png" });

describe("brandIcons", () => {
  it("offers MeetPad's favicon (ICO and SVG) and home screen icon when none is uploaded", () => {
    expect(brandIcons(DEFAULT_SETTINGS)).toEqual({
      icon: [
        { url: "/api/branding/favicon", sizes: "32x32" },
        { url: "/brand/favicon.svg", type: "image/svg+xml" },
      ],
      apple: "/api/branding/apple_icon",
    });
  });

  it("uses only the uploaded favicon and home screen icon", () => {
    const settings = { ...DEFAULT_SETTINGS, assets: { favicon: uploaded("a"), apple_icon: uploaded("b") } };
    expect(brandIcons(settings)).toEqual({
      icon: `/api/branding/favicon?v=${"a".repeat(16)}`,
      apple: `/api/branding/apple_icon?v=${"b".repeat(16)}`,
    });
  });

  it("asks for every icon through the front door there", () => {
    const icons = brandIcons(DEFAULT_SETTINGS, (path) => `/start${path}`);
    expect(icons).toEqual({
      icon: [
        { url: "/start/api/branding/favicon", sizes: "32x32" },
        { url: "/start/brand/favicon.svg", type: "image/svg+xml" },
      ],
      apple: "/start/api/branding/apple_icon",
    });
  });
});
