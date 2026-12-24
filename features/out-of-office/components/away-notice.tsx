import { CalendarOff } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { formatDate, localDateOf } from "@/lib/availability/tz";
import { withLangParam } from "@/lib/i18n/links";
import { formatDays } from "../days";
import type { Forward } from "../server/forward";

/**
 * The booking page's notice while its host is away (AVL-009): until which day, and the teammate they named, linked.
 * Only what `forwardFor` gives: never the reason or the note, which may be private. The times below stay
 * bookable as they are; the days away already have none.
 */
export async function AwayNotice({ hostName, notice, timeZone, lang }: { hostName: string; notice: Forward; timeZone: string; lang?: string }) {
  const [t, locale] = await Promise.all([getTranslations("booking.away"), getLocale()]);
  // The entry ends at the start of the day after its last one, in the host's time zone.
  const last = formatDate(localDateOf(notice.until - 1, timeZone));
  return (
    <div data-away-notice="" className="flex items-start gap-2.5 border-b border-border bg-muted/50 px-5 py-3 text-sm max-medium:px-4">
      <CalendarOff className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <p className="min-w-0 break-words">
        {t("until", { name: hostName, day: formatDays(last, last, locale) })}
        {notice.to && (
          <>
            {" "}
            <Link href={withLangParam(notice.to.href, lang)} className="font-medium underline underline-offset-4 hover:text-foreground pointer-coarse:inline-block pointer-coarse:py-1">
              {t("bookWith", { name: notice.to.name })}
            </Link>
          </>
        )}
      </p>
    </div>
  );
}
