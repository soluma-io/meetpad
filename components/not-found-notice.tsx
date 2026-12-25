import { SearchX } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Notice } from "@/components/notice";
import { Button } from "@/components/ui/button";
import { getDb } from "@/db/client";
import { REQUEST_PATH_HEADER } from "@/features/account/two-factor-policy";
import { getInstanceSettings } from "@/features/instance/server/service";
import { getSession } from "@/lib/auth/session";
import { embedOptionsOf } from "@/lib/embed/protocol";

/** The tab's title of every "nothing here" page: the one the booking pages give a page that is not there. */
export async function notFoundMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("booking.meta"))("notFound") };
}

/**
 * What every address with nothing at it shows: one that never existed, one removed, and one that exists
 * but is not this person's to see read the same, so the page tells nothing about which (and the status is
 * 404 in each case). It says what happened and one way on: a guest is asked for a new link, since a
 * sign-in is not for them; a person signed in goes Home. `frame` is the layout around it (Notice); inside
 * an embed the public frame becomes the embed's, which tells the embedding page it is there.
 *
 * `titled`: whether the notice names the tab itself; the root not-found.tsx names it with its metadata.
 */
export async function NotFoundNotice({ frame, titled = true }: { frame: "public" | "card" | "shell"; titled?: boolean }) {
  const [t, meta, settings, requestHeaders, signedIn] = await Promise.all([
    getTranslations("notice.notFound"),
    getTranslations("booking.meta"),
    getInstanceSettings(getDb()),
    headers(),
    frame === "shell" ? true : getSession().then(Boolean, () => false),
  ]);
  const embedded = frame === "public" && requestHeaders.get("x-meetpad-embed") === "1";
  // The embed's theme and brand colour from the address asked for (proxy.ts); the page itself gets no query here.
  const asked = new URL(requestHeaders.get(REQUEST_PATH_HEADER) ?? "/?embed=1", "http://localhost");
  const embed = embedded ? (embedOptionsOf(asked.searchParams) ?? embedOptionsOf("embed=1")) : null;
  const home = signedIn && !embedded && (
    <Button asChild size="lg">
      <Link href="/home">{t("home")}</Link>
    </Button>
  );
  return (
    <>
      {/* Only the root not-found.tsx may set metadata; inside a group the page's own title would stay, so the
          notice names the tab itself, as Next.js's own 404 did. */}
      {titled && <title>{`${meta("notFound")} · ${settings.appName}`}</title>}
      <Notice
        frame={frame}
        icon={SearchX}
        heading={t("heading")}
        lines={signedIn ? [t("body")] : [t("body"), t("askSender")]}
        action={home || undefined}
        embed={embed}
      />
    </>
  );
}
