"use client";

import { useEffect } from "react";
import { isApple } from "./platform";
import { useShell } from "./shell-provider";

/** Open Radix layers (dialogs, menus, popovers, selects) own the keyboard themselves. */
const LAYER = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]';

/** ⌘K on an Apple device, Ctrl K elsewhere (there, Ctrl K in a field on a Mac still cuts to the line's end). */
export function isCommandKey(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">, apple: boolean): boolean {
  const [mod, other] = apple ? [event.metaKey, event.ctrlKey] : [event.ctrlKey, event.metaKey];
  return event.key.toLowerCase() === "k" && mod && !other && !event.altKey && !event.shiftKey;
}

/**
 * The app's page-wide keys (layout standard, Keyboard), when nothing is being typed: N opens the top
 * bar's "+ <object>", / puts the cursor in the page's search. Esc and ⌘↵ belong to the side panel
 * (SheetClose, SheetAction). ⌘K (Ctrl K) opens and closes the command menu, from a field too, but
 * never over another open dialog or menu.
 */
export function ShellShortcuts() {
  const { commandOpen, setCommandOpen } = useShell();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented || !isCommandKey(event, isApple())) return;
      if (!commandOpen && document.querySelector(LAYER)) return;
      // The browser's own Ctrl K (its search field) stays out of the way.
      event.preventDefault();
      if (!event.repeat) setCommandOpen(!commandOpen);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [commandOpen, setCommandOpen]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if ((key !== "n" && key !== "/") || event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='combobox']")) return;
      if (document.querySelector(LAYER) || document.querySelector("[data-shell=sheet]")) return;
      if (key === "/") {
        const search = document.querySelector<HTMLInputElement>("[data-shell=main] [role=search] input:not([type=hidden])");
        if (!search) return;
        event.preventDefault();
        search.focus();
        return;
      }
      const action = document.querySelector<HTMLElement>("[data-shell=top-bar] [data-primary-action]");
      if (!action) return;
      event.preventDefault();
      action.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return null;
}
