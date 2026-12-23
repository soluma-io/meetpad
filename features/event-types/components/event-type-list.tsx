import { useTranslations } from "next-intl";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/cn";
import type { EventTypeListRow, EventTypeStatus, ShownBadge } from "../list-view";
import type { MyTeamEventType } from "../server/list";
import { EventTypeRowMenu, EventTypeSwitch } from "./event-type-row-actions";
import { TeamEventTypeRow } from "./team-event-types";
import { WeekFigure } from "./week-figure";

/** The one table: name and link, length, where, owner, this week, on, ⋮.
 * The columns need about 60rem of list width (the main view narrows when a sheet is open), so below that each
 * row stacks: title and link, then one muted line, with the switch and ⋮ at its end.
 */
export const ROW_GRID =
  "grid items-center gap-x-3 px-2 grid-cols-[minmax(0,1fr)_auto_28px] @min-[60rem]:grid-cols-[minmax(0,1fr)_120px_160px_150px_90px_60px_28px]";

/** Every setting chip after the title is the quiet pill; the off state is the row's switch, so it gets no chip. */
function titleChips(badges: readonly ShownBadge[], off: boolean) {
  return off ? badges.filter((b) => b.id !== "off") : badges;
}

/** The link under the title: the booking page's path, or the slug alone without a username. */
function linkPath(row: EventTypeListRow): string {
  return row.url ? new URL(row.url).pathname : `/${row.slug}`;
}

/** Cells after the title: one muted line in a narrow list, ink columns in a wide one. */
const CELLS_CLASS =
  "col-span-3 row-start-2 flex min-w-0 flex-wrap gap-x-3 text-xs text-muted-foreground @min-[60rem]:contents @min-[60rem]:text-sm @min-[60rem]:text-foreground";

/** A list row: one of the host's own event types, or one from a team the host belongs to. */
type RowKey = { status: EventTypeStatus; title: string; slug: string };
export type ListRow = RowKey &
  ({ kind: "mine"; row: EventTypeListRow; first: boolean; last: boolean } | { kind: "team"; item: MyTeamEventType; week: number });

function MineRow({
  row,
  first,
  last,
  canEmbed,
}: {
  row: EventTypeListRow;
  first: boolean;
  last: boolean;
  canEmbed: boolean;
}) {
  const off = row.status === "off";
  const t = useTranslations("eventTypes.list");
  return (
    <li className={cn(ROW_GRID, "min-h-14 gap-y-1 border-b border-border py-2 @min-[60rem]:gap-y-0")}>
      <div className="flex min-w-0 flex-col gap-0.5 @max-[60rem]:col-start-1 @max-[60rem]:row-start-1">
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Link
            href={`/event-types/${row.id}`}
            className={cn("min-w-0 text-sm font-medium break-words hover:underline", off && "text-muted-foreground")}
          >
            {row.title}
          </Link>
          {titleChips(row.badges, off).map((b) => (
            <Badge key={b.id} variant="chip">
              {b.label}
            </Badge>
          ))}
        </span>
        <span title={linkPath(row)} className="truncate text-xs text-muted-foreground">{linkPath(row)}</span>
      </div>
      <div className={CELLS_CLASS}>
        <span className="tabular-nums">{row.durations}</span>
        <span className="min-w-0 break-words">{row.location}</span>
        <span className="min-w-0 break-words">{t("you")}</span>
        <WeekFigure active={row.status === "active"} value={row.week.value} label={row.week.label} />
      </div>
      <div className="@max-[60rem]:col-start-2 @max-[60rem]:row-start-1 @max-[60rem]:self-start">
        <EventTypeSwitch id={row.id} title={row.title} enabled={!off} />
      </div>
      <div className="@max-[60rem]:col-start-3 @max-[60rem]:row-start-1 @max-[60rem]:self-start">
        <EventTypeRowMenu id={row.id} title={row.title} url={row.url} canEmbed={canEmbed} first={first} last={last} lockedBy={row.lockedBy ?? null} />
      </div>
    </li>
  );
}

/** The host's event types and their teams' in one bare table (the view row filters it). */
export function EventTypeList({ rows, canEmbed, origin }: { rows: ListRow[]; canEmbed: boolean; origin: string }) {
  const t = useTranslations("eventTypes.list");
  return (
    <section aria-label={t("sectionLabel")} className="@container">
      <div
        aria-hidden
        data-list-head
        className={cn(
          ROW_GRID,
          "hidden h-8 border-b border-border text-xs font-medium text-muted-foreground @min-[60rem]:grid",
        )}
      >
        <span>{t("colName")}</span>
        <span>{t("colLength")}</span>
        <span>{t("colWhere")}</span>
        <span>{t("colOwner")}</span>
        <span>{t("colWeek")}</span>
        <span>{t("colOn")}</span>
        <span />
      </div>
      {rows.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{t("noMatch")}</p>
      ) : (
        <ul>
          {rows.map((r) =>
            r.kind === "mine" ? (
              <MineRow key={r.row.id} row={r.row} first={r.first} last={r.last} canEmbed={canEmbed} />
            ) : (
              <TeamEventTypeRow
                key={r.item.id}
                item={r.item}
                status={r.status}
                week={r.week}
                origin={origin}
                cellsClassName={CELLS_CLASS}
                className={cn(
                  ROW_GRID,
                  "min-h-14 gap-y-1 border-b border-border py-2 @min-[60rem]:gap-y-0",
                )}
              />
            ),
          )}
        </ul>
      )}
    </section>
  );
}
