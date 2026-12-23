"use client";

import { useTranslations } from "next-intl";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useSyncExternalStore } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { clickedLink, type Keeps, leaveGuard } from "@/lib/leave-guard";

/**
 * Holds the page while `dirty`: leaving it then asks first (LeaveGuard). `keeps` names the other
 * addresses that keep the changes (the editor's sections); the same page always does.
 */
export function useLeaveGuard(dirty: boolean, keeps?: Keeps) {
  const latest = useRef(keeps);
  useEffect(() => {
    latest.current = keeps;
  });
  useEffect(() => {
    if (!dirty) return;
    return leaveGuard.hold((to, here) => latest.current?.(to, here) ?? false);
  }, [dirty]);
}

/** Goes with `go` (a router.push), unless that drops unsaved changes: then it asks first. */
export function leaveOr(href: string, go: () => void) {
  const here = new URL(window.location.href);
  if (!leaveGuard.leaves(new URL(href, here), here)) return go();
  leaveGuard.ask({ stay: () => {}, leave: go });
}

/**
 * "Leave without saving?", the one question for every way off a page with unsaved changes, mounted
 * once in the signed-in layout: a link (the sidebar, a crumb, Cancel), the command menu (leaveOr) and
 * the browser's Back and Forward. Stay keeps the page, its address and the changes; Leave goes.
 * Closing the browser tab or reloading gets the browser's own question.
 *
 * A link is stopped before its own handler (a capture listener on the window) and followed again on
 * Leave. Back is stopped before Next.js restores the previous page (its popstate listener on the
 * window is a bubbling one, which runs after a capture listener): Stay puts the page's history entry
 * back, Leave hands the step on to Next.js.
 */
export function LeaveGuard() {
  const t = useTranslations("ui.leaveGuard");
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const question = useSyncExternalStore(leaveGuard.subscribe, leaveGuard.question, () => null);
  /** The page shown, as its history entry and its place in the tab's history: Stay goes back to it. */
  const shown = useRef<{ href: string; state: unknown; index: number | null } | null>(null);
  /** The place Stay is stepping back to: the step's own popstate is not a way off the page. */
  const returning = useRef<number | null>(null);

  useEffect(() => {
    leaveGuard.arrived(window.location.href);
    shown.current = { href: window.location.href, state: window.history.state, index: entryIndex() };
  }, [pathname, search]);

  useEffect(() => {
    // The page's entry as it is now: Next.js may have rewritten its state since, and an anchor is an
    // entry of its own.
    const remember = () => {
      const page = shown.current;
      if (page && !leaveGuard.question() && page.href.split("#")[0] === window.location.href.split("#")[0]) {
        shown.current = { href: window.location.href, state: window.history.state, index: entryIndex() };
      }
    };
    const unsubscribe = leaveGuard.subscribe(remember);

    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const hit = clickedLink<HTMLAnchorElement>({ ...pick(event), target: target && { closest: (s) => target.closest<HTMLAnchorElement>(s) } }, window.location.origin);
      if (!hit || !leaveGuard.leaves(hit.to, new URL(window.location.href))) return;
      event.preventDefault();
      event.stopPropagation();
      const { link, to } = hit;
      leaveGuard.ask({
        stay: () => {},
        // Followed again, so the link does what it does (Next.js's Link, a menu closing on the way).
        leave: () => (link.isConnected ? link.click() : router.push(to.pathname + to.search + to.hash)),
      });
    };

    const onPopState = (event: PopStateEvent) => {
      const page = shown.current;
      // The step Stay takes back to the page: Next.js already shows it.
      if (returning.current !== null) {
        const back = returning.current === entryIndex();
        returning.current = null;
        if (back) return event.stopImmediatePropagation();
      }
      if (!page || !leaveGuard.leaves(new URL(window.location.href), new URL(page.href))) return;
      event.stopImmediatePropagation();
      leaveGuard.ask({
        // Undo the steps taken (one Back, a Forward, several Backs) by their own distance, so the
        // history around the page stays as it was. Without the entry's place, put the page back on top.
        stay: () => {
          const now = entryIndex();
          if (page.index !== null && now !== null) {
            if (now === page.index) return;
            returning.current = page.index;
            return window.history.go(page.index - now);
          }
          if (window.location.href !== page.href) window.history.pushState(page.state, "", page.href);
        },
        leave: () => window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state })),
      });
    };

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (leaveGuard.held()) event.preventDefault();
    };

    window.addEventListener("click", onClick, { capture: true });
    window.addEventListener("popstate", onPopState, { capture: true });
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("hashchange", remember);
    return () => {
      unsubscribe();
      window.removeEventListener("click", onClick, { capture: true });
      window.removeEventListener("popstate", onPopState, { capture: true });
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("hashchange", remember);
    };
  }, [router]);

  return (
    <AlertDialog open={question !== null} onOpenChange={(open) => !open && leaveGuard.answer(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("title")}</AlertDialogTitle>
          <AlertDialogDescription>{t("body")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="h-8 rounded-md">{t("stay")}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" className="h-8 rounded-md" onClick={() => leaveGuard.answer(true)}>
            {t("leave")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * The place of the entry shown in the tab's history, from the Navigation API; null where a browser has
 * none. (A mark of our own in history.state would not last: Next.js writes a fresh state over the
 * entry on every navigation and refresh of the page, a Save's included.)
 */
function entryIndex(): number | null {
  const index = (window as { navigation?: { currentEntry?: { index: number } | null } }).navigation?.currentEntry?.index;
  return typeof index === "number" && index >= 0 ? index : null;
}

const pick = ({ button, metaKey, ctrlKey, shiftKey, altKey, defaultPrevented }: MouseEvent) => ({ button, metaKey, ctrlKey, shiftKey, altKey, defaultPrevented });
