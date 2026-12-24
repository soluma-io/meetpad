"use client";

import { Copy, Trash2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { usePathname, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { SectionAdd } from "@/components/config-page";
import { RowMenu } from "@/components/overflow-menu";
import { Badge } from "@/components/ui/badge";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { formatDay } from "@/lib/format";
import { deletePrivateLinkAction } from "../server/extras-actions";
import { PrivateLinkSheet } from "./private-link-sheet";

export type PrivateLinkItem = {
  id: string;
  url: string;
  status: "active" | "used" | "expired";
  /** Dates as YYYY-MM-DD. */
  expires: string | null;
  used: string | null;
};

const STATUS_KEY = { active: "statusActive", used: "statusUsed", expired: "statusExpired" } as const;

/** The link's code (its `link` parameter), shown in place of the whole address. */
const codeOf = (url: string) => new URL(url).searchParams.get("link") ?? url;

/** Single-use links for this event type (EVT-015): a list, and "New link" opens the sheet (`?link=new`). */
export function PrivateLinksPanel({
  eventTypeId,
  links,
  linkOnly,
}: {
  eventTypeId: string;
  links: PrivateLinkItem[];
  linkOnly: boolean;
}) {
  const [deleting, startDelete] = useTransition();
  const t = useTranslations("eventTypes.privateLinks");
  const locale = useLocale();
  const day = (date: string) => formatDay(date, locale);
  /**
   * "Expires Thu, Dec 31, 2026, unused", "Used Mon, Sep 28, 2026": the row's quiet line, its day as the
   * sheet's picker writes it. Without a day it would only repeat the badge, so there is none.
   */
  const describe = (l: PrivateLinkItem): string | null => {
    if (l.status === "used") return l.used ? t("lineUsedOn", { date: day(l.used) }) : null;
    if (l.status === "expired") return l.expires ? t("lineExpiredOn", { date: day(l.expires) }) : null;
    return l.expires ? t("lineExpires", { date: day(l.expires) }) : t("lineNever");
  };
  const pathname = usePathname();
  const search = useSearchParams();
  const closeParams = new URLSearchParams(search);
  closeParams.delete("link");
  const closeHref = closeParams.size ? `${pathname}?${closeParams}` : pathname;
  const openParams = new URLSearchParams(search);
  openParams.set("link", "new");

  return (
    <section aria-labelledby="links-title" className="flex flex-col gap-2">
      {/* The section's add button ends its heading's line (docs/04-development/ui-shell.md). */}
      <div data-section-head className="flex min-w-0 items-center justify-between gap-3">
        <h2 id="links-title" className="text-sm font-semibold">
          {t("heading")}
        </h2>
        <SectionAdd href={`${pathname}?${openParams}`} label={t("newLink")} scroll={false} />
      </div>
      <p className="text-sm text-muted-foreground">
        {t("intro")} {linkOnly ? t("introOnly") : t("introHint")}
      </p>
      {links.length > 0 && (
        <ul className="flex flex-col">
          {links.map((l) => {
            const line = describe(l);
            return (
              <li key={l.id} className="flex min-h-14 items-center gap-3 border-b border-border px-2">
                <div className="flex min-w-0 flex-1 flex-col py-2">
                  <code className="truncate text-sm">{codeOf(l.url)}</code>
                  {line && <span className="text-xs text-muted-foreground">{line}</span>}
                </div>
                <Badge variant="chip">{t(STATUS_KEY[l.status])}</Badge>
                <RowMenu label={t("rowLabel", { code: codeOf(l.url).slice(0, 6) })}>
                  {l.status === "active" && (
                    <DropdownMenuItem onSelect={() => void navigator.clipboard.writeText(l.url)}>
                      <Copy aria-hidden />
                      {t("copyLink")}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    variant="destructive"
                    disabled={deleting}
                    onSelect={() => startDelete(() => deletePrivateLinkAction(eventTypeId, l.id))}
                  >
                    <Trash2 aria-hidden />
                    {t("delete")}
                  </DropdownMenuItem>
                </RowMenu>
              </li>
            );
          })}
        </ul>
      )}
      {search.get("link") === "new" && <PrivateLinkSheet eventTypeId={eventTypeId} closeHref={closeHref} />}
    </section>
  );
}
