import { type Browser, expect, type Page, test } from "./fixtures";
import { APP_ROUTES, type AppRoute } from "./routes";
import { closeWorldPool, seed, sql, TZ, type World } from "./world";

/**
 * The shell's rules (docs/04-development/ui-shell.md), held on every signed-in page of routes.ts,
 * at 1440 and 390 px:
 *  - one nav column: the app's nav, or inside Settings or the event type editor that one's nav in
 *    its place (in the drawer on a phone), never both;
 *  - one width system: a `list` page's content spans the main view less a 16 px gutter on each side,
 *    a `form` page's is one column of at most 760 px; the editor's settings column is 600 px with
 *    the preview beside it from 1120 px of main view, and a form's width below that; all start
 *    16 px in from the main view;
 *  - one header: the 48 px top bar flush with the main view, the icon and name of the sidebar row
 *    the page lights up, then its levels; the actions at the right end, the primary action first
 *    and the ⋮ last;
 *  - content: no blank table cell (the empty mark), hints that fit their fields, code that stays
 *    whole, pictures that load, counts that say what they count, add buttons on their heading's
 *    line and off its description, one focus ring on a field, Cancel in a sheet's footer and its buttons off
 *    the bar's edges, one look for a field's label, addresses and usernames never broken inside, a table row's
 *    cells on its one line, a read-only value shown whole;
 *  - on a phone: a row of tabs that scrolls shows that it hides more, a top bar switch shows its name.
 * Each width is one test that walks every page with soft checks, so one run names every page that
 * breaks a rule, not just the first.
 */

test.describe.configure({ mode: "serial" });
test.setTimeout(10 * 60_000);

const SIGNED_IN = APP_ROUTES.filter((r): r is AppRoute & { kind: NonNullable<AppRoute["kind"]> } => r.kind !== undefined && !r.menu);
const GUTTER = 16;
const FORM_MAX = 760;
/** The editor (features/event-types/editor/editor-frame.tsx): settings column and preview from this main view width. */
const EDITOR_SETTINGS = 600;
const EDITOR_SPLIT = 1120;
/** Sub-pixel rounding between boxes. */
const NEAR = 1;

let world: World;
test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000); // as screens.spec.ts: a development server compiles each page on first use
  world = await seed(browser);
});
test.afterAll(closeWorldPool);

async function open(browser: Browser, route: AppRoute, width: number) {
  const phone = width < 600;
  const context = await browser.newContext({
    viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone,
    hasTouch: phone,
    timezoneId: TZ,
    locale: "en-US",
    storageState: world.state[route.as],
  });
  const page = await context.newPage();
  const response = await page.goto(route.path(world));
  expect(response?.status(), `${route.name} answers`).toBeLessThan(400);
  await page.waitForLoadState("networkidle");
  return { context, page };
}

/** The element's box; a page without it fails at once rather than waiting out the test. */
const box = async (page: Page, selector: string) => {
  const b = await page.locator(selector).first().boundingBox({ timeout: 5_000 }).catch(() => null);
  if (!b) throw new Error(`no ${selector}`);
  return b;
};

/** Every nav column on the page that is drawn (in the sidebar, the rail or the open drawer). */
const visibleNavs = (page: Page) =>
  page.locator("[data-shell=nav]").evaluateAll((navs) =>
    navs.filter((n) => (n as HTMLElement).offsetParent !== null && n.getBoundingClientRect().width > 0).map((n) => n.getAttribute("data-nav")),
  );

const check = expect.soft;

async function checkWidth(page: Page, route: AppRoute & { kind: string }) {
  const main = await box(page, "[data-shell=main]");
  await check(page.locator("[data-page-kind]"), "the page names its kind").toHaveAttribute("data-page-kind", route.kind);
  const content = await box(page, "[data-shell=content]");
  check(Math.abs(content.x - (main.x + GUTTER)), `${route.name}: content starts 16 px in`).toBeLessThanOrEqual(NEAR);
  const room = main.width - 2 * GUTTER;
  const split = route.kind === "editor" && main.width >= EDITOR_SPLIT;
  const expected = route.kind === "list" ? room : split ? EDITOR_SETTINGS : Math.min(FORM_MAX, room);
  check(Math.abs(content.width - expected), `${route.name}: ${route.kind} width ${expected}, got ${content.width}`).toBeLessThanOrEqual(NEAR);
  if (route.kind !== "editor") return;
  // The preview: beside the settings column with room, else behind the Settings / Preview switch.
  const views = page.locator("[data-shell=editor-views]");
  await check(page.locator("#editor-preview"), `${route.name}: the preview ${split ? "beside the settings" : "waits behind its tab"}`).toBeVisible({ visible: split });
  await check(views, `${route.name}: the Settings / Preview switch ${split ? "hidden" : "shown"}`).toBeVisible({ visible: !split });
  if (split) {
    const preview = await box(page, "#editor-preview");
    check(Math.round(preview.x + preview.width), `${route.name}: the preview ends 16 px before the main view's right`).toBeGreaterThanOrEqual(Math.round(main.x + main.width - GUTTER - NEAR));
    // The page is drawn smaller, never laid out smaller: CSS zoom rounds each glyph and times read "9:4 5 AM".
    const scaled = await page.locator("#editor-preview [data-preview-scale]").evaluateAll((els) =>
      els.map((el) => ({ zoom: getComputedStyle(el.firstElementChild!).zoom, height: Math.round(el.getBoundingClientRect().height), drawn: Math.round(el.firstElementChild!.getBoundingClientRect().height) })),
    );
    for (const s of scaled) {
      check(s.zoom, `${route.name}: the preview is scaled with a transform, not zoom`).toBe("1");
      check(Math.abs(s.height - s.drawn), `${route.name}: the preview's box is as tall as the page it draws`).toBeLessThanOrEqual(1);
    }
  }
}

async function checkHeader(page: Page, route: AppRoute) {
  const main = await box(page, "[data-shell=main]");
  await check(page.locator("[data-shell=top-bar]"), "one top bar").toHaveCount(1);
  const bar = await box(page, "[data-shell=top-bar-row]");
  check(bar.height, `${route.name}: the top bar is 48 px`).toBe(48);
  check(Math.abs(bar.x - main.x) + Math.abs(bar.width - main.width), `${route.name}: the top bar spans the main view`).toBeLessThanOrEqual(NEAR);
  check(Math.abs(bar.y - main.y), `${route.name}: the top bar is the first thing in the main view`).toBeLessThanOrEqual(NEAR);
  await check(page.locator("[data-shell=top-bar] [data-icon]"), `${route.name}: the place's icon`).toHaveCount(1);
  await check(page.locator("[data-shell=top-bar] h1"), `${route.name}: one title`).toHaveCount(1);

  const actions = page.locator("[data-shell=top-bar-actions]");
  if ((await actions.count()) === 0) return;
  const right = await box(page, "[data-shell=top-bar-actions]");
  // The row's right padding is 12 px.
  check(Math.abs(right.x + right.width - (bar.x + bar.width - 12)), `${route.name}: the actions end at the bar's right`).toBeLessThanOrEqual(NEAR);
  const order = await actions.evaluate((el) =>
    [...el.querySelectorAll("[data-primary-action], [aria-haspopup=menu]")].map((n) => (n.hasAttribute("data-primary-action") ? "primary" : "menu")),
  );
  const primary = order.indexOf("primary");
  const menu = order.lastIndexOf("menu");
  if (primary >= 0) check(primary, `${route.name}: the primary action comes first`).toBe(0);
  if (primary >= 0 && menu >= 0) check(primary, `${route.name}: the primary action before the ⋮`).toBeLessThan(menu);
}

/**
 * The title and the icon are the ones of the row the sidebar lights up. In the editor the sidebar is
 * the editor's sections: it lights up the section, and the title stays the place the editor belongs to.
 */
async function checkPlace(page: Page, route: AppRoute) {
  const rows = page.locator("[data-shell=nav] [aria-current=page], [data-shell=panel-foot] [aria-current=page]").locator("visible=true");
  await check(rows, `${route.name}: the sidebar lights up one row`).toHaveCount(1);
  if ((await rows.count()) !== 1) return;
  const label = (await rows.getAttribute("title")) ?? "";
  if (route.kind === "editor") {
    const place = route.path(world).startsWith("/teams") ? "Teams" : "Event types";
    check(label, `${route.name}: lights up ${route.place}`).toBe(route.place);
    await check(page.locator("[data-shell=top-bar] h1"), `${route.name}: the title is ${place}`).toHaveText(place);
    return;
  }
  const icon = await rows.locator("[data-icon]").getAttribute("data-icon");
  await check(page.locator("[data-shell=top-bar] h1"), `${route.name}: the title is the lit row's name`).toHaveText(label);
  await check(page.locator("[data-shell=top-bar] [data-icon]"), `${route.name}: the icon is the lit row's`).toHaveAttribute("data-icon", icon ?? "");
  if (route.place) check(label, `${route.name}: lights up ${route.place}`).toBe(route.place);
}

/**
 * The content's right edge: where a list's gutter or a form's column ends. The bars' own contents (a tab row's end
 * slot, the save footer's buttons) end there too.
 */
async function contentRight(page: Page) {
  const content = await box(page, "[data-shell=content]");
  return content.x + content.width;
}

/**
 * Nothing in the content reaches past its right edge (a table, a row, a filter). The members' availability is the
 * one table that scrolls sideways in a box of its own (`data-scroll-box`): there the box is what must fit.
 */
async function checkOverflow(page: Page, route: AppRoute) {
  const right = await contentRight(page);
  const over = await page.locator("[data-shell=content] [role=table], [data-shell=content] table, [data-shell=content] [data-filter-row]").evaluateAll(
    (els, edge) =>
      els
        .filter((el) => (el as HTMLElement).offsetParent !== null)
        .map((el) => {
          // The box stands in for what it holds only when it really scrolls sideways; a box that clips or lets its
          // content show past it is measured like any other element.
          const box = el.closest("[data-scroll-box]");
          const scrolls = box !== null && ["auto", "scroll"].includes(getComputedStyle(box).overflowX);
          return { el, end: (scrolls ? box : el).getBoundingClientRect().right };
        })
        .filter(({ end }) => end > edge + 1)
        .map(({ el, end }) => `${el.getAttribute("aria-label") ?? el.tagName} ends at ${Math.round(end)}`),
    right,
  );
  check(over, `${route.name}: nothing runs past the content's right edge (${Math.round(right)})`).toEqual([]);
}

/** The tab row's end slot and the save footer's last button end on the content's right edge; every editor has Cancel. */
async function checkBarsReach(page: Page, route: AppRoute) {
  const right = await contentRight(page);
  const end = page.locator("[data-shell=view-row-end]").locator("visible=true");
  if ((await end.count()) > 0) {
    const b = await end.first().boundingBox();
    if (b) check(Math.abs(b.x + b.width - right), `${route.name}: the tab row's end slot ends on the content's edge (${Math.round(right)}, got ${Math.round(b.x + b.width)})`).toBeLessThanOrEqual(NEAR);
  }
  const footer = page.locator("[data-shell=save-footer]");
  if ((await footer.count()) === 0) return;
  await check(footer.locator("[data-save-cancel]"), `${route.name}: the save footer has Cancel`).toHaveCount(1);
  // The footer's Save is the page's only Save: no part of the editor saves on its own.
  const saves = await page.locator("[data-shell=content] button, [data-shell=content] a").evaluateAll((els) =>
    els
      .filter((el) => (el as HTMLElement).offsetParent !== null && !el.closest("[data-shell=save-footer]"))
      .map((el) => (el.textContent ?? "").trim())
      .filter((text) => /^Save\b/.test(text)),
  );
  check(saves, `${route.name}: Save is only in the save footer`).toEqual([]);
  const last = await footer.locator("button, a").last().boundingBox();
  if (last) check(Math.abs(last.x + last.width - right), `${route.name}: the save footer's buttons end on the content's edge (${Math.round(right)}, got ${Math.round(last.x + last.width)})`).toBeLessThanOrEqual(NEAR);
  const box1 = async (l: ReturnType<Page["locator"]>) => ((await l.count()) > 0 ? l.first().boundingBox() : null);
  const cancel = await box1(footer.locator("[data-save-cancel]"));
  const save = await box1(footer.locator("[data-sheet-action]"));
  if (cancel && save) check(Math.abs(cancel.height - save.height), `${route.name}: Cancel is a button the height of Save`).toBeLessThanOrEqual(NEAR);
}

/**
 * A number or a time in a table is never cut, nor is a cell that wraps its value (`data-wrap`: an app's scopes), nor
 * anything in it.
 */
async function checkNumbers(page: Page, route: AppRoute) {
  const cut = await page.locator("[role=cell].tabular-nums, td.tabular-nums, [role=cell][data-wrap]").evaluateAll((cells) =>
    cells
      .filter((c) => (c as HTMLElement).offsetParent !== null)
      .filter((c) => [c, ...c.querySelectorAll("*")].some((el) => el.scrollWidth > el.clientWidth + 1))
      .map((c) => c.textContent ?? ""),
  );
  check(cut, `${route.name}: no number, time or wrapped value is cut`).toEqual([]);
}

/**
 * A table row is one line of cells: it has no more cells shown than its grid has columns, so no cell (the chevron's,
 * on a row without one) drops to a blank second line.
 */
async function checkRowLines(page: Page, route: AppRoute) {
  const spilled = await page.locator("[data-shell=main] [role=table] [role=row]").evaluateAll((rows) =>
    rows
      .filter((r) => (r as HTMLElement).offsetParent !== null && getComputedStyle(r).display === "grid")
      .filter((r) => {
        const columns = getComputedStyle(r).gridTemplateColumns.split(" ").length;
        const cells = [...r.children].filter((c) => getComputedStyle(c).display !== "none" && getComputedStyle(c).position !== "absolute");
        return cells.length > columns;
      })
      .map((r) => `${r.closest("[role=table]")?.getAttribute("aria-label")}: ${(r.textContent ?? "").trim().slice(0, 40)}`),
  );
  check([...new Set(spilled)], `${route.name}: a table row's cells stay on its one line`).toEqual([]);
}

/** A read-only value (an endpoint, where the keys are set) is shown whole: it wraps, never scrolls inside its field. */
async function checkReadOnly(page: Page, route: AppRoute) {
  const cut = await page.locator("[data-shell=main], [data-shell=sheet]").evaluateAll((roots) =>
    roots.flatMap((root) =>
      [...root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input[readonly]:not([disabled]):not([type=hidden]), textarea[readonly]:not([disabled])")]
        .filter((f) => f.offsetParent !== null)
        .filter((f) => f.scrollWidth > f.clientWidth + 1 || f.scrollHeight > f.clientHeight + 1)
        .map((f) => f.id || f.getAttribute("aria-label") || f.value.slice(0, 30)),
    ),
  );
  check(cut, `${route.name}: a read-only value shows whole`).toEqual([]);
}

/**
 * Phone rules: a page below its place names itself in the top bar (the back arrow names the place); a row's action
 * sits under its text, from the same left edge; a row's meta line (type, switches, ⋮) is one line; a filter row's
 * controls are full width, or half for a pair.
 */
async function checkPhone(page: Page, route: AppRoute) {
  const back = page.locator("[data-shell=top-bar] a[aria-label^='Back to']").locator("visible=true");
  if ((await back.count()) > 0) {
    const title = page.locator("[data-shell=phone-title]");
    await check(title, `${route.name}: the top bar names the page itself on a phone`).toBeVisible();
    check(((await title.textContent().catch(() => "")) ?? "").trim(), `${route.name}: the phone title has the page's name`).not.toBe("");
  }
  // boundingBox() waits for its element, so each one is asked only when it is there.
  const action = page.locator("[data-shell=top-bar] [data-primary-action]").locator("visible=true");
  const primary = (await action.count()) > 0 ? await action.first().boundingBox() : null;
  if (primary) check(primary.width, `${route.name}: the bar's primary action is its icon alone on a phone`).toBeLessThanOrEqual(40);
  const rows = await page.locator("[data-row-action]").evaluateAll((actions) =>
    actions.map((a) => {
      const text = a.parentElement?.querySelector("[data-row-text]")?.getBoundingClientRect();
      const r = a.getBoundingClientRect();
      return text ? { under: r.top >= text.bottom - 1, left: Math.abs(r.left - text.left) <= 1 } : { under: false, left: false };
    }),
  );
  rows.forEach((r, i) => check(r, `${route.name}: row ${i + 1}'s action sits under its text`).toEqual({ under: true, left: true }));
  const lines = await page.locator("[data-meta-line]").evaluateAll((grids) =>
    grids.map((g) => {
      const centres = [...g.children].slice(1).map((c) => {
        const r = c.getBoundingClientRect();
        return r.top + r.height / 2;
      });
      return Math.max(...centres) - Math.min(...centres);
    }),
  );
  lines.forEach((spread, i) => check(spread, `${route.name}: row ${i + 1}'s meta is one line`).toBeLessThanOrEqual(2));
  // A row's ⋮ stays on the row's first line, beside its name, not alone under the row.
  const menus = await page.locator("[data-row-menu]").evaluateAll((menus) =>
    menus
      .filter((m) => (m as HTMLElement).offsetParent !== null)
      .map((m) => Math.abs(m.getBoundingClientRect().top - (m.parentElement?.getBoundingClientRect().top ?? 0))),
  );
  menus.forEach((gap, i) => check(gap, `${route.name}: row ${i + 1}'s ⋮ is on its first line`).toBeLessThanOrEqual(16));
  const filters = await page.locator("[data-filter-row]").evaluateAll((groups) =>
    groups.flatMap((g) => {
      const full = g.getBoundingClientRect().width;
      return [...g.children]
        .map((c) => c.getBoundingClientRect().width)
        .filter((w) => w > 0 && Math.abs(w - full) > 1 && Math.abs(w - (full - 8) / 2) > 1)
        .map((w) => Math.round(w));
    }),
  );
  check(filters, `${route.name}: filters are full width or half`).toEqual([]);
}

/**
 * Fields and controls (ui-shell.md §7): every field (text, number, textarea, select, searchable list, date) has one
 * look — the text field's border, corners and background — and a field that opens a list ends with the one chevron
 * (⌄, never ⇕). A checkbox only picks items from a list (`data-pick-list`); one setting on or off is a switch. Filter
 * chips (`data-chip`) and read-only values are their own kinds.
 */
const FIELDS =
  "[data-shell=content] :is([data-slot=input], [data-slot=textarea], [data-slot=select-trigger], [data-slot=combobox-trigger], [data-slot=date-picker-trigger], [data-slot=input-group])";

async function checkFields(page: Page, route: AppRoute) {
  const looks = await page.locator(FIELDS).evaluateAll((els) =>
    els
      // A field group (a prefix and its input) is one field: its own box is measured, not the input inside it.
      .filter((el) => (el as HTMLElement).offsetParent !== null && !el.closest("[data-chip]") && !el.parentElement?.closest("[data-slot=input-group]"))
      .filter((el) => !(el as HTMLInputElement).readOnly && !(el as HTMLInputElement).disabled)
      .filter((el) => el.getAttribute("aria-invalid") !== "true" && !el.contains(document.activeElement))
      .map((el) => {
        const cs = getComputedStyle(el);
        return `${cs.borderTopStyle} ${cs.borderTopColor} ${cs.borderTopLeftRadius} ${cs.backgroundColor}`;
      }),
  );
  check([...new Set(looks)].length, `${route.name}: one field look (${[...new Set(looks)].join(" | ")})`).toBeLessThanOrEqual(1);
  await check(page.locator("[data-shell=content] .lucide-chevrons-up-down"), `${route.name}: a list field ends with ⌄, not ⇕`).toHaveCount(0);
  const loose = await page.locator("[data-shell=content] [role=checkbox]").evaluateAll((boxes) =>
    boxes
      .filter((b) => (b as HTMLElement).offsetParent !== null && !b.closest("[data-pick-list]"))
      .map((b) => b.id || b.getAttribute("aria-label") || (b.closest("[data-slot=field]")?.textContent ?? "").trim().slice(0, 40)),
  );
  check(loose, `${route.name}: a checkbox only picks from a list; one setting is a switch`).toEqual([]);
}

/**
 * What a page says (ui-shell.md §7, §3): a table cell under a named column is never blank (an empty value shows the
 * empty mark "—"; a picture with a name, such as a day's bar in the members' availability, is a value);
 * a select's hint describes the select (never "Leave empty", which is a text field's); a short piece
 * of code in running text (`?company=ACME`) never breaks over two lines, so nothing like a lone "?" ends a line.
 */
async function checkContent(page: Page, route: AppRoute) {
  const blank = await page.locator("[data-shell=main] [role=table]").evaluateAll((tables) =>
    tables.flatMap((table) => {
      const rows = [...table.querySelectorAll(":scope [role=row]")];
      const heads = [...(rows[0]?.querySelectorAll("[role=columnheader]") ?? [])].map((h) => (h.textContent ?? "").trim());
      // A column of actions (Open, Retry…) is left empty on a row with none; only columns of values need the mark.
      // A row's own heading (the member in a grid of days) has a column heading too: cells and headings stay aligned.
      const body = rows.slice(1).map((row) => [...row.querySelectorAll(":scope > [role=rowheader], :scope > [role=cell]")] as HTMLElement[]);
      const actions = new Set(heads.map((_, i) => i).filter((i) => body.some((cells) => cells[i]?.querySelector("button, a, [role=switch]"))));
      return body.flatMap((cells) =>
        cells
          .map((cell, i) => ({ cell, head: actions.has(i) ? "" : heads[i] }))
          .filter(({ cell, head }) => head && cell.offsetParent !== null && cell.getBoundingClientRect().width > 0)
          .filter(({ cell }) => !(cell.innerText ?? "").trim() && !cell.querySelector('img, svg, [role=img][aria-label]:not([aria-label=""]):not([aria-hidden=true]), [role=switch], button, input'))
          .map(({ head }) => `${table.getAttribute("aria-label")}: ${head}`),
      );
    }),
  );
  check([...new Set(blank)], `${route.name}: no blank table cell (the empty mark instead)`).toEqual([]);
  const selectHints = await page.locator("[data-shell=main] :is([data-slot=select-trigger], [data-slot=combobox-trigger])[id]").evaluateAll((fields) =>
    fields
      .map((f) => document.getElementById(`${f.id}-hint`)?.textContent ?? "")
      .filter((hint) => /leave (it )?empty|leer lassen/i.test(hint)),
  );
  check(selectHints, `${route.name}: a select's hint describes the select`).toEqual([]);
  const broken = await page.locator("[data-shell=main] code, [data-shell=sheet] code").evaluateAll((codes) =>
    codes
      .filter((c) => (c as HTMLElement).offsetParent !== null && (c.textContent ?? "").length <= 32 && c.getClientRects().length > 1)
      .map((c) => c.textContent),
  );
  check(broken, `${route.name}: short code stays on one line`).toEqual([]);
  // Without its column's heading (a narrow list), a count says what it counts: "3 this week", never "3"
  // (`data-count`: a routing form's responses, "Responses · 30 days 0").
  const bare = await page.locator("[data-week], [data-count]").evaluateAll((figures) =>
    figures.filter((f) => {
      const head = f.closest("section")?.querySelector<HTMLElement>("[data-list-head]");
      return (f as HTMLElement).offsetParent !== null && !head?.offsetParent && /^\s*\d+\s*$/.test((f as HTMLElement).innerText);
    }).length,
  );
  check(bare, `${route.name}: a count without its column's heading says what it counts`).toBe(0);
  // A picture shows: a seeded profile picture (Sam Lee) is drawn, not left blank.
  const unloaded = await page.locator("[data-shell=main] img").evaluateAll((imgs) =>
    (imgs as HTMLImageElement[]).filter((i) => i.offsetParent !== null && i.complete && i.naturalWidth === 0).map((i) => i.alt || i.src.slice(0, 40)),
  );
  check(unloaded, `${route.name}: every picture loads`).toEqual([]);
  // A section's add button sits at the end of its heading's line.
  const loose = await page.locator("[data-shell=main] [data-section-add]").evaluateAll((adds) => adds.filter((a) => !a.closest("[data-section-head]")).length);
  check(loose, `${route.name}: a section's add button is on its heading's line`).toBe(0);
  // ...and keeps off the line under it (the section's description): the heading's line is as tall as the button.
  const covering = await page.locator("[data-shell=main] [data-section-head] [data-section-add]").evaluateAll((adds) =>
    adds
      .filter((a) => (a as HTMLElement).offsetParent !== null)
      .flatMap((a) => {
        const next = a.closest("[data-section-head]")?.nextElementSibling as HTMLElement | null | undefined;
        if (!next || next.offsetParent === null) return [];
        const over = a.getBoundingClientRect().bottom - next.getBoundingClientRect().top;
        return over > 1 ? [`${(a.textContent ?? "").trim()} covers ${Math.round(over)} px`] : [];
      }),
  );
  check(covering, `${route.name}: a section's add button keeps off its description`).toEqual([]);
}

/**
 * Focus (ui-shell.md §7): a focused field shows one ring, its foreground border; the page's outline ring is for
 * buttons and links, not drawn around a field as well.
 */
async function checkFocus(page: Page, route: AppRoute) {
  const field = page.locator(`${FIELDS.replaceAll("[data-shell=content]", "[data-shell=main]")}, [data-shell=sheet] :is([data-slot=input], [data-slot=textarea])`).locator("visible=true");
  const usable = field.and(page.locator(":not([readonly]):not([disabled]):not([aria-invalid=true])"));
  if ((await usable.count()) === 0) return;
  const target = usable.first();
  // A field group is focused through its input; the group carries the look.
  const input = (await target.getAttribute("data-slot")) === "input-group" ? target.locator("input").first() : target;
  await input.focus();
  const look = await target.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { outline: cs.outlineStyle === "none" || parseFloat(cs.outlineWidth) === 0 ? "none" : `${cs.outlineStyle} ${cs.outlineWidth}`, ring: cs.boxShadow };
  });
  check(look.outline, `${route.name}: a focused field draws no outline beside its border`).toBe("none");
  await input.blur();
}

/**
 * A sheet's footer: its way back to the page under it (Cancel, or Close on a sheet that edits nothing) beside its
 * action, the same height; its buttons keep off the bar's edges (and so off the screen's foot on a phone).
 */
const SHEET_FOOT_GAP = 6;
async function checkSheet(page: Page, route: AppRoute) {
  const foot = page.locator("[data-shell=sheet-foot]").locator("visible=true");
  if ((await foot.count()) === 0 || (await foot.locator("[data-sheet-action]").count()) === 0) return;
  await check(foot.locator("[data-sheet-cancel]"), `${route.name}: the sheet has Cancel or Close`).toHaveCount(1);
  const cancel = await foot.locator("[data-sheet-cancel]").first().boundingBox().catch(() => null);
  const action = await foot.locator("[data-sheet-action]").first().boundingBox().catch(() => null);
  if (cancel && action) check(Math.abs(cancel.height - action.height), `${route.name}: the sheet's Cancel or Close is the height of its action`).toBeLessThanOrEqual(NEAR);
  const flush = await foot.first().evaluate((bar, gap) => {
    const b = bar.getBoundingClientRect();
    const top = b.top + parseFloat(getComputedStyle(bar).borderTopWidth);
    return [...bar.querySelectorAll<HTMLElement>("a, button")]
      .filter((el) => el.offsetParent !== null)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { name: (el.textContent ?? "").trim() || el.getAttribute("aria-label"), gap: Math.round(Math.min(r.top - top, b.bottom - r.bottom, r.left - b.left, b.right - r.right)) };
      })
      .filter((g) => g.gap < gap);
  }, SHEET_FOOT_GAP);
  check(flush, `${route.name}: the sheet's footer buttons keep ${SHEET_FOOT_GAP} px off the bar's edges`).toEqual([]);
}

/**
 * The event type editor's column (1440): a select or list field fills its line to the 600 px column's edge (an add
 * row's select up to its Add button); a hint sits under its label, never under a field; the section's heading sits
 * where every section's does, with or without an add button beside it.
 */
const EDITOR_HEADING_TOP = 0;
async function checkEditorColumn(page: Page, route: AppRoute) {
  const short = await page.locator("[data-field-control]").evaluateAll((cols) =>
    cols.flatMap((col) => {
      const edge = col.getBoundingClientRect().right;
      return [...col.querySelectorAll("[data-slot=select-trigger], [data-slot=combobox-trigger]")]
        .filter((t) => (t as HTMLElement).offsetParent !== null && t.getBoundingClientRect().width >= 160)
        .map((t) => {
          const line = t.parentElement && getComputedStyle(t.parentElement).display === "flex" ? t.parentElement : t;
          const right = Math.max(...[...(line === t ? [t] : line.children)].map((c) => c.getBoundingClientRect().right));
          return { id: t.id || t.getAttribute("aria-label"), gap: Math.round(edge - right) };
        })
        .filter((g) => Math.abs(g.gap) > 1);
    }),
  );
  check(short, `${route.name}: select fields reach the column's edge`).toEqual([]);
  // A row's hint is under the row's name or its switch's label, never under a field (an item of a list, a question
  // or a location, stacks its own fields like a settings form).
  const loose = await page.locator("[data-field-control] [data-slot=field-description]").evaluateAll((hints) =>
    hints.filter((h) => (h as HTMLElement).offsetParent !== null && !h.closest("[data-slot=field-content], li")).map((h) => (h.textContent ?? "").slice(0, 40)),
  );
  check(loose, `${route.name}: hints sit under their labels`).toEqual([]);
  // Measured from the section's own top, so a managed copy's notice above it moves both alike.
  const top = await page.locator("[data-shell=content] section:not([hidden])").evaluateAll((sections) => {
    const s = sections.find((el) => (el as HTMLElement).offsetParent !== null && el.querySelector("h2"));
    return s ? Math.round(s.querySelector("h2")!.getBoundingClientRect().top - s.getBoundingClientRect().top) : null;
  });
  if (top !== null) check(top, `${route.name}: the section's heading sits where every section's does`).toBe(EDITOR_HEADING_TOP);
}

/**
 * A row of tabs that scrolls sideways (a phone) shows that it hides more: each edge that hides tabs carries the sign of
 * more (a fade under a chevron), never a label cut off at the edge with nothing to say there is more.
 */
async function checkTabRows(page: Page, route: AppRoute) {
  const unmarked = await page.locator("[data-shell=view-row], [data-scroll-row]").evaluateAll((rows) =>
    rows.flatMap((row) =>
      [row, ...row.querySelectorAll<HTMLElement>("*")]
        .filter((el) => {
          const x = getComputedStyle(el).overflowX;
          return (x === "auto" || x === "scroll") && (el as HTMLElement).offsetParent !== null && el.scrollWidth > el.clientWidth + 1;
        })
        .flatMap((el) => {
          const hidden = { start: el.scrollLeft > 1, end: el.scrollWidth - el.clientWidth - el.scrollLeft > 1 };
          const label = el.querySelector("nav")?.getAttribute("aria-label") ?? el.getAttribute("data-shell") ?? "row";
          return (["start", "end"] as const)
            .filter((edge) => hidden[edge] && !el.parentElement?.querySelector(`:scope > [data-scroll-more=${edge}]`))
            .map((edge) => `${label}: ${edge}`);
        }),
    ),
  );
  check(unmarked, `${route.name}: a tab row that hides tabs shows it at that edge`).toEqual([]);
}

/**
 * An address or a username (an email, a /path, a host such as calendars.example.org:5232) is one word: it wraps whole
 * onto its own line, or is cut with "…" and its full text in a title, never broken inside, letters on two lines.
 */
async function checkIdentifiers(page: Page, route: AppRoute) {
  // The page and a sheet open over it (a booking's): a sheet is drawn outside the main view.
  const broken = await page.locator("[data-shell=main], [data-shell=sheet]").evaluateAll((roots) => {
    const out: string[] = [];
    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!parent || parent.offsetParent === null || parent.closest("code, pre, textarea, input, [contenteditable], [data-read-only-twin]")) continue;
        for (const m of (node.textContent ?? "").matchAll(
          /[^\s@]+@[^\s@]+\.[a-z]{2,}|(?<![\w.:/])\/[a-z0-9][\w.-]*(?:\/[\w.-]+)*|(?<![\w.@-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\b|(?<![\w.@-])[a-z][a-z0-9-]*:\d{2,5}\b/gi,
        )) {
          const range = document.createRange();
          range.setStart(node, m.index);
          range.setEnd(node, m.index + m[0].length);
          const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
          if (lines.size > 1) out.push(m[0]);
        }
      }
    }
    return out;
  });
  check(broken, `${route.name}: no address or username breaks inside`).toEqual([]);
}

/**
 * One label look for a field (text, number, textarea, select, date) on every signed-in page: the settings form's small
 * grey label (ui-shell.md §7), never a bold dark one. The event type editor's row titles (`data-row-label`: the
 * setting's name on its own row, beside its control) are headings of a kind, not field labels.
 */
const FIELD_CONTROL =
  "input:not([type=checkbox]):not([type=radio]):not([type=hidden]), textarea, [data-slot=select-trigger], [data-slot=combobox-trigger], [data-slot=date-picker-trigger]";
async function checkLabels(page: Page, route: AppRoute) {
  const result = await page.locator("[data-shell=content]").first().evaluate((content, controls) => {
    const look = (el: Element) => {
      const cs = getComputedStyle(el);
      return `${cs.fontSize} ${cs.fontWeight} ${cs.color}`;
    };
    const probe = document.createElement("label");
    probe.className = "text-xs text-muted-foreground";
    content.append(probe);
    const expected = look(probe);
    probe.remove();
    const odd = [...content.querySelectorAll("label[for]")]
      .filter((l) => (l as HTMLElement).offsetParent !== null && !l.hasAttribute("data-row-label"))
      .filter((l) => document.getElementById(l.getAttribute("for") ?? "")?.matches(controls))
      .filter((l) => look(l) !== expected)
      .map((l) => `${(l.textContent ?? "").trim().slice(0, 30)} (${look(l)})`);
    return { expected, odd };
  }, FIELD_CONTROL);
  check(result.odd, `${route.name}: field labels look like every form's (${result.expected})`).toEqual([]);
}

/**
 * A control drawn off says why (ui-shell.md §8): it is disabled, and one of the lines that describe it is a visible
 * reason with text in it. The editor keeps its other sections in the page, hidden with their reasons: only what shows
 * is checked. The team's template locks settings on both sections of the managed copy, so those pages have some.
 */
async function checkLocked(page: Page, route: AppRoute) {
  const locked = page.locator("[data-locked]:visible");
  if (route.name.startsWith("manager-managed-copy")) check(await locked.count(), `${route.name}: the template's locked settings are off`).toBeGreaterThan(0);
  const silent = await locked.evaluateAll((controls) =>
    controls
      .filter((c) => {
        const reasons = (c.getAttribute("aria-describedby") ?? "").split(/\s+/).map((id) => (id ? document.getElementById(id) : null));
        const told = reasons.some((r) => r?.hasAttribute("data-locked-reason") && r.offsetParent !== null && !!r.textContent?.trim());
        return !told || !c.matches(":disabled, [aria-disabled=true]");
      })
      .map((c) => c.id || (c.textContent ?? "").trim().slice(0, 40)),
  );
  check(silent, `${route.name}: a control that is off is disabled and says why`).toEqual([]);
}

/** A switch in the top bar (an event type's Hidden) shows its name beside it at every width, not only to a screen reader. */
async function checkBarSwitches(page: Page, route: AppRoute) {
  const unnamed = await page.locator("[data-shell=top-bar] [role=switch]").evaluateAll((switches) =>
    switches
      .filter((s) => (s as HTMLElement).offsetParent !== null)
      .filter((s) => {
        const label = s.id ? document.querySelector(`label[for="${s.id}"]`) : s.closest("label");
        const r = label?.getBoundingClientRect();
        return !r || r.width <= 2 || r.height <= 2;
      })
      .map((s) => s.getAttribute("aria-label") ?? s.id),
  );
  check(unnamed, `${route.name}: a switch in the top bar shows its name`).toEqual([]);
}

/** The nav column a page shows: the app's, or the one that takes its place. */
const navOf = (route: AppRoute) => (route.kind === "editor" ? "editor" : route.path(world).startsWith("/settings") ? "settings" : "app");

test("every page keeps the shell's rules at 1440", async ({ browser }) => {
  for (const route of SIGNED_IN) {
    await test.step(route.name, async () => {
      const { context, page } = await open(browser, route, 1440);
      try {
        check(await visibleNavs(page), `${route.name}: one nav column`).toEqual([navOf(route)]);
        await check(page.locator("[data-shell=main] [data-shell=nav], [data-shell=main] [data-settings-nav]"), `${route.name}: no nav in the page`).toHaveCount(0);
        await checkWidth(page, route);
        await checkHeader(page, route);
        await checkPlace(page, route);
        await checkOverflow(page, route);
        await checkBarsReach(page, route);
        await checkNumbers(page, route);
        await checkRowLines(page, route);
        await checkReadOnly(page, route);
        await checkFields(page, route);
        await checkContent(page, route);
        await checkSheet(page, route);
        await checkFocus(page, route);
        await checkIdentifiers(page, route);
        await checkLocked(page, route);
        await checkLabels(page, route);
        if (route.kind === "editor") await checkEditorColumn(page, route);
      } catch (error) {
        // A page that cannot be measured at all is a failure of its own; the walk goes on.
        check(String(error), `${route.name} could be checked`).toBe("");
      } finally {
        await context.close();
      }
    });
  }
});

test("every page keeps the shell's rules at 390", async ({ browser }) => {
  for (const route of SIGNED_IN.filter((r) => !r.sheet)) {
    await test.step(route.name, async () => {
      const { context, page } = await open(browser, route, 390);
      try {
        check(await visibleNavs(page), `${route.name}: no nav column beside the page on a phone`).toEqual([]);
        await checkWidth(page, route);
        await checkHeader(page, route);
        await checkOverflow(page, route);
        await checkBarsReach(page, route);
        await checkNumbers(page, route);
        await checkRowLines(page, route);
        await checkReadOnly(page, route);
        await checkFields(page, route);
        await checkContent(page, route);
        await checkPhone(page, route);
        await checkTabRows(page, route);
        await checkIdentifiers(page, route);
        await checkLocked(page, route);
        await checkLabels(page, route);
        await checkBarSwitches(page, route);
        await page.getByRole("button", { name: "Open menu" }).click();
        await expect(page.getByRole("dialog")).toBeVisible();
        check(await visibleNavs(page), `${route.name}: the drawer holds the one nav`).toEqual([navOf(route)]);
        await checkPlace(page, route);
      } catch (error) {
        // A page that cannot be measured at all is a failure of its own; the walk goes on.
        check(String(error), `${route.name} could be checked`).toBe("");
      } finally {
        await context.close();
      }
    });
  }
});

/** A sheet covers the page on a phone, so the walk above skips it: here only the sheet is measured. */
test("every sheet keeps the sheet's rules at 390", async ({ browser }) => {
  for (const route of SIGNED_IN.filter((r) => r.sheet)) {
    await test.step(route.name, async () => {
      const { context, page } = await open(browser, route, 390);
      try {
        await expect(page.locator("[data-shell=sheet]").locator("visible=true")).toHaveCount(1);
        await checkSheet(page, route);
        await checkReadOnly(page, route);
      } catch (error) {
        check(String(error), `${route.name} could be checked`).toBe("");
      } finally {
        await context.close();
      }
    });
  }
});

/**
 * The pages that list calendars, accounts, members or bookers: each shows one of the long addresses below.
 * A sheet route (a booking's) is measured with its sheet.
 */
const LISTS_ADDRESSES = [
  // Calendars: a calendar named by its account's address (the one that comes with sign-in), a long host.
  "member-calendars",
  // Accounts.
  "admin-users",
  "admin-user",
  "member-settings",
  // Members (the team's availability, its hosts and the audit log name people, not their addresses).
  "admin-teams",
  "manager-team",
  "manager-team-members",
  "admin-team",
  // Bookers: the list with its details beside it from 1440, and a booking's sheet.
  "manager-bookings",
  "member-bookings",
  "admin-payment-booking",
] as const;

/**
 * A long address or username stays whole (ui-shell.md §5): the seeded world's are short, so this gives two people,
 * a team and the bookers names too long for a 390 px line, and the member a calendar on a long host where new bookings
 * go and the calendar that comes with signing in, named by the member's address (as a sign-in provider names it),
 * then walks every page that lists calendars, accounts, members or bookers at 390 and 1440, and puts the names back.
 */
test("a long address or username stays whole at 390 and 1440", async ({ browser }) => {
  const LONG = "maximiliana-fernandez-castellanos";
  const [manager] = await sql<{ email: string; username: string }>(`SELECT email, username FROM "user" WHERE id = $1`, [world.ids.manager]);
  const [member] = await sql<{ email: string; username: string }>(`SELECT email, username FROM "user" WHERE id = $1`, [world.ids.member]);
  const [team] = await sql<{ slug: string }>(`SELECT slug FROM team WHERE id = $1`, [world.team]);
  const attendees = await sql<{ id: string; email: string }>(`SELECT id, email FROM attendee`);
  const rename = (id: string, local: string) =>
    sql(`UPDATE "user" SET email = $2, username = $3 WHERE id = $1`, [id, `${local}@example.com`, local]);
  const memberLocal = `${LONG}-ruiz-${Date.now().toString(36)}`;
  await rename(world.ids.manager, `${LONG}-${Date.now().toString(36)}`);
  await rename(world.ids.member, memberLocal);
  await sql(`UPDATE team SET slug = $2 WHERE id = $1`, [world.team, `${LONG}-success-team-${Date.now().toString(36)}`]);
  await sql(`UPDATE attendee SET email = split_part(email, '@', 1) || '.${LONG}@example.com'`);
  // Never read: the calendars check no conflicts, and the walk books nothing.
  const stamp = Date.now().toString(36);
  const credential = `layout-long-host-${stamp}`;
  const signIn = `layout-sign-in-${stamp}`;
  await sql(`INSERT INTO credential (id, user_id, provider, label, encrypted_payload) VALUES ($1, $2, 'caldav', $3, 'x'), ($4, $2, 'oidc_caldav', $5, 'x')`, [
    credential,
    world.ids.member,
    `hana@calendars.${LONG}.example:5232`,
    signIn,
    `${memberLocal}@example.com`,
  ]);
  await sql(
    `INSERT INTO connected_calendar (id, credential_id, user_id, external_id, name) VALUES
      ($1, $1, $2, 'https://dav.example/work/', 'Work'), ($3, $3, $2, 'https://id.example/dav/calendars/me/', $4)`,
    [credential, world.ids.member, signIn, `${memberLocal}@example.com`],
  );
  const [destination] = await sql<{ id: string }>(`SELECT connected_calendar_id AS id FROM destination_calendar WHERE user_id = $1`, [world.ids.member]);
  await sql(
    `INSERT INTO destination_calendar (user_id, connected_calendar_id) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET connected_calendar_id = $2`,
    [world.ids.member, credential],
  );
  try {
    for (const width of [390, 1440]) {
      for (const name of LISTS_ADDRESSES) {
        const route = APP_ROUTES.find((r) => r.name === name)!;
        await test.step(`${name} at ${width}`, async () => {
          const { context, page } = await open(browser, route, width);
          try {
            // The page shows one of the long names (else it measures nothing here).
            await check(page.locator("[data-shell=main], [data-shell=sheet]").getByText(new RegExp(LONG)).locator("visible=true").first(), `${name}: shows a long name`).toBeVisible();
            await checkIdentifiers(page, route);
            await checkLocked(page, route);
          } finally {
            await context.close();
          }
        });
      }
    }
  } finally {
    await sql(`UPDATE "user" SET email = $2, username = $3 WHERE id = $1`, [world.ids.manager, manager.email, manager.username]);
    await sql(`UPDATE "user" SET email = $2, username = $3 WHERE id = $1`, [world.ids.member, member.email, member.username]);
    await sql(`UPDATE team SET slug = $2 WHERE id = $1`, [world.team, team.slug]);
    await sql(`UPDATE attendee a SET email = o.email FROM unnest($1::text[], $2::text[]) AS o(id, email) WHERE a.id = o.id`, [
      attendees.map((a) => a.id),
      attendees.map((a) => a.email),
    ]);
    if (destination) await sql(`UPDATE destination_calendar SET connected_calendar_id = $2 WHERE user_id = $1`, [world.ids.member, destination.id]);
    await sql(`DELETE FROM credential WHERE id = ANY($1)`, [[credential, signIn]]);
  }
});

/**
 * A read-only value (an endpoint, a key's hint) shows whole in a browser that cannot size a field to its text
 * (CSS `field-sizing`, which Firefox lacks): the field grows with its value by itself, never one line that scrolls.
 * Here Chromium is made such a browser by switching `field-sizing` off.
 */
test("a read-only value shows whole without field-sizing", async ({ browser }) => {
  for (const width of [390, 1440]) {
    // Payments shows where its keys are set and the webhook's endpoint, a long address in a field with Copy beside it.
    for (const name of ["admin-payments"]) {
      const route = APP_ROUTES.find((r) => r.name === name)!;
      await test.step(`${name} at ${width}`, async () => {
        const { context, page } = await open(browser, route, width);
        try {
          await page.addStyleTag({ content: "textarea, input { field-sizing: fixed !important; }" });
          await expect(page.locator("[data-shell=main] textarea[readonly]").first()).toBeVisible();
          await checkReadOnly(page, route);
        } finally {
          await context.close();
        }
      });
    }
  }
});

/**
 * The hour labels over a team's availability bars keep apart (a week on a phone has room for fewer), in the day and
 * the week view, from a phone to a wide screen: two that touch read as one number ("0006").
 */
test("the hour labels of a team's availability never touch", async ({ browser }) => {
  const route = SIGNED_IN.find((r) => r.name === "manager-team-availability")!;
  for (const width of [390, 768, 1024, 1440]) {
    for (const view of ["day", "week"]) {
      await test.step(`${view} at ${width}`, async () => {
        const { context, page } = await open(browser, { ...route, path: (w) => `${route.path(w)}&view=${view}` }, width);
        try {
          const days = await page.getByRole("table", { name: "Team availability" }).getByRole("columnheader").evaluateAll((headers) =>
            headers.flatMap((header) => {
              const shown = [...header.querySelectorAll<HTMLElement>("[data-hour]")]
                .filter((label) => label.offsetParent !== null && getComputedStyle(label).display !== "none")
                .map((label) => ({ hour: label.textContent ?? "", box: label.getBoundingClientRect() }));
              return shown.length ? [shown.map((label, i) => ({ hour: label.hour, gap: i ? label.box.left - shown[i - 1].box.right : null }))] : [];
            }),
          );
          expect(days.length, "a day column with hour labels").toBeGreaterThan(0);
          for (const day of days) {
            check(day[0]?.hour, `${view} at ${width}: a day starts with 00`).toBe("00");
            check(
              day.filter((label) => label.gap !== null && label.gap < 4).map((label) => `${label.hour} ${label.gap!.toFixed(1)} px after the one before`),
              `${view} at ${width}: hour labels at least 4 px apart`,
            ).toEqual([]);
          }
        } finally {
          await context.close();
        }
      });
    }
  }
});

/**
 * The text of a row's cell, as drawn: each text's box, cut where an ancestor up to the cell clips it (a cut name
 * ends at its "…"), against the next cell on the same line. A text wider than its column draws over the next one.
 */
async function checkColumnsApart(page: Page, label: string) {
  const touching = await page.locator("[data-shell=main] li > a, [data-shell=main] [role=row]").evaluateAll((rows) => {
    const drawn = (cell: Element) => {
      let left = Infinity;
      let right = -Infinity;
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        let { left: l, right: r } = range.getBoundingClientRect();
        for (let el = node.parentElement; el; el = el.parentElement) {
          if (getComputedStyle(el).overflowX !== "visible") {
            const clip = el.getBoundingClientRect();
            l = Math.max(l, clip.left);
            r = Math.min(r, clip.right);
          }
          if (el === cell) break;
        }
        if (r > l) [left, right] = [Math.min(left, l), Math.max(right, r)];
      }
      return { left, right };
    };
    return rows
      .filter((row) => (row as HTMLElement).offsetParent !== null && getComputedStyle(row).display === "grid")
      .flatMap((row) => {
        const cells = [...row.children]
          .filter((c) => getComputedStyle(c).display !== "none" && c.getBoundingClientRect().width > 0)
          .map((c) => ({ box: c.getBoundingClientRect(), text: drawn(c), name: (c.textContent ?? "").trim().slice(0, 30) }));
        return cells.flatMap((cell) => {
          // The cell that starts next to its right on the same line.
          const next = cells
            .filter((o) => o !== cell && o.box.left >= cell.box.right - 1 && o.box.top < cell.box.bottom && o.box.bottom > cell.box.top && o.text.left < Infinity)
            .sort((a, b) => a.box.left - b.box.left)[0];
          if (!next || cell.text.right === -Infinity) return [];
          const gap = next.text.left - cell.text.right;
          return gap < 4 ? [`"${cell.name}" ${gap.toFixed(1)} px from "${next.name}"`] : [];
        });
      });
  });
  check([...new Set(touching)], `${label}: a cell's text keeps 4 px from the next column`).toEqual([]);
}

/**
 * A booking's time keeps its column in the list (the widest is a 12-hour time with two-digit hours, "10:00 AM to
 * 10:15 AM"), in English and German, with the booking's details open beside the list and closed, from a tablet to
 * a wide screen.
 */
test("a booking row's time never runs into its title", async ({ browser }) => {
  const route = SIGNED_IN.find((r) => r.name === "manager-bookings")!;
  const [booking] = await sql<{ uid: string }>(
    `SELECT b.uid FROM booking b JOIN booking_host h ON h.booking_id = b.id WHERE h.user_id = $1 AND b.start_at > now() AND b.status = 'accepted' ORDER BY b.start_at LIMIT 1`,
    [world.ids.manager],
  );
  const [before] = await sql<{ locale: string; time_format: number }>(`SELECT locale, time_format FROM "user" WHERE id = $1`, [world.ids.manager]);
  try {
    for (const locale of ["en", "de"]) {
      await sql(`UPDATE "user" SET locale = $2, time_format = 12 WHERE id = $1`, [world.ids.manager, locale]);
      for (const width of [768, 1024, 1440]) {
        for (const pane of [false, true]) {
          const name = `${locale} at ${width}, details ${pane ? "open" : "closed"}`;
          await test.step(name, async () => {
            const { context, page } = await open(browser, { ...route, path: () => (pane ? `/bookings?booking=${booking.uid}` : "/bookings") }, width);
            try {
              await expect(page.locator("[data-shell=main] li > a").first()).toBeVisible();
              await checkColumnsApart(page, name);
            } finally {
              await context.close();
            }
          });
        }
      }
    }
  } finally {
    await sql(`UPDATE "user" SET locale = $2, time_format = $3 WHERE id = $1`, [world.ids.manager, before.locale, before.time_format]);
  }
});

/**
 * Signed-out pages (no shell): one card on the muted ground, centred across from 600 px and starting at the top
 * like the signed-in page's content (never centred down the page); on a phone the card is the page,
 * full width, square and down to the footer. A booking page keeps its way back to the host or team at every width.
 */
const SIGNED_OUT = APP_ROUTES.filter((r) => r.as === "booker");
const BACK_TO_HOST = new Set(["booker-event", "booker-team-event"]);

for (const width of [1440, 390]) {
  test(`every signed-out page is one card at ${width}`, async ({ browser }) => {
    for (const route of SIGNED_OUT) {
      await test.step(route.name, async () => {
        const { context, page } = await open(browser, route, width);
        try {
          const card = page.locator("[data-public-card]");
          await check(card, `${route.name}: one card`).toHaveCount(1);
          const b = await box(page, "[data-public-card]");
          const radius = await card.evaluate((el) => {
            const inner = el.querySelector("[data-slot=card]") ?? el;
            return parseFloat(getComputedStyle(inner).borderTopLeftRadius);
          });
          if (width < 600) {
            check({ x: Math.round(b.x), width: Math.round(b.width) }, `${route.name}: the card is the page on a phone`).toEqual({ x: 0, width });
            check(radius, `${route.name}: square on a phone`).toBe(0);
            const footer = await page.locator("footer").last().boundingBox();
            if (footer) check(Math.abs(b.y + b.height - footer.y), `${route.name}: the card reaches the footer`).toBeLessThanOrEqual(NEAR);
          } else {
            check(Math.abs(b.x - (width - b.x - b.width)), `${route.name}: the card is centred`).toBeLessThanOrEqual(NEAR);
            check(radius, `${route.name}: rounded`).toBeGreaterThan(0);
            const lead = await page.locator("main").first().evaluate((main) => {
              const first = [...main.children].find((c) => c.getBoundingClientRect().height > 0);
              return first ? first.getBoundingClientRect().top - main.getBoundingClientRect().top : 0;
            });
            check(lead, `${route.name}: the page starts at the top, like the signed-in page`).toBeLessThanOrEqual(48 + NEAR);
          }
          if (BACK_TO_HOST.has(route.name)) await check(page.locator("[data-public-back]"), `${route.name}: the way back to the host`).toBeVisible();
        } catch (error) {
          check(String(error), `${route.name} could be checked`).toBe("");
        } finally {
          await context.close();
        }
      });
    }
  });
}
