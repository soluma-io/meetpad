import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { NameParts } from "./name-parts";

/**
 * A number with its label: 1 px edge, radius 8, padding 12; label 13 muted, value 20 semibold. In a grid it may
 * shrink below its value's width (`min-w-0`), so a name in it is cut where it says, never pushed past the tile.
 */
export function StatTile({ label, value, children, className }: { label: string; value: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1 rounded-lg border border-border p-3", className)}>
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="min-w-0 text-xl font-semibold tabular-nums">{value}</span>
      {children && <span className="text-xs text-muted-foreground">{children}</span>}
    </div>
  );
}

/** A tile's value that is a name of parts (a calendar and its account), in body size: see `NameParts`. */
export function StatName({ parts }: { parts: string[] }) {
  return <NameParts parts={parts} className="text-base" />;
}
