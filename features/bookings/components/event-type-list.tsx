import { ChevronRight } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { durationsOf, type EventTypeView } from "@/features/event-types/server/service";
import { formatDuration } from "@/lib/format";
import { withLangParam } from "@/lib/i18n/links";
import { markdownToText } from "@/lib/markdown";

type Props = {
  heading: string;
  logoUrl?: string | null;
  basePath: string;
  eventTypes: EventTypeView[];
  /** `?lang=` of the page URL, kept on the links to the event pages. */
  lang?: string;
  /** Shown at the top of the card: a person's away notice (AVL-009), as on their booking pages. */
  notice?: ReactNode;
};

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");

/** The public list of bookable event types of a person, team or group (BKG-001, TEAM-001): one centred 640 px card on the muted ground. */
export async function EventTypeList({ heading, logoUrl, basePath, eventTypes, lang, notice }: Props) {
  const t = await getTranslations("booking");
  const locale = await getLocale();
  return (
    <main className="flex flex-1 flex-col items-center bg-muted medium:px-4 medium:py-12">
      <div data-public-card className="w-full max-w-[640px] rounded-xl border border-border bg-card max-medium:flex-1 max-medium:rounded-none max-medium:border-x-0">
        {notice && <div className="overflow-clip rounded-t-xl max-medium:rounded-none">{notice}</div>}
        <header className="flex flex-col items-center gap-2 p-6 text-center">
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- external logo URL, no optimizer config
            <img src={logoUrl} alt={""} className="size-12 rounded-full object-cover" referrerPolicy="no-referrer" />
          ) : (
            <span aria-hidden className="flex size-12 items-center justify-center rounded-full bg-tile font-semibold text-mark">
              {initials(heading)}
            </span>
          )}
          <h1 data-type-exception className="text-xl font-semibold">
            {heading}
          </h1>
        </header>
        <p className="border-b border-border px-4 pb-2 font-semibold">{t("profile.pickType")}</p>
        {eventTypes.length === 0 ? (
          <p className="p-6 text-center text-muted-foreground">{t("profile.empty")}</p>
        ) : (
          <ul>
            {eventTypes.map((et) => (
              <li key={et.id} className="border-b border-border last:border-b-0">
                <Link
                  href={withLangParam(`${basePath}/${et.slug}`, lang)}
                  className="grid min-h-16 grid-cols-[minmax(0,1fr)_auto_16px] items-center gap-3 px-4 py-2 hover:bg-muted/60"
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium">{et.title}</span>
                    {et.description && <span className="line-clamp-2 text-muted-foreground">{markdownToText(et.description)}</span>}
                  </span>
                  <span className="text-muted-foreground">{durationsOf(et).map((d) => formatDuration(d, locale)).join(" / ")}</span>
                  <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
