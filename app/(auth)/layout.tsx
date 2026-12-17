import { headers } from "next/headers";
import Link from "next/link";
import type { ReactNode } from "react";
import { AppTile, BrandLogo } from "@/components/brand/logo";
import { SourceFooter } from "@/components/source-footer";
import { getDb } from "@/db/client";
import { getInstanceSettings } from "@/features/instance/server/service";
import { AUTH_NAMESPACES } from "@/lib/i18n/config";
import { I18nProvider } from "@/lib/i18n/provider";
import { frontDoorOf } from "@/lib/tenant/front-door";

/**
 * Public frame for sign-in and sign-up: muted ground, one 400 px card, centred across and from the top
 * like every signed-out page (and the signed-in page), no shell. On a phone
 * the card is the page, as on every signed-out page: full width, square, down to the footer, with
 * the logo and the notice on the ground above it (docs/04-development/ui-shell.md).
 */
export default async function AuthLayout({ children }: { children: ReactNode }) {
  const { loginMessage, appName, assets } = await getInstanceSettings(getDb());
  // At the front door `/` is another site's: a plain link, which Next.js doesn't load ahead or inside the app.
  const Home = frontDoorOf(await headers()) ? "a" : Link;
  return (
    <div className="flex min-h-svh flex-1 flex-col bg-muted">
      <main className="flex flex-1 flex-col items-center gap-4 pt-6 medium:px-4 medium:py-12">
        {/* An uploaded logo replaces the built-in mark and name. */}
        {assets.logo ? (
          <BrandLogo href="/" />
        ) : (
          <Home href="/" className="flex items-center gap-2 text-sm font-semibold">
            <AppTile />
            {appName}
          </Home>
        )}
        {/* Admin-set notice (ADM-009), plain text: React escapes it. */}
        {loginMessage && (
          <p data-testid="login-message" className="max-w-sm px-4 text-center text-sm whitespace-pre-line text-muted-foreground">
            {loginMessage}
          </p>
        )}
        <div
          data-public-card
          className="w-full max-w-[400px] max-medium:flex max-medium:max-w-none max-medium:flex-1 max-medium:flex-col [&_[data-slot=card]]:rounded-xl max-medium:[&>*]:flex-1 max-medium:[&_[data-slot=card]]:flex-1 max-medium:[&_[data-slot=card]]:rounded-none max-medium:[&_[data-slot=card]]:border-x-0 max-medium:[&_[data-slot=card]]:border-b-0"
        >
          <I18nProvider namespaces={AUTH_NAMESPACES}>{children}</I18nProvider>
        </div>
      </main>
      <SourceFooter />
    </div>
  );
}
