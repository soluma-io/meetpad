import { Plus } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

/**
 * A configuration page's content (design-kit rule 13): stacked sections that save on change, in a
 * PageFrame of kind `form`. The top bar is the app's one PageHeader.
 */
export type { Crumb } from "@/components/page-header";

/**
 * One section: a heading, a short description, then its control. No card and no divider. A section
 * whose records can be added has its own add button (`action`, a `SectionAdd`) at the end of its
 * heading's line, so a page holding several such sections gives each its own; the top bar keeps the
 * page's one primary action. A link to the section's id stops below the bars that stay at the top.
 */
export function ConfigSection({ id, title, description, action, children, className }: {
  id: string; title: string; description?: ReactNode; action?: ReactNode; children?: ReactNode; className?: string;
}) {
  const heading = <h2 id={id} className="scroll-mt-[calc(var(--shell-bar)+var(--shell-row)+1rem)] text-sm font-semibold">{title}</h2>;
  return (
    <section className={cn("flex min-w-0 flex-col gap-4", className)}>
      <div className="flex flex-col gap-1">
        {action ? (
          <div data-section-head className="flex min-w-0 items-center justify-between gap-3">
            {heading}
            {action}
          </div>
        ) : (
          heading
        )}
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  );
}

/** A section's add button ("+ Add provider"): an outline link that opens the section's New sheet or page. */
export function SectionAdd({ href, label, scroll }: { href: string; label: string; scroll?: boolean }) {
  return (
    <Button asChild variant="outline" className="h-8 shrink-0 font-normal max-medium:h-10" data-section-add>
      <Link href={href} scroll={scroll}>
        <Plus aria-hidden />
        {label}
      </Link>
    </Button>
  );
}
