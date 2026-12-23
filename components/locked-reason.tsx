import { Lock } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/** The one reason over a form an admin may only look at (ADM-016): every field of the form points to it. */
export const VIEW_ONLY_ID = "view-only-locked";
export const viewOnlyReason = (reason?: string) => reason && <LockedReason id={VIEW_ONLY_ID}>{reason}</LockedReason>;

/** One line under a control that is drawn off: why, and who can change it. `id` is the control's aria-describedby. `role="none"` inside a menu, which may hold no paragraph. */
export function LockedReason({ id, children, className, role }: { id: string; children: ReactNode; className?: string; role?: "none" }) {
  return (
    <p id={id} role={role} data-locked-reason="" className={cn("flex items-start gap-1.5 text-xs text-muted-foreground", className)}>
      {/* On the first line's middle, whatever the reason's length. */}
      <Lock className="mt-[0.2em] size-3 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}
