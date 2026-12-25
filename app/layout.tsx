import type { Metadata } from "next";
import { headers } from "next/headers";
import { getLocale } from "next-intl/server";
import { THEME_SCRIPT, ThemeProvider } from "@/components/theme-provider";
import { getDb } from "@/db/client";
import { brandIcons } from "@/features/instance/icons";
import { getInstanceSettings } from "@/features/instance/server/service";
import { themeCss } from "@/features/instance/theme/css";
import { ROOT_NAMESPACES } from "@/lib/i18n/config";
import { I18nProvider } from "@/lib/i18n/provider";
import { frontDoorHref, frontDoorOf } from "@/lib/tenant/front-door";
import { geistMono, geistSans } from "./fonts";
import "./globals.css";

/** Title, description and icons come from the instance branding (ADM-011). */
export async function generateMetadata(): Promise<Metadata> {
  const [requestHeaders, settings] = await Promise.all([headers(), getInstanceSettings(getDb())]);
  const href = frontDoorOf(requestHeaders) ? frontDoorHref : undefined;
  return {
    title: { default: settings.appName, template: `%s · ${settings.appName}` },
    description: settings.description,
    icons: brandIcons(settings, href),
  };
}

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // CSP nonce generated per request in proxy.ts; the inline theme script must carry it.
  const [requestHeaders, settings, locale] = await Promise.all([headers(), getInstanceSettings(getDb()), getLocale()]);
  const nonce = requestHeaders.get("x-nonce") ?? undefined;
  const instanceTheme = themeCss(settings.theme, settings.radius);
  return (
    <html
      lang={locale}
      suppressHydrationWarning
      data-default-theme={settings.defaultTheme}
      // The look before any script runs (app/tokens.css); once the theme script or the provider marks the document
      // `data-theme-set`, it counts for nothing.
      data-scheme={settings.defaultTheme === "system" ? "device" : settings.defaultTheme}
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        {/* Set the theme before first paint (no flash). A plain inline script in this Server
            Component: next/script would re-render it on the client, which React warns about. */}
        <script id="theme-init" nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        {/* Instance brand colors; themeCss only ever emits validated #rrggbb values. */}
        {instanceTheme && <style id="instance-theme" nonce={nonce} dangerouslySetInnerHTML={{ __html: instanceTheme }} />}
      </head>
      <body className="flex min-h-full flex-col font-sans">
        <ThemeProvider>
          {/* The words of app/error.tsx, which stands between this layout and the groups' own providers. */}
          <I18nProvider namespaces={ROOT_NAMESPACES}>{children}</I18nProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
