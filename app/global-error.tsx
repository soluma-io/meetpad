"use client";

import { NextIntlClientProvider } from "next-intl";
import { useSyncExternalStore } from "react";
import { ErrorNotice } from "@/components/error-notice";
import { ThemeProvider } from "@/components/theme-provider";
import { FALLBACK_LOCALE, type Locale } from "@/lib/i18n/config";
import { matchLocale } from "@/lib/i18n/resolve";
import deNotice from "@/messages/de/notice.json";
import enNotice from "@/messages/en/notice.json";
import { geistMono, geistSans } from "./fonts";
import "./globals.css";

const WORDS: Record<Locale, typeof enNotice> = { en: enNotice, de: deNotice };

/** The browser's first language that the app speaks: this page has no request, session or settings to ask. */
function browserLocale(): Locale {
  for (const tag of navigator.languages ?? [navigator.language]) {
    const locale = matchLocale(tag);
    if (locale) return locale;
  }
  return FALLBACK_LOCALE;
}

const noChange = () => () => {};

/**
 * The outermost error: the root layout itself failed (its settings could not be read, say), so this
 * page brings its own document, typefaces and styles, and the light or dark look once the browser runs
 * it. The same notice as every other error page; its words in the browser's language (English until
 * the browser is asked). Next.js answers 500.
 */
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  const locale = useSyncExternalStore(noChange, browserLocale, () => FALLBACK_LOCALE);
  return (
    <html
      lang={locale}
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col font-sans">
        <ThemeProvider>
          <NextIntlClientProvider locale={locale} timeZone="UTC" messages={{ notice: WORDS[locale] }}>
            <ErrorNotice frame="public" retry={retry} />
          </NextIntlClientProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
