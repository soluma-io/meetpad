import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "./fixtures";
import { execSql, signUpAs } from "./helpers";
import { de, makeGerman } from "./i18n";

/**
 * The page a person gets where there is nothing, or where the server fails: one page in the app's look
 * and the reader's language (components/notice.tsx). A private, removed or never existing booking page,
 * booking or person answers the same, in words, title and status (404); an error answers 500.
 */

test.describe.configure({ timeout: 180_000 });

const base = new URL(process.env.E2E_BASE_URL ?? "http://localhost:3000");
const at = (host: string, path: string) => `${base.protocol}//${host}${base.port ? `:${base.port}` : ""}${path}`;

const EN = {
  title: "Not found",
  heading: "Page not found",
  body: "The link may be mistyped or no longer valid.",
  askSender: "Ask whoever sent it for a new one.",
  home: "Go to Home",
  error: "Something went wrong",
  errorBody: "Please try again in a moment.",
  retry: "Try again",
  unavailable: "Not available",
};
const DE = {
  title: de("booking", "meta.notFound"),
  heading: de("notice", "notFound.heading"),
  body: de("notice", "notFound.body"),
  askSender: de("notice", "notFound.askSender"),
  home: de("notice", "notFound.home"),
  error: de("notice", "error.heading"),
  errorBody: de("notice", "error.body"),
  retry: de("notice", "error.retry"),
  unavailable: de("booking", "unavailable.heading"),
};
type Words = typeof EN;

const stamp = Date.now().toString(36);
const username = `nf${stamp}`;
const teamSlug = `nfteam-link-${stamp}`;

test.beforeAll(async () => {
  // A host with a public event type and one that only opens with a single-use link.
  const userId = randomUUID();
  await execSql(
    `INSERT INTO "user" (id, organization_id, name, email, email_verified, username) VALUES ($1, 'default', 'Nora Host', $2, true, $3)`,
    [userId, `${username}@example.com`, username],
  );
  await execSql(
    `INSERT INTO event_type (id, organization_id, owner_user_id, title, slug, duration_minutes) VALUES ($1, 'default', $2, 'Intro call', 'intro', 30)`,
    [randomUUID(), userId],
  );
  await execSql(
    `INSERT INTO event_type (id, organization_id, owner_user_id, title, slug, duration_minutes, link_only) VALUES ($1, 'default', $2, 'Secret call', 'secret', 30, true)`,
    [randomUUID(), userId],
  );
  // A team (the host a member) with one event type, hosted by her, that only opens with its link.
  await execSql(`INSERT INTO team (id, organization_id, name, slug) VALUES ($1, 'default', 'Nora Team', $1)`, [teamSlug]);
  await execSql(`INSERT INTO membership (organization_id, team_id, user_id) VALUES ('default', $1, $2)`, [
    teamSlug,
    userId,
  ]);
  const teamTypeId = randomUUID();
  await execSql(
    `INSERT INTO event_type (id, organization_id, owner_user_id, team_id, scheduling_type, title, slug, duration_minutes, link_only) VALUES ($1, 'default', $2, $3, 'collective', 'Secret team call', 'secret', 30, true)`,
    [teamTypeId, userId, teamSlug],
  );
  await execSql(`INSERT INTO event_type_host (organization_id, event_type_id, user_id) VALUES ('default', $1, $2)`, [
    teamTypeId,
    userId,
  ]);
});

/** Every way a guest meets "nothing here" (a deleted host's booking link is a booking that is gone). */
const GUEST_PATHS = [
  "/nowhere/at/all",
  `/nobody${stamp}`,
  `/${username}/nope`,
  `/${username}/secret`,
  `/${username}/secret?link=not-a-link`,
  `/booking/${randomUUID()}`,
  `/booking/${randomUUID()}/decide`,
  `/team/nope${stamp}`,
  `/team/nope${stamp}/intro`,
  `/forms/${randomUUID()}`,
  "/front_door/login",
  "/organization_unavailable",
];

async function expectNotFound(page: Page, path: string, w: Words, signedIn: boolean) {
  const answer = await page.goto(path);
  expect.soft(answer?.status(), `${path} answers 404`).toBe(404);
  await expect(page.getByRole("heading", { name: w.heading }), path).toBeVisible();
  await expect(page.getByText(w.body, { exact: true }), path).toBeVisible();
  await expect(page, path).toHaveTitle(new RegExp(`^${w.title}`));
  // A guest is told what to do and is offered no sign-in, which is not for them; a person signed in goes Home.
  await expect(page.getByText(w.askSender, { exact: true }), path).toHaveCount(signedIn ? 0 : 1);
  await expect(page.getByRole("link", { name: w.home }), path).toHaveCount(signedIn ? 1 : 0);
  if (signedIn) await expect(page.getByRole("link", { name: w.home })).toHaveAttribute("href", "/home");
  for (const sign of ["/login", "/signup"]) await expect(page.locator(`main a[href^="${sign}"]`), path).toHaveCount(0);
}

async function guestIn(browser: Browser, locale: string) {
  const context = await browser.newContext({ locale });
  return { context, page: await context.newPage() };
}

/**
 * Records the notice's look (its ground, card and heading) in every frame the browser paints, from the first
 * frame that has the notice, for a second. A page must keep the look it is first drawn with.
 */
async function recordLooks(context: BrowserContext) {
  await context.addInitScript(() => {
    const look = () => {
      const main = document.querySelector("main")!;
      const card = main.querySelector("[data-notice]")!;
      return [main, card, card.querySelector("h1")!].map((el) => getComputedStyle(el)).map((s) => [s.backgroundColor, s.color]);
    };
    const w = window as unknown as { __look: () => string[][]; __looks: string[][][] };
    w.__look = look;
    w.__looks = [];
    let until = 0;
    // Before each frame is painted: nothing until the notice is there, then its look, for a second.
    const sample = () => {
      if (document.querySelector("main [data-notice] h1")) {
        until ||= performance.now() + 1000;
        w.__looks.push(look());
        if (performance.now() >= until) return;
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

/** The looks recordLooks saw, once its second is over, and the look the page ends with. */
async function looksOf(page: Page) {
  await page.waitForTimeout(1200);
  return page.evaluate(() => {
    const w = window as unknown as { __looks: string[][][]; __look: () => string[][] };
    return { looks: w.__looks, last: w.__look() };
  });
}

/** The ground of the page as drawn: what a visitor sees around the notice. */
const groundOf = (page: Page) => page.locator("main").first().evaluate((main) => getComputedStyle(main).backgroundColor);

for (const [label, locale, w] of [
  ["English", "en-US", EN],
  ["German", "de-DE", DE],
] as const) {
  test(`a guest gets the same page for every address with nothing at it, in ${label}`, async ({ browser }) => {
    const { context, page } = await guestIn(browser, locale);
    for (const path of GUEST_PATHS) {
      await expectNotFound(page, path, w, false);
      await expect(page.locator("html")).toHaveAttribute("lang", locale.slice(0, 2));
    }
    await context.close();
  });
}

test("a page that exists only with its link answers exactly like one that never existed", async ({ browser }) => {
  const { context, page } = await guestIn(browser, "en-US");
  const seen = async (path: string) => {
    const answer = await page.goto(path);
    return { status: answer?.status(), title: await page.title(), text: await page.locator("body").innerText() };
  };
  const never = await seen(`/${username}/never${stamp}`);
  expect(never.status).toBe(404);
  expect(await seen(`/${username}/secret`)).toEqual(never);
  expect(await seen(`/${username}/secret?link=not-a-link`)).toEqual(never);
  // Not even the page's source names the event type or its host (its title used to).
  for (const path of [`/${username}/secret`, `/${username}/secret?link=not-a-link`]) {
    const source = await (await page.request.get(path)).text();
    expect(source, path).not.toContain("Secret call");
    expect(source, path).not.toContain("Nora Host");
  }
  // A removed person (or one who never was) and their booking: the same page again.
  expect(await seen(`/gone${stamp}`)).toEqual(never);
  expect(await seen(`/booking/${randomUUID()}`)).toEqual(never);
  await context.close();
});

test("a team's page that exists only with its link answers exactly like one that never existed", async ({ browser }) => {
  const { context, page } = await guestIn(browser, "en-US");
  const seen = async (path: string) => {
    const answer = await page.goto(path);
    return { status: answer?.status(), title: await page.title(), text: await page.locator("body").innerText() };
  };
  const never = await seen(`/team/${teamSlug}/never${stamp}`);
  expect(never.status).toBe(404);
  expect(never.text).toContain(EN.heading);
  expect(await seen(`/team/${teamSlug}/secret`)).toEqual(never);
  expect(await seen(`/team/${teamSlug}/secret?link=not-a-link`)).toEqual(never);
  for (const path of [`/team/${teamSlug}/secret`, `/team/${teamSlug}/secret?link=not-a-link`]) {
    const source = await (await page.request.get(path)).text();
    expect(source, path).not.toContain("Secret team call");
    expect(source, path).not.toContain("Nora Team");
  }
  await context.close();
});

test("a page with nothing at it names the tab once", async ({ page }) => {
  // The outermost page (no group around it) and a group's (a booking that is gone): one <title> each as sent.
  for (const path of ["/nowhere/at/all", `/booking/${randomUUID()}`]) {
    const source = await (await page.request.get(path)).text();
    expect(source.match(/<title[\s>]/g) ?? [], path).toHaveLength(1);
    await page.goto(path);
    await expect(page, path).toHaveTitle(/^Not found · /);
  }
  // The outermost page stays so. (In a group the page's own metadata title follows once the page runs, after
  // the notice's, which names the tab: only the root not-found may set metadata.)
  await page.goto("/nowhere/at/all");
  await expect(page.locator("title")).toHaveCount(1);
});

test("the page a booking page shows in an embed is the same page, without the footer", async ({ browser }) => {
  const { context, page } = await guestIn(browser, "de-DE");
  const answer = await page.goto(`/${username}/secret?embed=1`);
  expect(answer?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: DE.heading })).toBeVisible();
  await expect(page.locator("footer")).toHaveCount(0);
  await context.close();
});

test("the sign-up site's unknown addresses get the same page", async ({ browser, browserName }) => {
  test.skip(!process.env.E2E_SELF_SERVE, "needs SELF_SERVE_URL (CI's E2E job)");
  test.skip(browserName !== "chromium", "*.localhost resolves to this machine in Chromium");
  const front = new URL(process.env.SELF_SERVE_URL ?? "http://meet.localhost/start");
  const { context, page } = await guestIn(browser, "de-DE");
  await expectNotFound(page, `${front.origin}${front.pathname}/nowhere`, DE, false);
  await context.close();
});

test("a person signed in gets the page inside the app, in their language, with the way Home", async ({ page }) => {
  const email = await signUpAs(page, "user", "Mia Member", "nfm");
  await makeGerman(email);
  const other = `nfteam${stamp}`;
  await execSql(`INSERT INTO team (id, organization_id, name, slug) VALUES ($1, 'default', 'Closed team', $1)`, [
    other,
  ]);
  for (const path of [
    `/event-types/${randomUUID()}`,
    `/teams/${other}`,
    `/teams/${randomUUID()}`,
    `/routing-forms/${randomUUID()}`,
  ]) {
    await expectNotFound(page, path, DE, true);
    // The app's own frame: its sidebar (or the menu button on a phone) and the top bar.
    await expect(page.locator('[data-shell="top-bar"]'), path).toBeVisible();
  }
  // A team that exists but is not theirs reads like one that does not.
  const seen = async (path: string) => {
    const answer = await page.goto(path);
    return {
      status: answer?.status(),
      title: await page.title(),
      text: await page.locator('[data-shell="content"]').innerText(),
    };
  };
  expect(await seen(`/teams/${other}`)).toEqual(await seen(`/teams/missing${stamp}`));
  // Outside the app's own pages: a booking link that is gone, an address nothing answers.
  for (const path of [`/booking/${randomUUID()}`, "/nowhere/at/all", "/bookings/not/a/page"])
    await expectNotFound(page, path, DE, true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/event-types/${randomUUID()}`);
  await expect(page.getByRole("button", { name: de("shell", "chrome.openMenu") })).toBeVisible();
});

test.describe("when the server fails", () => {
  test.skip(!process.env.E2E_MULTI_TENANT, "needs a server with MULTI_TENANT=true (CI's E2E job)");
  test.skip(({ browserName }) => browserName !== "chromium", "*.localhost resolves to this machine in Chromium");

  // Two organizations of their own, so the faults below touch nobody else's requests: in one its event
  // types can't be read (the page fails), in the other its settings can't (the root layout fails).
  const page_ = { id: `nf-page-${stamp}`, host: `nfpage${stamp}.localhost` };
  const root = { id: `nf-root-${stamp}`, host: `nfroot${stamp}.localhost` };
  const policies: string[] = [];

  test.beforeAll(async () => {
    for (const org of [page_, root]) {
      await execSql(`INSERT INTO organization (id, name, slug) VALUES ($1, $1, $1)`, [org.id]);
      await execSql(`INSERT INTO organization_domain (host, organization_id, is_primary) VALUES ($1, $2, true)`, [
        org.host,
        org.id,
      ]);
      await execSql(`INSERT INTO organization_settings (organization_id) VALUES ($1) ON CONFLICT DO NOTHING`, [org.id]);
      const user = randomUUID();
      await execSql(
        `INSERT INTO "user" (id, organization_id, name, email, email_verified, username) VALUES ($1, $2, 'Err Host', $3, true, 'errhost')`,
        [user, org.id, `err-${org.id}@example.com`],
      );
      await execSql(
        `INSERT INTO event_type (id, organization_id, owner_user_id, title, slug, duration_minutes) VALUES ($1, $2, $3, 'Intro call', 'intro', 30)`,
        [randomUUID(), org.id, user],
      );
    }
    // A division by zero on that organization's rows only: its queries fail, every other organization's pass.
    const fault = (name: string, table: string, organizationId: string) =>
      execSql(
        `CREATE POLICY ${name} ON ${table} AS RESTRICTIVE FOR SELECT USING (1 / (CASE WHEN organization_id = '${organizationId}' THEN 0 ELSE 1 END) = 1)`,
      ).then(() => policies.push(`${name} ON ${table}`));
    await fault(`nf_page_${stamp}`, "event_type", page_.id);
    await fault(`nf_root_${stamp}`, "organization_settings", root.id);
  });

  test.afterAll(async () => {
    for (const policy of policies) await execSql(`DROP POLICY IF EXISTS ${policy}`);
  });

  for (const scheme of ["dark", "light"] as const) {
    test(`the app around it failing paints the ${scheme} look at once on a ${scheme} device`, async ({ browser }) => {
      // Next.js sends an empty document for this page and its script draws the notice. The look the notice
      // has the moment it is drawn (before the browser can paint it) must be the look it keeps.
      const context = await browser.newContext({ colorScheme: scheme, locale: "en-US" });
      await recordLooks(context);
      const page = await context.newPage();
      const answer = await page.goto(at(root.host, "/errhost"));
      expect(answer?.status()).toBe(500);
      await expect(page.getByRole("heading", { name: EN.error })).toBeVisible();
      // Once the theme has been applied by script and the second of frames is over, the look is final.
      await expect(page.locator("html")).toHaveClass(scheme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/);
      const { looks, last } = await looksOf(page);
      expect(looks.length).toBeGreaterThan(10);
      // Every frame looks like the last: no other look in between.
      expect(looks.filter((l) => JSON.stringify(l) !== JSON.stringify(last))).toEqual([]);
      await context.close();
    });
  }

  test("the app around it failing keeps a person's own choice of look over the device's", async ({ browser }) => {
    const look = async (colorScheme: "light" | "dark", stored?: string) => {
      const context = await browser.newContext({ colorScheme, locale: "en-US" });
      if (stored) await context.addInitScript((t) => localStorage.setItem("theme", t), stored);
      const page = await context.newPage();
      await page.goto(at(root.host, "/errhost"));
      await expect(page.getByRole("heading", { name: EN.error })).toBeVisible();
      await expect(page.locator("html")).not.toHaveAttribute("data-scheme", "device");
      const colours = await page.locator("main").evaluate((main) => getComputedStyle(main).backgroundColor);
      await context.close();
      return colours;
    };
    expect(await look("dark", "light")).toBe(await look("light"));
    expect(await look("light", "dark")).toBe(await look("dark"));
  });

  test("a booking page that fails inside an embed says so in the embed's frame and tells the page it is there, nothing more", async ({
    browser,
  }) => {
    const appOrigin = new URL(at(page_.host, "/")).origin;
    const server: Server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Partner site</title></head>
<body>
  <h1>Partner site</h1>
  <button type="button" id="by-click" data-meetpad-link="errhost" data-meetpad-config='{"theme":"dark"}'>Book via click</button>
  <div id="inline"></div>
  <script src="${appOrigin}/embed.js"></script>
  <script>
    window.__events = [];
    Meetpad.on("*", function (e) { window.__events.push({ type: e.type, data: e.data }); });
    Meetpad.inline({ calLink: "errhost", elementOrSelector: "#inline" });
  </script>
</body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const hostOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const context = await browser.newContext({ locale: "en-US" });
    const host = await context.newPage();
    type Seen = { type: string; data: Record<string, unknown> };
    const events = () => host.evaluate(() => (window as unknown as { __events: Seen[] }).__events);
    const within = (check: () => Promise<boolean>, timeout: number) =>
      expect
        .poll(check, { timeout })
        .toBe(true)
        .then(
          () => true,
          () => false,
        );

    /** What the embedding page's visitor gets from one frame: `box` is what holds its height. */
    const visit = async (frame: Locator, box: Locator) => {
      const inside = frame.contentFrame();
      await expect(inside.getByRole("heading", { name: EN.error })).toBeVisible();
      const ready = await within(async () => (await events()).some((e) => e.type === "ready"), 10_000);
      const height = async () => (await box.boundingBox())?.height ?? 0;
      const content = async () => (await events()).filter((e) => e.type === "dimensionsChanged").at(-1)?.data.height as number | undefined;
      const fits = await within(async () => {
        const wanted = await content();
        return wanted !== undefined && Math.abs((await height()) - wanted) <= 1;
      }, 5_000);
      return {
        ready,
        frame: (await inside.locator("[data-public-card]").count()) > 0 ? "public" : "embed",
        fits,
        dark: await inside.locator("main").evaluate((main) => main.classList.contains("dark")),
        retry: await inside.getByRole("button", { name: EN.retry }).isVisible(),
        others: (await events()).map((e) => e.type).filter((type) => type !== "ready" && type !== "dimensionsChanged"),
        height: Math.round(await height()),
      };
    };
    const reset = () => host.evaluate(() => ((window as unknown as { __events: Seen[] }).__events = []));

    await host.goto(`${hostOrigin}/`);
    const inline = host.locator("#inline iframe");
    const seen: Record<string, Awaited<ReturnType<typeof visit>>> = { inline: await visit(inline, inline) };

    await reset();
    await host.evaluate('Meetpad.popup({ calLink: "errhost" })');
    const dialog = host.getByRole("dialog");
    seen.popup = await visit(dialog.locator("iframe"), dialog);
    await host.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    await reset();
    await host.getByRole("button", { name: "Book via click" }).click();
    seen.click = await visit(dialog.locator("iframe"), dialog);

    test.info().annotations.push({ type: "seen", description: JSON.stringify(seen) });
    const heights = Object.fromEntries(Object.entries(seen).map(([kind, s]) => [kind, s.height]));
    const shown = Object.fromEntries(Object.entries(seen).map(([kind, { height: _height, ...s }]) => [kind, s]));
    console.log("embed heights", heights);
    // Each kind: the error in the embed's own frame, its theme, sized to it, Try again; ready and the size, never a booking.
    const told = { ready: true, frame: "embed", fits: true, retry: true, others: [] };
    expect(shown).toEqual({ inline: { ...told, dark: false }, popup: { ...told, dark: false }, click: { ...told, dark: true } });

    await context.close();
    await new Promise((resolve) => server.close(resolve));
  });

  for (const [label, locale, w] of [
    ["English", "en-US", EN],
    ["German", "de-DE", DE],
  ] as const) {
    test(`a page that fails, and the app around it failing, say so in ${label} and answer 500`, async ({ browser }) => {
      const { context, page } = await guestIn(browser, locale);
      for (const org of [page_, root]) {
        const answer = await page.goto(at(org.host, "/errhost"));
        expect.soft(answer?.status(), org.host).toBe(500);
        await expect(page.getByRole("heading", { name: w.error }), org.host).toBeVisible();
        await expect(page.getByText(w.errorBody, { exact: true }), org.host).toBeVisible();
        await expect(page.getByRole("button", { name: w.retry }), org.host).toBeVisible();
        await expect(page, org.host).toHaveTitle(w.error);
        await expect(page.locator("html"), org.host).toHaveAttribute("lang", locale.slice(0, 2));
        await expect(page.locator("main a"), org.host).toHaveCount(0);
      }
      await context.close();
    });
  }
});

test.describe("what the first answer holds", () => {
  test.skip(!process.env.E2E_MULTI_TENANT, "needs a server with MULTI_TENANT=true (CI's E2E job)");
  test.skip(({ browserName }) => browserName !== "chromium", "*.localhost resolves to this machine in Chromium");

  // An organization the platform suspended: every page of it shows that it is not available (403).
  const off = { id: `nf-off-${stamp}`, host: `nfoff${stamp}.localhost` };
  const front = new URL(process.env.SELF_SERVE_URL ?? "http://meet.localhost/start");

  test.beforeAll(async () => {
    await execSql(`INSERT INTO organization (id, name, slug, status) VALUES ($1, $1, $1, 'suspended')`, [off.id]);
    await execSql(`INSERT INTO organization_domain (host, organization_id, is_primary) VALUES ($1, $2, true)`, [off.host, off.id]);
  });

  // Its host goes; the organization stays (suspended), since its audit trail cannot be deleted.
  test.afterAll(async () => {
    await execSql(`DELETE FROM organization_domain WHERE organization_id = $1`, [off.id]);
  });

  /**
   * The pages whose notice comes whole in the first answer: an address no page has, a suspended
   * organization's pages and the sign-up site's unknown addresses. (A page's own "not found" — a person,
   * event type or booking that is not there — cannot: Next.js sends an empty document for it and its
   * script draws the notice. See the report of 0.56.3; the frames test below covers what it can.)
   */
  const complete = (w: Words) => [
    { url: "/nowhere/at/all", status: 404, heading: w.heading },
    { url: at(off.host, "/login"), status: 403, heading: w.unavailable },
    { url: at(off.host, "/errhost"), status: 403, heading: w.unavailable },
    ...(process.env.E2E_SELF_SERVE ? [{ url: `${front.origin}${front.pathname}/nowhere`, status: 404, heading: w.heading }] : []),
  ];
  const full = (url: string) => new URL(url, base).toString();

  for (const [label, locale, w] of [
    ["English", "en-US", EN],
    ["German", "de-DE", DE],
  ] as const) {
    test(`arrives whole, in ${label}, for a browser that runs no scripts`, async ({ browser }) => {
      const context = await browser.newContext({ locale, javaScriptEnabled: false });
      const page = await context.newPage();
      for (const { url, status, heading } of complete(w)) {
        const answer = await page.goto(url);
        expect.soft(answer?.status(), url).toBe(status);
        // The words stand in the markup, not only in the script data that draws the page.
        const markup = (await answer!.text()).replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "");
        expect.soft(markup, url).toContain(heading);
        expect.soft(markup, url).not.toContain("__next_error__");
        await expect(page.getByRole("heading", { name: heading }), url).toBeVisible();
        await expect(page.locator("html"), url).toHaveAttribute("lang", locale.slice(0, 2));
        expect.soft(await page.locator('head link[rel="stylesheet"]').count(), url).toBeGreaterThan(0);
        await expect(page.locator("head script#theme-init"), url).toHaveCount(1);
        // The address stays the one asked for.
        expect(page.url(), url).toBe(full(url));
      }
      await context.close();
    });
  }

  for (const scheme of ["dark", "light"] as const) {
    test(`without scripts it has the ${scheme} look a ${scheme} device gets with them`, async ({ browser }) => {
      const grounds = async (javaScriptEnabled: boolean) => {
        const context = await browser.newContext({ locale: "en-US", colorScheme: scheme, javaScriptEnabled });
        const page = await context.newPage();
        const seen: string[] = [];
        for (const { url, heading } of complete(EN)) {
          await page.goto(url);
          await expect(page.getByRole("heading", { name: heading }), url).toBeVisible();
          if (javaScriptEnabled) await expect(page.locator("html"), url).toHaveClass(scheme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/);
          seen.push(`${url} ${await groundOf(page)}`);
        }
        await context.close();
        return seen;
      };
      expect(await grounds(false)).toEqual(await grounds(true));
    });

    test(`every frame of a cold load keeps one look on a ${scheme} device`, async ({ browser }) => {
      // The pages that arrive whole, and a page's own "not found" (a booking that is gone, a page that opens
      // only with its link): those are drawn by script into an empty document, whose first frame stays the
      // browser's blank one; from the moment the notice is drawn, it must have its final look.
      const urls = [...complete(EN).map((c) => c.url), `/booking/${randomUUID()}`, `/${username}/secret`];
      const changed: Record<string, string[][][]> = {};
      for (const url of urls) {
        const context = await browser.newContext({ colorScheme: scheme, locale: "en-US" });
        await recordLooks(context);
        const page = await context.newPage();
        await page.goto(url);
        await expect(page.locator("main [data-notice] h1"), url).toBeVisible();
        await expect(page.locator("html"), url).toHaveClass(scheme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/);
        const { looks, last } = await looksOf(page);
        expect(looks.length, url).toBeGreaterThan(10);
        const other = looks.filter((l) => JSON.stringify(l) !== JSON.stringify(last));
        if (other.length) changed[url] = [...new Set(other.map((l) => JSON.stringify(l)))].map((l) => JSON.parse(l));
        await context.close();
      }
      expect(changed).toEqual({});
    });
  }

  test("a person's own choice of look holds from the first frame, against the device's", async ({ browser }) => {
    const urls = [...complete(EN).map((c) => c.url), `/booking/${randomUUID()}`];
    const changed: Record<string, string[][][]> = {};
    for (const [device, stored] of [
      ["dark", "light"],
      ["light", "dark"],
    ] as const) {
      for (const url of urls) {
        const context = await browser.newContext({ colorScheme: device, locale: "en-US" });
        await context.addInitScript((t) => localStorage.setItem("theme", t), stored);
        await recordLooks(context);
        const page = await context.newPage();
        await page.goto(url);
        await expect(page.locator("main [data-notice] h1"), url).toBeVisible();
        await expect(page.locator("html"), url).toHaveClass(stored === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/);
        const { looks, last } = await looksOf(page);
        const other = looks.filter((l) => JSON.stringify(l) !== JSON.stringify(last));
        if (other.length) changed[`${stored} on a ${device} device: ${url}`] = [...new Set(other.map((l) => JSON.stringify(l)))].map((l) => JSON.parse(l));
        await context.close();
      }
    }
    expect(changed).toEqual({});
  });
});
