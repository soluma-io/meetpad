import { SearchX } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Notice } from "@/components/notice";
import { Button } from "@/components/ui/button";
import { getDb } from "@/db/client";
import { EmbedReady } from "@/features/hosted/components/embed-ready";
import { getInstanceSettings } from "@/features/instance/server/service";
import { getSession } from "@/lib/auth/session";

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
 */
export async function NotFoundNotice({ frame }: { frame: "public" | "card" | "shell" }) {
  const [t, meta, settings, requestHeaders, signedIn] = await Promise.all([
    getTranslations("notice.notFound"),
    getTranslations("booking.meta"),
    getInstanceSettings(getDb()),
    headers(),
    frame === "shell" ? true : getSession().then(Boolean, () => false),
  ]);
  const embedded = frame === "public" && requestHeaders.get("x-meetpad-embed") === "1";
  const home = signedIn && !embedded && (
    <Button asChild size="lg">
      <Link href="/home">{t("home")}</Link>
    </Button>
  );
  return (
    <>
      {/* Only the root not-found.tsx may set metadata; inside a group the page's own title would stay, so the
          notice names the tab itself, as Next.js's own 404 did. */}
      <title>{`${meta("notFound")} · ${settings.appName}`}</title>
      <Notice
        frame={embedded ? "embed" : frame}
        icon={SearchX}
        heading={t("heading")}
        lines={signedIn ? [t("body")] : [t("body"), t("askSender")]}
        action={home || undefined}
        before={embedded ? <EmbedReady /> : undefined}
      />
    </>
  );
}
