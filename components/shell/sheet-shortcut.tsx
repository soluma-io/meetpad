"use client";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { useApple } from "./platform";

/** Open Radix layers (dialogs, alert dialogs, menus, popovers, selects) own Enter and Escape themselves. */
const LAYER = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]';

/**
 * The sheet footer's main button. It shows its shortcut ("Ctrl ↵" on the server and off Apple
 * platforms, "⌘↵" on them) and runs on Mod+Enter while focus is in the sheet or on the page body.
 */
export function SheetAction({ form, type = "submit", onClick, disabled, lockedBy, scope = "sheet", children }: {
  form?: string; type?: "submit" | "button"; onClick?: () => void; disabled?: boolean;
  /** Off for a reason the sheet says: the id of its LockedReason. */
  lockedBy?: string;
  /** Where focus may be for ⌘↵ to press it: inside the side panel, or (a full-page editor's footer) anywhere in the page. */
  scope?: "sheet" | "page";
  children: ReactNode;
}) {
  const t = useTranslations("shell.chrome");
  const ref = useRef<HTMLButtonElement>(null);
  const apple = useApple();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const button = ref.current;
      if (!button || event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.isComposing || button.disabled) return;
      if (document.querySelector(LAYER)) return;
      const active = document.activeElement;
      const inScope = scope === "page" ? active?.closest("[data-shell=main]") && !document.querySelector("[data-shell=sheet]") : active?.closest("[data-shell=sheet]");
      if (active && active !== document.body && !inScope) return;
      event.preventDefault();
      if (button.form) button.form.requestSubmit(button);
      else button.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [scope]);
  return (
    <Button ref={ref} type={type} form={form} onClick={onClick} disabled={disabled || Boolean(lockedBy)} data-locked={lockedBy && ""} aria-describedby={lockedBy} size="primary" data-sheet-action="" aria-keyshortcuts="Meta+Enter Control+Enter" className="max-medium:h-12 max-medium:flex-1 max-medium:text-[15px]">
      {children}
      <Kbd aria-hidden className="h-4 border-white/25 text-[11px] text-current max-medium:hidden">{apple ? "⌘↵" : t("shortcutCtrlEnter")}</Kbd>
    </Button>
  );
}
