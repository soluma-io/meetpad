/**
 * Leaving a page with unsaved changes asks first (components/shell/leave-guard.tsx draws the question).
 * A page with changes holds the guard (useLeaveGuard); a link, the command menu or the browser's Back
 * that would drop them asks "Leave without saving?" instead of going. What stays on the page never
 * asks: the same address with another sheet open, an anchor, or what the page says it keeps (the
 * event type editor keeps its sections). The pure parts live here.
 */

/** Whether going `to` keeps what the page at `here` holds (nothing is dropped). */
export type Keeps = (to: URL, here: URL) => boolean;

/** The same page: the same path and the same `tab`; another sheet, row or anchor is still this page. */
export const samePage: Keeps = (to, here) =>
  to.origin === here.origin && to.pathname === here.pathname && to.searchParams.get("tab") === here.searchParams.get("tab");

/** What a click needs to say about itself: the window sees it before the link's own handler. */
export type ClickLike = {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
  target: { closest: (selector: string) => LinkLike | null } | null;
};
export type LinkLike = { href: string; target: string; hasAttribute: (name: string) => boolean };

/**
 * The page a click is about to open in this tab, or null when the browser does something else with it
 * (a new tab or window, a download, another site, a file from /api/).
 */
export function clickedLink<L extends LinkLike = LinkLike>(
  event: Omit<ClickLike, "target"> & { target: { closest: (selector: string) => L | null } | null },
  origin: string,
): { to: URL; link: L } | null {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const link = event.target?.closest("a[href]") ?? null;
  if (!link || typeof link.href !== "string") return null;
  if ((link.target && link.target !== "_self") || link.hasAttribute("download")) return null;
  const to = new URL(link.href, origin);
  if (to.origin !== origin || to.pathname.startsWith("/api/")) return null;
  return { to, link };
}

/** The dialog's two answers. */
export type Question = { stay: () => void; leave: () => void };

/** Where the guard looks: the address shown, and a step later (injected for tests). */
export type GuardWorld = { here: () => string; later: (run: () => void) => void };

const browser: GuardWorld = {
  here: () => window.location.href,
  later: (run) => void setTimeout(run, 0),
};

const page = (href: string) => href.split("#")[0];

/**
 * The holds of the page shown and the question asked, if one is. After Leave the way out is open until
 * the next page arrives (`arrived`), so the click or history step that follows is not asked again; if
 * a step later the address is still the page's own, Leave went nowhere and the page asks again.
 */
export function createLeaveGuard(world: GuardWorld = browser) {
  const holds = new Set<Keeps>();
  const listeners = new Set<() => void>();
  let question: Question | null = null;
  let left = false;
  let shown: string | null = null;
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const held = () => holds.size > 0 && !left;
  return {
    /** Holds the page while it has changes; returns the release. `keeps` adds to the same page. */
    hold(keeps?: Keeps): () => void {
      const hold: Keeps = (to, here) => samePage(to, here) || (keeps?.(to, here) ?? false);
      holds.add(hold);
      emit();
      return () => {
        if (holds.delete(hold)) emit();
      };
    },
    held,
    /** Whether going `to` from `here` drops a change the page holds. */
    leaves: (to: URL, here: URL) => held() && [...holds].some((keeps) => !keeps(to, here)),
    ask(next: Question) {
      question = next;
      emit();
    },
    question: () => question,
    /** The dialog's answer: Leave (true) goes, Stay (false) keeps the page. A second answer does nothing. */
    answer(leave: boolean) {
      const asked = question;
      if (!asked) return;
      question = null;
      if (leave) left = true;
      emit();
      if (!leave) return asked.stay();
      asked.leave();
      const from = shown;
      world.later(() => {
        if (left && from !== null && shown === from && page(world.here()) === from) {
          left = false;
          emit();
        }
      });
    },
    /** Another page is shown (its address): what it holds asks again. */
    arrived(href: string) {
      shown = page(href);
      left = false;
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type LeaveGuardStore = ReturnType<typeof createLeaveGuard>;

/** The one guard of the signed-in app. */
export const leaveGuard = createLeaveGuard();
