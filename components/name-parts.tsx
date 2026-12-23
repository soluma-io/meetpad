import { cn } from "@/lib/cn";

/**
 * A name of parts (a calendar and its account, an address and how it was connected): the parts wrap between them,
 * each stays whole on its line, and one longer than its line is cut with "…" with its full text as its title. An
 * address never breaks inside (docs/04-development/ui-shell.md §5). Empty parts are left out.
 */
export function NameParts({ parts, className }: { parts: string[]; className?: string }) {
  const shown = parts.filter(Boolean);
  return (
    <span className={cn("flex min-w-0 flex-wrap gap-x-1.5", className)}>
      {shown.map((part, i) => (
        <span key={i} title={part} className="max-w-full min-w-0 truncate">
          {i < shown.length - 1 ? `${part} ·` : part}
        </span>
      ))}
    </span>
  );
}
