import { Lock } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/** One line under a control that is drawn off: why, and who can change it. `id` is the control's aria-describedby. */
export function LockedReason({ id, children, className }: { id: string; children: ReactNode; className?: string }) {
  return (
    <p id={id} data-locked-reason="" className={cn("flex items-start gap-1.5 text-xs text-muted-foreground", className)}>
      {/* On the first line's middle, whatever the reason's length. */}
      <Lock className="mt-[0.2em] size-3 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}
