import { ChevronRight, Search } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * A configuration list (design-kit rule 14, Twenty's Settings > Members): in rule 13's column, a
 * search field the column's width with a Filter beside it, count chips, then a plain table: a
 * header row and rows 32 high split by a light line, the cells cut with a tooltip, no cards. A row
 * is a link to the item's own page (never a sheet); a row that is not a link has no chevron.
 */

/** The search field and what sits beside it (the Filter). A GET form: Enter searches. */
export function ConfigSearch({ name = "q", label, placeholder, defaultValue, hidden, children }: {
  name?: string;
  label: string;
  placeholder: string;
  defaultValue?: string;
  /** Other query values the search keeps (the filters). */
  hidden?: Record<string, string | undefined>;
  children?: ReactNode;
}) {
  return (
    <form role="search" className="flex min-w-0 items-center gap-2">
      <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-input bg-background px-2.5 focus-within:border-foreground max-medium:h-10">
        <Search className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
        <input
          name={name}
          defaultValue={defaultValue ?? ""}
          placeholder={placeholder}
          aria-label={label}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
      </label>
      {Object.entries(hidden ?? {}).map(([key, value]) => value && <input key={key} type="hidden" name={key} value={value} />)}
      {children}
    </form>
  );
}

/** Quick filters with their counts ("All 6", "Administrators 1"): links; the picked one filled. */
export function ConfigChips({ label, chips }: { label: string; chips: { label: string; count: number; href: string; current: boolean }[] }) {
  return (
    <nav aria-label={label} className="flex flex-wrap gap-1.5">
      {chips.map((c) => (
        <Link
          key={c.label}
          href={c.href}
          aria-current={c.current ? "true" : undefined}
          className={cn(
            "inline-flex h-6 items-center gap-1 rounded-full border border-border px-2 text-xs text-muted-foreground hover:text-foreground pointer-coarse:h-8",
            c.current && "border-transparent bg-muted text-foreground",
          )}
        >
          {c.label}
          <span className="tabular-nums">{c.count}</span>
        </Link>
      ))}
    </nav>
  );
}

export type ConfigColumn = { label: string; className?: string };

/** The table: its columns share one grid template (`grid`, a Tailwind grid-cols class per width). */
export function ConfigTable({ label, columns, grid, empty, children }: {
  label: string; columns: ConfigColumn[]; grid: string; empty?: string; children: ReactNode;
}) {
  const t = useTranslations("ui.configList");
  return (
    <div role="table" aria-label={label} className="flex min-w-0 flex-col">
      <div role="row" className={cn("grid h-8 items-center gap-3 border-b border-border px-2", grid)}>
        {columns.map((c, i) => (
          <span key={`${c.label}-${i}`} role="columnheader" className={cn("truncate text-xs text-muted-foreground", c.className)}>
            {c.label || <span className="sr-only">{t("open")}</span>}
          </span>
        ))}
      </div>
      {empty ? <p className="px-2 py-3 text-sm text-muted-foreground">{empty}</p> : children}
    </div>
  );
}

/**
 * One row, 32 high (44 for a finger). With `href` the whole row opens the item's page: a link named
 * `label` covers it, and a chevron ends it in a cell of its own (the grid ends in a column for it, its
 * header `{ label: "" }`). Without, it is plain and has no chevron, nor a cell for one.
 */
export function ConfigTableRow({ href, label, grid, children, ...rest }: {
  href?: string; label?: string; grid: string; children: ReactNode; "data-testid"?: string;
}) {
  return (
    <div
      role="row"
      className={cn(
        "relative grid min-h-8 items-center gap-3 border-b border-border px-2 pointer-coarse:min-h-11",
        href && "hover:bg-muted/50 has-[a:focus-visible]:bg-muted/50",
        grid,
      )}
      {...rest}
    >
      {children}
      {href && (
        <span role="cell" className="flex justify-end text-muted-foreground">
          <Link href={href} aria-label={label} className="absolute inset-0 rounded-sm outline-offset-[-2px]">
            <ChevronRight className="absolute top-1/2 right-2 size-3.5 -translate-y-1/2" strokeWidth={2} aria-hidden />
          </Link>
        </span>
      )}
    </div>
  );
}

/** A cell whose text is cut to its width, with the full text as a tooltip. */
/** A time or a number in a table: never cut; on a phone it wraps under its date instead of ending in "…". */
export const NEVER_CUT = "tabular-nums max-medium:py-1 max-medium:leading-tight max-medium:whitespace-normal";
/** A table's time in the muted colour of its other details (last used, last delivery, the audit log). */
export const TIME_CELL = `${NEVER_CUT} text-muted-foreground`;

/** The app's empty mark: a muted "—" where a table has no value, read out as "None". */
export function EmptyMark() {
  const t = useTranslations("ui.configList");
  return (
    <span data-empty-mark className="text-muted-foreground">
      <span aria-hidden>—</span>
      <span className="sr-only">{t("none")}</span>
    </span>
  );
}

/** A cell without a value (null, false or "") shows the empty mark, never a blank. */
export const isBlank = (value: ReactNode) => value === null || value === undefined || value === false || value === "";

/**
 * A cell, its value cut to its width with the whole in `title`. `wrap`: a value that may not be cut (an app's
 * scopes) wraps onto more lines instead, breaking a long word where it must.
 */
export function ConfigCell({ title, className, wrap, children }: { title?: string; className?: string; wrap?: boolean; children: ReactNode }) {
  return (
    <span role="cell" title={title} data-wrap={wrap || undefined} className={cn("min-w-0", wrap ? "py-1 wrap-anywhere" : "truncate", className)}>
      {isBlank(children) ? <EmptyMark /> : children}
    </span>
  );
}

/** A person's mark: their picture, else their initials on a round tile. */
export function Initials({ name, image, size = "row" }: { name: string; image?: string | null; size?: "row" | "picture" }) {
  const letters = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
  const box = size === "row" ? "size-5 rounded-full text-[10px]" : "size-16 rounded-lg text-lg";
  if (image) {
    // eslint-disable-next-line @next/next/no-img-element -- a provider's avatar URL, any host
    return <img src={image} alt={""} className={cn("shrink-0 object-cover", box)} />;
  }
  return (
    <span aria-hidden data-type-exception className={cn("grid shrink-0 place-items-center bg-muted font-semibold text-foreground", box)}>
      {letters}
    </span>
  );
}
