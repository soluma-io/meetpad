import { randomUUID } from "node:crypto";
import { expect, test, type Browser, type Page } from "./fixtures";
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
};
type Words = typeof EN;

const stamp = Date.now().toString(36);
const username = `nf${stamp}`;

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
