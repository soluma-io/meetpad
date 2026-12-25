"use client";

import { TriangleAlert } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Notice, type NoticeFrame } from "@/components/notice";
import { Button } from "@/components/ui/button";
import { embedOptionsOf } from "@/lib/embed/protocol";

/**
 * What a page that fails to load shows (the error.tsx files and global-error.tsx): that something went
 * wrong, never what, and Try again, which loads the page anew. The status stays 500 (Next.js sets it
 * before the page is sent; no page streams before its data is read, see lib/navigation/app-status.test.ts).
 * It names the tab too: the failed page's own title never came. A public page opened in an embed
 * (`?embed=1`) shows it in the embed's frame and tells the embedding page that the frame is there, and
 * nothing else: no booking, no other step.
 */
export function ErrorNotice({ frame, retry }: { frame: NoticeFrame; retry: () => void }) {
  const t = useTranslations("notice.error");
  const search = useSearchParams();
  const embed = frame === "public" ? embedOptionsOf(search) : null;
  return (
    <>
      <title>{t("heading")}</title>
      <Notice
        frame={frame}
        icon={TriangleAlert}
        heading={t("heading")}
        lines={[t("body")]}
        embed={embed}
        action={
          <Button size="lg" onClick={() => retry()}>
            {t("retry")}
          </Button>
        }
      />
    </>
  );
}
