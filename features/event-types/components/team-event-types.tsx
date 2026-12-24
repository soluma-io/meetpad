"use client";

import { Copy, ExternalLink, Pencil } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { RowMenu } from "@/components/overflow-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { minutesText } from "@/features/dashboard/overview";
import { toggleTeamEventTypeAction } from "@/features/teams/server/actions";
import { cn } from "@/lib/cn";
import { type EventTypeStatus, type ListText, locationLabel, teamAccess, teamLinkPath, weekSummary } from "../list-view";
import type { MyTeamEventType } from "../server/list";
import { WeekFigure } from "./week-figure";

const KIND = {
  collective: "teamCollective",
  round_robin: "teamRoundRobin",
  managed: "teamManaged",
} as const satisfies Record<MyTeamEventType["schedulingType"], string>;

/**
 * The on switch of a team's event type, for those who run the team. It flips at once; the list then
 * reloads so the status tabs count it in its new place, and a refused change flips back.
 */
function TeamEventTypeSwitch({ item }: { item: MyTeamEventType }) {
  const t = useTranslations("eventTypes.rowActions");
  const router = useRouter();
  const [on, setOn] = useState(item.enabled);
  const [pending, startTransition] = useTransition();
  return (
    <span className="flex h-7 items-center">
      <Switch
        checked={on}
        disabled={pending}
        aria-label={t("switchLabel", { title: item.title })}
        onCheckedChange={(checked) => {
          setOn(checked);
          startTransition(async () => {
            const state = await toggleTeamEventTypeAction(item.teamId, item.id, checked);
            if (state.status === "error") setOn(!checked);
            router.refresh();
          });
        }}
      />
    </span>
  );
}

export type TeamRowAction = { kind: "copy"; url: string } | { kind: "preview"; href: string } | { kind: "edit"; href: string };

/**
 * What a team event type's ⋮ offers: everyone who sees the row copies its booking page's link and opens the page (a
 * managed template has no page of its own: each member's copy has one); those who run the team also edit it.
 */
export function teamRowActions(item: MyTeamEventType, origin: string): TeamRowAction[] {
  const actions: TeamRowAction[] = [];
  const path = teamLinkPath(item);
  if (path) {
    actions.push({ kind: "copy", url: `${origin}${path}` }, { kind: "preview", href: path });
  }
  if (teamAccess(item) === "manage") actions.push({ kind: "edit", href: `/teams/${item.teamId}/event-types/${item.id}` });
  return actions;
}

/**
 * A team's event type as a row of the one table: the owner column names the team and how it schedules.
 * The link, Where and This week read as on the person's own rows. Admins and the team's managers get
 * the switch and Edit in the ⋮, and the title opens the team's editor. A team member who only hosts it sees
 * the row read only: plain title, its state as a word, and a ⋮ that copies or opens its booking page.
 */
export function TeamEventTypeRow({
  item,
  status,
  week,
  origin,
  className,
  cellsClassName,
}: {
  item: MyTeamEventType;
  status: EventTypeStatus;
  /** This week's bookings: all of them for those who run the team, a host's own otherwise. */
  week: number;
  /** The app's address, for the link the ⋮ copies. */
  origin: string;
  className: string;
  /** The list's class for the cells after the title. */
  cellsClassName: string;
}) {
  const t = useTranslations("eventTypes.list");
  const ta = useTranslations("eventTypes.rowActions");
  const locale = useLocale();
  const say = (text: ListText) => ("text" in text ? text.text : t(text.key, text.values));
  const manage = teamAccess(item) === "manage";
  const href = `/teams/${item.teamId}/event-types/${item.id}`;
  const off = status === "off";
  const place = locationLabel(item.locations);
  const summary = weekSummary(status, week);
  const path = teamLinkPath(item);
  const titleClass = cn("min-w-0 text-sm font-medium break-words", off && "text-muted-foreground");
  return (
    <li className={className}>
      <div className="flex min-w-0 flex-col gap-0.5 @max-[60rem]:col-start-1 @max-[60rem]:row-start-1">
        {manage ? (
          <Link href={href} className={cn(titleClass, "hover:underline")}>
            {item.title}
          </Link>
        ) : (
          <span className={titleClass}>{item.title}</span>
        )}
        <span className="flex min-w-0 flex-wrap gap-x-2 text-xs text-muted-foreground">
          {/* A managed template has no booking page of its own: each assigned member's copy has one. */}
          {path ? <span title={path} className="min-w-0 truncate">{path}</span> : <span>{t("teamNoPage")}</span>}
          {item.isHost && <span>{t("teamYouHost")}</span>}
        </span>
      </div>
      <div className={cellsClassName}>
        <span className="tabular-nums">{minutesText(item.durationMinutes, locale)}</span>
        <span className="min-w-0 break-words">{place.more ? `${say(place.main)} +${place.more}` : say(place.main)}</span>
        <span className="min-w-0 break-words">
          {t("teamOwner", { team: item.teamName, kind: t(KIND[item.schedulingType]) })}
        </span>
        <WeekFigure active={status === "active"} value={summary.value} label={say(summary.label)} />
      </div>
      {/* On a phone the switch, or the read-only word, sits on the title's line as on the person's own rows. */}
      <div className="@max-[60rem]:col-start-2 @max-[60rem]:row-start-1 @max-[60rem]:self-start">
        {manage ? (
          <TeamEventTypeSwitch key={String(item.enabled)} item={item} />
        ) : (
          <span data-row-state className="flex h-7 items-center text-sm text-muted-foreground">{off ? t("teamOff") : t("teamOn")}</span>
        )}
      </div>
      <div className="@max-[60rem]:col-start-3 @max-[60rem]:row-start-1 @max-[60rem]:self-start">
        <RowMenu label={item.title}>
          {teamRowActions(item, origin).map((action) =>
            action.kind === "copy" ? (
              <DropdownMenuItem
                key="copy"
                onSelect={async () => {
                  try {
                    await navigator.clipboard.writeText(action.url);
                  } catch {
                    // Clipboard access denied (insecure context or permissions): nothing to confirm.
                  }
                }}
              >
                <Copy aria-hidden />
                {ta("copyLink")}
              </DropdownMenuItem>
            ) : action.kind === "preview" ? (
              <DropdownMenuItem key="preview" asChild>
                <a href={action.href} target="_blank" rel="noopener">
                  <ExternalLink aria-hidden />
                  {t("previewPage")}
                </a>
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem key="edit" asChild>
                <Link href={action.href}>
                  <Pencil aria-hidden />
                  {t("teamEdit")}
                </Link>
              </DropdownMenuItem>
            ),
          )}
        </RowMenu>
      </div>
    </li>
  );
}
