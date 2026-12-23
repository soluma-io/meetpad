import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { SheetCancel, SheetClose, type SheetDismiss } from "@/components/shell/sheet-close";
import { cn } from "@/lib/cn";

/**
 * The sheet: 400 px beside the page at wide, over it with a scrim at medium, full screen on phones.
 * Head: an icon tile, the title, a close. Its action lives in the footer bar, never in the body: Cancel (back to
 * the page, like the close), the action, then the sheet's ⋮ last, as in the save footer. `footer.dismiss: "close"`
 * names that way back Close on a sheet that edits nothing (a booking, the embed code).
 */
export function ShellSheet({ icon: Icon, title, closeHref, defaultOpen, footer, children }: {
  icon: LucideIcon; title: string; closeHref: string; defaultOpen?: boolean;
  footer?: { action: ReactNode; menu?: ReactNode; dismiss?: SheetDismiss }; children: ReactNode;
}) {
  return (
    <>
      {!defaultOpen && (
        <Link href={closeHref} scroll={false} aria-hidden tabIndex={-1} className="fixed inset-0 z-30 hidden bg-black/40 medium:block full:hidden" />
      )}
      <aside
        data-shell="sheet"
        aria-label={title}
        className={cn(
          "fixed inset-y-0 right-0 z-40 flex w-full flex-col bg-background medium:w-[var(--shell-sheet)] medium:border-l medium:border-border medium:shadow-lg full:z-10 full:shadow-none",
          defaultOpen && "hidden full:flex",
        )}
      >
        <div data-shell="sheet-head" className="flex h-[var(--shell-bar)] shrink-0 items-center gap-2 border-b border-border bg-background px-3">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted">
            <Icon className="size-3.5" aria-hidden />
          </span>
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h2>
          <SheetClose closeHref={closeHref} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
        {footer && (
          // From 600 px the 48 px bar holds 32 px buttons 8 px off each edge. On a phone the buttons are 48 high, so the
          // bar grows round them as the save footer does: 8 px above, 16 px at the sides like the body's, and below at
          // least 8 px or the phone's home indicator, whichever is more.
          <div
            data-shell="sheet-foot"
            className="flex shrink-0 items-center justify-end gap-2 border-t border-border bg-background px-3 medium:h-[var(--shell-bar)] max-medium:min-h-[var(--shell-bar)] max-medium:px-4 max-medium:pt-2 max-medium:pb-[max(0.5rem,env(safe-area-inset-bottom))]"
          >
            <SheetCancel closeHref={closeHref} label={footer.dismiss} />
            {footer.action}
            {footer.menu}
          </div>
        )}
      </aside>
    </>
  );
}
