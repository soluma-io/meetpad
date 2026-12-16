import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { EMBED_EVENTS, EMBED_SOURCE, EMBED_VERSION, embedSourceFor, LEGACY_EMBED_SOURCE } from "./protocol";

const SOURCE_CODE = readFileSync(fileURLToPath(new URL("../../public/embed.js", import.meta.url)), "utf8");
const MAX_GZIP_BYTES = 15 * 1024; // NFR-003

type Listener = (event: Record<string, unknown>) => void;
type FakeElement = {
  nodeType: 1;
  tagName: string;
  style: Record<string, string>;
  attributes: Record<string, string>;
  children: FakeElement[];
  parentNode: FakeElement | null;
  contentWindow: object;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  addEventListener(type: string, fn: Listener): void;
  focus(): void;
  closest(selector: string): FakeElement | null;
  appendChild(child: FakeElement): void;
  removeChild(child: FakeElement): void;
};

/** Matches the only selectors the loader uses on host markup: a list of `[attribute]`. */
function matches(el: FakeElement, selector: string): boolean {
  return selector.split(",").some((part) => {
    const name = /^\[([\w-]+)\]$/.exec(part.trim())?.[1];
    return name !== undefined && name in el.attributes;
  });
}

function element(tagName: string): FakeElement {
  return {
    nodeType: 1,
    tagName,
    style: {},
    attributes: {},
    children: [],
    parentNode: null,
    contentWindow: {},
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    getAttribute(name) {
      return name in this.attributes ? this.attributes[name] : null;
    },
    addEventListener: () => undefined,
    focus: () => undefined,
    closest(selector) {
      return matches(this, selector) ? this : null;
    },
    appendChild(child) {
      this.children.push(child);
      child.parentNode = this;
    },
    removeChild(child) {
      this.children = this.children.filter((c) => c !== child);
      child.parentNode = null;
    },
  };
}

type Api = {
  protocolVersion: number;
  origin: string;
  buildUrl(calLink: string, config?: Record<string, unknown>): string;
  inline(options: Record<string, unknown>): { iframe: FakeElement; destroy(): void };
  on(type: string, handler: (event: { type: string; data: Record<string, unknown> }) => void): void;
  off(type: string, handler: (event: { type: string; data: Record<string, unknown> }) => void): void;
};

/** Host markup for the auto-init tests: an element with the given attributes. */
function markup(attributes: Record<string, string>): FakeElement {
  const el = element("div");
  Object.assign(el.attributes, attributes);
  return el;
}

/** Runs public/embed.js against minimal window/document stubs (no DOM library needed). */
function load(
  scriptSrc = "https://cal.example/embed.js",
  timers: { setTimeout: (fn: () => void) => unknown } = { setTimeout },
  options: { nodes?: FakeElement[]; globals?: Record<string, unknown> } = {},
) {
  const listeners: Record<string, Listener[]> = {};
  const documentListeners: Record<string, Listener[]> = {};
  const customEvents: { type: string; detail: unknown }[] = [];
  const host = element("div");
  const body = element("body");
  const window: Record<string, unknown> = {
    ...options.globals,
    location: { href: "https://host.example/page" },
    matchMedia: () => ({ matches: false }),
    addEventListener: (type: string, fn: Listener) => (listeners[type] ??= []).push(fn),
    removeEventListener: () => undefined,
    dispatchEvent: (event: { type: string; detail: unknown }) => customEvents.push(event),
    CustomEvent: class {
      constructor(
        public type: string,
        init: { detail: unknown },
        public detail = init.detail,
      ) {}
    },
  };
  const document = {
    currentScript: { src: scriptSrc },
    readyState: "complete",
    body,
    activeElement: null,
    addEventListener: (type: string, fn: Listener) => (documentListeners[type] ??= []).push(fn),
    removeEventListener: () => undefined,
    querySelector: (selector: string) => (selector === "#host" ? host : null),
    querySelectorAll: (selector: string) => (options.nodes ?? []).filter((el) => matches(el, selector)),
    createElement: element,
  };
  runInNewContext(SOURCE_CODE, { window, document, URL, setTimeout: timers.setTimeout });
  const api = window.Meetpad as Api;
  const post = (event: Record<string, unknown>) => listeners.message?.forEach((fn) => fn(event));
  /** A click on `target`, as the loader's delegated document listener sees it. */
  const click = (target: FakeElement) => documentListeners.click?.forEach((fn) => fn({ target, preventDefault: () => undefined }));
  /** The booking-page URL of the popup currently open, if any. */
  const popupUrl = () => {
    const frame = body.children[0]?.children[0]?.children[0];
    return frame ? new URL((frame as unknown as { src: string }).src) : null;
  };
  return { api, window, host, body, post, click, popupUrl, customEvents };
}

const message = (type: string, data: Record<string, unknown> = {}) => ({ source: EMBED_SOURCE, version: EMBED_VERSION, type, data });

describe("public/embed.js", () => {
  it("stays under the 15 KB gzip budget (NFR-003)", () => {
    expect(gzipSync(SOURCE_CODE, { level: 9 }).length).toBeLessThan(MAX_GZIP_BYTES);
  });

  it("knows every protocol event", () => {
    for (const event of EMBED_EVENTS) expect(SOURCE_CODE).toContain(`"${event}"`);
  });

  it("takes the instance origin from its own script URL", () => {
    const { api } = load("https://cal.example:8443/embed.js?v=1");
    expect(api.protocolVersion).toBe(1);
    expect(api.origin).toBe("https://cal.example:8443");
  });

  it("builds embed URLs with options and prefill (EMB-004)", () => {
    const { api } = load();
    const url = new URL(
      api.buildUrl("/ada/intro/", {
        name: "Eve",
        email: "eve@example.com",
        theme: "dark",
        brand: "#ff0066",
        hideDetails: true,
        layout: "column",
        company: "ACME",
        answers: { topics: ["a", "b"] },
        notes: "",
        embed: "0",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://cal.example/ada/intro");
    const params = url.searchParams;
    expect(params.get("embed")).toBe("1");
    expect(params.get("name")).toBe("Eve");
    expect(params.get("email")).toBe("eve@example.com");
    expect(params.get("theme")).toBe("dark");
    expect(params.get("brand")).toBe("ff0066");
    expect(params.get("hideDetails")).toBe("1");
    expect(params.get("layout")).toBe("column");
    expect(params.get("company")).toBe("ACME");
    expect(params.getAll("topics")).toEqual(["a", "b"]);
    expect(params.has("notes")).toBe(false);
    expect(api.buildUrl("ada")).toBe("https://cal.example/ada?embedSource=meetpad&embed=1");
    expect(new URL(api.buildUrl("ada", { embedSource: "opencalendar" })).searchParams.getAll("embedSource")).toEqual(["meetpad"]);
  });

  it("passes booking-link parameters: layout, date, month, duration and slot", () => {
    const { api } = load();
    const params = (config: Record<string, unknown>) => new URL(api.buildUrl("ada/intro", config)).searchParams;
    const url = params({ layout: "week", date: "2026-10-01", month: "2026-10", duration: 45, slot: "2026-10-01T09:30:00Z" });
    expect(Object.fromEntries(url)).toEqual({ layout: "week", date: "2026-10-01", month: "2026-10", duration: "45", slot: "2026-10-01T09:30:00Z", embed: "1", embedSource: "meetpad" });
    expect(params({ layout: "month" }).get("layout")).toBe("month");
    // Epoch milliseconds and Date objects become ISO 8601 UTC starts.
    expect(params({ slot: Date.UTC(2026, 9, 1, 9, 30) }).get("slot")).toBe("2026-10-01T09:30:00.000Z");
    expect(params({ slot: new Date(Date.UTC(2026, 9, 1, 9, 30)) }).get("slot")).toBe("2026-10-01T09:30:00.000Z");
  });

  it("drops an unknown layout and reports it without throwing", () => {
    const deferred: (() => void)[] = [];
    const { api } = load(undefined, { setTimeout: (fn) => deferred.push(fn) });
    expect(new URL(api.buildUrl("ada/intro", { layout: "grid" })).searchParams.has("layout")).toBe(false);
    expect(deferred).toHaveLength(1);
    expect(() => deferred[0]()).toThrow(/layout must be/);
  });

  it("accepts team, group and routing form calLinks", () => {
    const { api } = load();
    const path = (link: string) => new URL(api.buildUrl(link)).pathname;
    expect(path("team/acme")).toBe("/team/acme");
    expect(path("/team/acme/intro/")).toBe("/team/acme/intro");
    expect(path("ada+bob/intro")).toBe("/ada+bob/intro");
    expect(path("ada+bob+cy")).toBe("/ada+bob+cy");
    expect(path("forms/abc_123-x")).toBe("/forms/abc_123-x");
  });

  it("rejects calLinks that could leave the booking pages", () => {
    const { api } = load();
    for (const bad of ["", "https://evil.example/x", "//evil.example", "a/b/c", "../dashboard", "ada/intro?x=1", "team/a/b/c", "forms/a/b", "+ada/x", "ada+/x", "ada++bob", "a+b/c/d", "ada+bob@x/y"]) {
      expect(() => api.buildUrl(bad)).toThrow(/calLink/);
    }
  });

  it("resizes inline frames and forwards trusted messages only (EMB-003, EMB-005)", () => {
    const { api, host, post, customEvents } = load();
    const { iframe } = api.inline({ calLink: "ada/intro", elementOrSelector: "#host", config: { name: "Eve" } });
    expect(host.children).toContain(iframe);
    expect(iframe.attributes.loading).toBe("lazy");
    const handler = vi.fn();
    api.on("dimensionsChanged", handler);
    const all = vi.fn();
    api.on("*", all);

    const valid = { origin: "https://cal.example", source: iframe.contentWindow, data: message("dimensionsChanged", { height: 812.4 }) };
    post({ ...valid, origin: "https://evil.example" });
    post({ ...valid, data: { ...valid.data, source: "other" } });
    post({ ...valid, data: { ...valid.data, version: 2 } });
    post({ ...valid, data: message("notAnEvent") });
    post({ ...valid, source: {} }); // same origin, but not one of our frames
    expect(handler).not.toHaveBeenCalled();
    expect(customEvents).toHaveLength(0);

    post(valid);
    expect(iframe.style.height).toBe("813px");
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ type: "dimensionsChanged", data: { height: 812.4 } }));
    expect(all).toHaveBeenCalledTimes(1);
    expect(customEvents.map((e) => e.type)).toEqual(["meetpad:dimensionsChanged", "opencalendar:dimensionsChanged"]);

    api.off("dimensionsChanged", handler);
    post({ ...valid, data: message("bookingSuccessful", { uid: "u1" }) });
    post(valid);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(all).toHaveBeenCalledTimes(3);
    expect(customEvents.map((e) => e.type)).toContain("meetpad:bookingSuccessful");
    expect(customEvents.map((e) => e.type)).toContain("opencalendar:bookingSuccessful");
  });

  it("accepts messages under the MeetPad source and the source frames used before the rename", () => {
    const { api, post } = load();
    const { iframe } = api.inline({ calLink: "ada/intro", elementOrSelector: "#host" });
    const all = vi.fn();
    api.on("*", all);
    const from = (source: string) => ({ origin: "https://cal.example", source: iframe.contentWindow, data: { ...message("ready"), source } });
    post(from(EMBED_SOURCE));
    post(from(LEGACY_EMBED_SOURCE));
    post(from("meetpad-host"));
    expect(all).toHaveBeenCalledTimes(2);
  });
});

describe("public/embed.js names: MeetPad, and the older OpenCalendar ones", () => {
  it("exposes the API as window.Meetpad and keeps window.OpenCalendar as the same object", () => {
    const { api, window } = load();
    expect(api.protocolVersion).toBe(1);
    expect(window.OpenCalendar).toBe(api);
  });

  it("loads once: a second copy reuses the API an earlier loader published, under both names", () => {
    const earlier = { protocolVersion: 1 };
    expect(load(undefined, undefined, { globals: { OpenCalendar: earlier } }).window.Meetpad).toBe(earlier);
    const both = load(undefined, undefined, { globals: { Meetpad: earlier } }).window;
    expect(both.OpenCalendar).toBe(earlier);
  });

  it("renders data-meetpad-inline elements with their data-meetpad-config", () => {
    const el = markup({ "data-meetpad-inline": "ada/intro", "data-meetpad-config": '{"theme":"dark"}' });
    load(undefined, undefined, { nodes: [el] });
    const frame = el.children[0] as unknown as { src: string };
    expect(new URL(frame.src).pathname).toBe("/ada/intro");
    expect(new URL(frame.src).searchParams.get("theme")).toBe("dark");
    expect(el.attributes["data-meetpad-ready"]).toBe("1");
  });

  it("still renders data-opencalendar-inline elements with their data-opencalendar-config", () => {
    const el = markup({ "data-opencalendar-inline": "ada/intro", "data-opencalendar-config": '{"theme":"light"}' });
    load(undefined, undefined, { nodes: [el] });
    const frame = el.children[0] as unknown as { src: string };
    expect(new URL(frame.src).pathname).toBe("/ada/intro");
    expect(new URL(frame.src).searchParams.get("theme")).toBe("light");
    expect(el.attributes["data-opencalendar-ready"]).toBe("1");
  });

  it("prefers the data-meetpad-* attribute when both names are present, and renders an element once", () => {
    const el = markup({
      "data-meetpad-inline": "ada/new",
      "data-opencalendar-inline": "ada/old",
      "data-meetpad-config": '{"theme":"dark"}',
      "data-opencalendar-config": '{"theme":"light"}',
    });
    load(undefined, undefined, { nodes: [el, el] });
    expect(el.children).toHaveLength(1);
    const url = new URL((el.children[0] as unknown as { src: string }).src);
    expect(url.pathname).toBe("/ada/new");
    expect(url.searchParams.get("theme")).toBe("dark");
  });

  it("skips elements an earlier run marked ready under either name", () => {
    const old = markup({ "data-opencalendar-inline": "ada/intro", "data-opencalendar-ready": "1" });
    const fresh = markup({ "data-meetpad-inline": "ada/intro", "data-meetpad-ready": "1" });
    load(undefined, undefined, { nodes: [old, fresh] });
    expect(old.children).toHaveLength(0);
    expect(fresh.children).toHaveLength(0);
  });

  it("opens the popup from data-meetpad-link and from the older data-opencalendar-link", () => {
    const { click, popupUrl } = load();
    click(markup({ "data-meetpad-link": "ada/intro", "data-meetpad-config": '{"theme":"dark"}' }));
    expect(popupUrl()?.pathname).toBe("/ada/intro");
    expect(popupUrl()?.searchParams.get("theme")).toBe("dark");

    click(markup({ "data-opencalendar-link": "bob/call", "data-opencalendar-config": '{"theme":"light"}' }));
    expect(popupUrl()?.pathname).toBe("/bob/call");
    expect(popupUrl()?.searchParams.get("theme")).toBe("light");
  });

  it("names itself MeetPad in the errors it reports", () => {
    const { api } = load();
    expect(() => api.buildUrl("../x")).toThrow(/^MeetPad: calLink/);
  });
});

describe("the frame's message source", () => {
  it("is meetpad when the frame's URL asks for it, and the protocol v1 source otherwise", () => {
    expect(embedSourceFor("?embed=1&embedSource=meetpad")).toBe("meetpad");
    expect(embedSourceFor("?embed=1")).toBe("opencalendar");
    expect(embedSourceFor("?embed=1&embedSource=other")).toBe("opencalendar");
  });
});
