import { describe, expect, it, vi } from "vitest";
import { type ClickLike, clickedLink, createLeaveGuard, samePage } from "./leave-guard";

const ORIGIN = "https://app.example.com";
const at = (href: string) => new URL(href, ORIGIN);

/** A click on an anchor (or on something inside one), as the window's capture listener sees it. */
function click(href: string | null, patch: Partial<ClickLike> = {}, link: { target?: string; download?: boolean } = {}): ClickLike {
  const anchor = href === null ? null : { href: at(href).href, target: link.target ?? "", hasAttribute: (name: string) => name === "download" && !!link.download };
  return {
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    target: { closest: () => anchor },
    ...patch,
  };
}

describe("samePage", () => {
  it("keeps the page for the same path and the same tab, whatever else the query says (a sheet)", () => {
    expect(samePage(at("/teams/t1?tab=settings&sheet=attribute"), at("/teams/t1?tab=settings"))).toBe(true);
    expect(samePage(at("/settings/integrations/webhooks/new#scope"), at("/settings/integrations/webhooks/new"))).toBe(true);
  });

  it("leaves for another path or another tab", () => {
    expect(samePage(at("/teams/t1?tab=members"), at("/teams/t1?tab=settings"))).toBe(false);
    expect(samePage(at("/routing-forms/f1?tab=rules"), at("/routing-forms/f1"))).toBe(false);
    expect(samePage(at("/teams"), at("/teams/t1?tab=settings"))).toBe(false);
    expect(samePage(new URL("https://other.example.com/teams/t1"), at("/teams/t1"))).toBe(false);
  });
});

describe("clickedLink", () => {
  it("follows a plain click on a link to a page of this app", () => {
    expect(clickedLink(click("/teams"), ORIGIN)?.to.pathname).toBe("/teams");
    expect(clickedLink(click("/event-types/e1/limits?x=1"), ORIGIN)?.to.search).toBe("?x=1");
  });

  it("leaves clicks that open elsewhere or do not follow a link to the browser", () => {
    expect(clickedLink(click(null), ORIGIN)).toBeNull();
    expect(clickedLink(click("/teams", { button: 1 }), ORIGIN)).toBeNull();
    expect(clickedLink(click("/teams", { metaKey: true }), ORIGIN)).toBeNull();
    expect(clickedLink(click("/teams", { ctrlKey: true }), ORIGIN)).toBeNull();
    expect(clickedLink(click("/teams", { shiftKey: true }), ORIGIN)).toBeNull();
    expect(clickedLink(click("/teams", { altKey: true }), ORIGIN)).toBeNull();
    expect(clickedLink(click("/teams", { defaultPrevented: true }), ORIGIN)).toBeNull();
    expect(clickedLink(click("/teams", {}, { target: "_blank" }), ORIGIN)).toBeNull();
    expect(clickedLink(click("/teams", {}, { download: true }), ORIGIN)).toBeNull();
  });

  it("never stops a download or another site", () => {
    expect(clickedLink(click("/api/bookings/export.csv"), ORIGIN)).toBeNull();
    expect(clickedLink(click("https://docs.example.org/help"), ORIGIN)).toBeNull();
    expect(clickedLink(click("mailto:someone@example.com"), ORIGIN)).toBeNull();
  });

  it("follows a link that names this tab itself", () => {
    expect(clickedLink(click("/teams", {}, { target: "_self" }), ORIGIN)?.to.pathname).toBe("/teams");
  });
});

describe("the hold store", () => {
  const here = at("/settings/integrations/webhooks/w1");

  it("lets everything through while nothing is held", () => {
    const guard = createLeaveGuard();
    expect(guard.held()).toBe(false);
    expect(guard.leaves(at("/home"), here)).toBe(false);
  });

  it("asks before leaving a page with changes, never for the same page", () => {
    const guard = createLeaveGuard();
    const release = guard.hold();
    expect(guard.held()).toBe(true);
    expect(guard.leaves(at("/home"), here)).toBe(true);
    expect(guard.leaves(at("/settings/integrations/webhooks/w1?sheet=x"), here)).toBe(false);
    release();
    expect(guard.held()).toBe(false);
    expect(guard.leaves(at("/home"), here)).toBe(false);
  });

  it("lets a page keep more than itself (the editor's sections)", () => {
    const guard = createLeaveGuard();
    guard.hold((to) => to.pathname.startsWith("/event-types/e1/"));
    const section = at("/event-types/e1/basics");
    expect(guard.leaves(at("/event-types/e1/limits"), section)).toBe(false);
    expect(guard.leaves(at("/event-types"), section)).toBe(true);
  });

  it("asks when any one hold would be dropped", () => {
    const guard = createLeaveGuard();
    guard.hold((to) => to.pathname === "/b");
    guard.hold();
    expect(guard.leaves(at("/b"), at("/a"))).toBe(true);
  });

  it("asks one question at a time; Stay keeps everything, Leave goes and lets the way out through", () => {
    const guard = createLeaveGuard();
    guard.hold();
    const seen = vi.fn();
    guard.subscribe(seen);
    const stay = vi.fn();
    const leave = vi.fn(() => {
      // Going on: the click that follows the link again, or the history step, is not asked again.
      expect(guard.leaves(at("/home"), here)).toBe(false);
      expect(guard.held()).toBe(false);
    });

    guard.ask({ stay, leave });
    expect(guard.question()).not.toBeNull();
    guard.answer(false);
    expect(stay).toHaveBeenCalledOnce();
    expect(guard.question()).toBeNull();
    expect(guard.leaves(at("/home"), here)).toBe(true);

    guard.ask({ stay, leave });
    guard.answer(true);
    expect(leave).toHaveBeenCalledOnce();
    expect(stay).toHaveBeenCalledOnce();
    // A second answer (the dialog closing after Leave) changes nothing.
    guard.answer(false);
    expect(stay).toHaveBeenCalledOnce();
    expect(seen).toHaveBeenCalled();

    // On the next page the guard asks again for whatever is held there.
    guard.arrived("http://localhost/home");
    expect(guard.leaves(at("/home"), here)).toBe(true);
  });

  it("asks again when Leave went nowhere: the page shown is still the page held", () => {
    let location = "http://localhost/settings/integrations/webhooks/w1";
    const later: (() => void)[] = [];
    const guard = createLeaveGuard({ here: () => location, later: (run) => later.push(run) });
    guard.arrived(location);
    guard.hold();

    guard.ask({ stay: () => {}, leave: () => {} });
    guard.answer(true);
    expect(guard.held()).toBe(false);
    for (const run of later.splice(0)) run();
    expect(guard.held()).toBe(true);
    expect(guard.leaves(at("/home"), here)).toBe(true);

    // A Leave that is on its way (the address has moved, the next page is loading) stays open.
    guard.ask({ stay: () => {}, leave: () => (location = "http://localhost/home") });
    guard.answer(true);
    for (const run of later.splice(0)) run();
    expect(guard.held()).toBe(false);
  });
});
