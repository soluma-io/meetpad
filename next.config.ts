import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { MOVED_PATHS } from "./lib/navigation/moved-paths";
import { FRONT_DOOR_PATH } from "./lib/tenant/front-door-path";

const withNextIntl = createNextIntlPlugin("./lib/i18n/request.ts");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  // Single self-contained server for the Docker image (docs/03-architecture/self-hosting.md).
  output: "standalone",
  poweredByHeader: false,
  // Scripts, styles and fonts load from /start/_next/static on every host, so the front door works
  // next to another site that has its own /_next (lib/tenant/front-door-path.ts). Both paths serve them.
  assetPrefix: FRONT_DOOR_PATH,
  turbopack: { root: process.cwd() },
  serverExternalPackages: ["pg-boss", "pg", "nodemailer"],
  // Branding uploads (ADM-011) go through Server Actions: logos up to 1 MB plus multipart overhead.
  // authInterrupts: forbidden() answers 403 for a suspended organization's notice (app/(site)/organization_unavailable).
  experimental: { serverActions: { bodySizeLimit: "2mb" }, authInterrupts: true },
  // Browsers and crawlers still ask for /favicon.ico directly; serve the instance's favicon.
  async rewrites() {
    return [{ source: "/favicon.ico", destination: "/api/branding/favicon" }];
  },
  // Old addresses keep working (bookmarks, links in sent emails): lib/navigation/moved-paths.ts.
  async redirects() {
    return MOVED_PATHS;
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // X-Frame-Options cannot express an allow-list, so embed responses (?embed=1) rely on the
      // CSP frame-ancestors set per request in proxy.ts (EMB-005); everything else also gets DENY.
      { source: "/:path*", missing: [{ type: "query", key: "embed", value: "1" }], headers: [{ key: "X-Frame-Options", value: "DENY" }] },
    ];
  },
};

export default withNextIntl(nextConfig);
