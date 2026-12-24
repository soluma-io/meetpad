import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type ResolvedSettings } from "@/features/instance/defaults";

const { current } = vi.hoisted(() => ({ current: { settings: null as ResolvedSettings | null } }));
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/features/instance/server/service", () => ({ getInstanceSettings: async () => current.settings }));

const { AppTile, BrandLogo } = await import("./logo");

/** MeetPad's linked rings, on the 24 grid (the design kit's mark). */
const RINGS = ["M9.183 6.117a6 6 0 1 0 4.511 3.986", "M14.813 17.883a6 6 0 1 0 -4.496 -3.954"];

const gradientIds = (html: string) => [...html.matchAll(/<linearGradient id="([^"]+)"/g)].map((m) => m[1]);

describe("AppTile", () => {
  it("draws MeetPad's rings in the Sunrise on the theme's tile, not a calendar", () => {
    const html = renderToStaticMarkup(<AppTile />);
    for (const d of RINGS) expect(html).toContain(`d="${d}"`);
    expect(html).not.toMatch(/lucide-calendar/);
    expect(html).toContain("bg-tile");
    expect(html).toContain('aria-hidden="true"');
    for (const color of ["var(--sunrise-1)", "var(--sunrise-2)", "var(--sunrise-3)", "var(--sunrise-4)"]) expect(html).toContain(color);
    const [id] = gradientIds(html);
    expect(html).toContain(`stroke="url(#${id})"`);
  });

  it("gives every mark on a page its own gradient", () => {
    const html = renderToStaticMarkup(
      <>
        <AppTile />
        <AppTile size={30} />
      </>,
    );
    const ids = gradientIds(html);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(html).toContain(`stroke="url(#${id})"`);
  });
});

describe("BrandLogo", () => {
  it("draws the MeetPad mark next to the app name when no logo is uploaded", async () => {
    current.settings = { ...DEFAULT_SETTINGS, appName: "Acme Meet" };
    const html = renderToStaticMarkup(await BrandLogo({ href: "/" }));
    for (const d of RINGS) expect(html).toContain(`d="${d}"`);
    expect(html).not.toMatch(/lucide-calendar/);
    expect(html).toContain("size-[30px]");
    expect(html).toContain("Acme Meet");
  });

  it("shows the uploaded logo instead of the mark", async () => {
    current.settings = { ...DEFAULT_SETTINGS, assets: { logo: { sha256: "a".repeat(64), mimeType: "image/png" } } };
    const html = renderToStaticMarkup(await BrandLogo({ href: "/" }));
    expect(html).toContain(`src="/api/branding/logo?v=${"a".repeat(16)}"`);
    expect(html).not.toContain(RINGS[0]);
  });
});
