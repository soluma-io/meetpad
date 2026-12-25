import { readFile } from "node:fs/promises";
import { type Browser, expect, type Page, test } from "./fixtures";
import { guardBrowserErrors } from "./helpers";
import { de } from "./i18n";
import { closeWorldPool, type Persona, seed, TZ, type World } from "./world";

/**
 * Download a report (Bookings ⋮, a team's ⋮): each role is offered the reports `/api/insights` gives them
 * (their own bookings; a team's for its managers and administrators), the file is a CSV with its header,
 * and a plain member is offered no team report.
 */
guardBrowserErrors();
test.describe.configure({ timeout: 120_000 });

let world: World;
test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  world = await seed(browser);
});
test.afterAll(closeWorldPool);

async function as(browser: Browser, who: Exclude<Persona, "booker">, width = 1440) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: TZ, locale: "en-US", storageState: world.state[who] });
  return { context, page: await context.newPage() };
}

const sheet = (page: Page) => page.locator("[data-shell=sheet]");

async function openFromMenu(page: Page) {
  // The ⋮ opens once the page is live; until then a click does nothing, so try again.
  await expect(async () => {
    await page.locator("[data-shell=top-bar]").getByRole("button", { name: "More actions" }).click();
    await expect(page.getByRole("menuitem", { name: "Download a report" })).toBeVisible({ timeout: 1000 });
  }).toPass();
  await page.getByRole("menuitem", { name: "Download a report" }).click();
  await expect(sheet(page).getByRole("heading", { name: "Download a report" })).toBeVisible();
}

async function pick(page: Page, label: string, option: string) {
  await sheet(page).getByLabel(label, { exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
}

async function download(page: Page, button: string | RegExp = /Download/): Promise<{ name: string; text: string }> {
  const file = page.waitForEvent("download");
  await sheet(page).locator("[data-shell=sheet-foot]").getByRole("button", { name: button }).click();
  const got = await file;
  return { name: got.suggestedFilename(), text: await readFile((await got.path()) as string, "utf8") };
}

test("a member downloads their own bookings, and is offered no team report", async ({ browser }) => {
  const { context, page } = await as(browser, "member");
  await page.goto("/bookings");
  await openFromMenu(page);
  await expect(sheet(page)).toContainText("A CSV file of the bookings you host.");
  // No per-member report of your own bookings: that is you alone.
  await sheet(page).getByLabel("Report", { exact: true }).click();
  await expect(page.getByRole("option")).toHaveText(["Bookings over time", "Bookings per event type", "Cancellation reasons"]);
  await page.getByRole("option", { name: "Bookings over time", exact: true }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  const { name, text } = await download(page);
  expect(name).toMatch(/^insights-over-time-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(text.split("\r\n")[0]).toBe("bucket,accepted,cancelled");
  // The sheet stays: a download is not a page.
  await expect(sheet(page)).toBeVisible();

  // The team's page is the member's read-only one: no ⋮ item, and the address opens no report.
  await page.goto(`/teams/${world.team}?report=1`);
  await expect(page.getByRole("menuitem", { name: "Download a report" })).toHaveCount(0);
  await expect(sheet(page)).toHaveCount(0);
  // The download itself refuses the team's figures.
  expect((await page.request.get(`/api/insights/over-time?from=2026-01-01&to=2026-01-31&teamId=${world.team}`)).status()).toBe(403);
  await context.close();
});

test("the reasons bookings were cancelled are one of the reports, in the reader's language", async ({ browser }) => {
  const { context, page } = await as(browser, "manager");
  await page.goto("/bookings?report=1&lang=de");
  await expect(sheet(page).getByRole("heading", { name: de("bookings", "report.title") })).toBeVisible();
  await pick(page, de("bookings", "report.kind"), de("bookings", "report.kinds.cancellations"));
  await expect(sheet(page).getByText(de("bookings", "report.hints.cancellations"))).toBeVisible();
  // Like the bookings per event type: narrowed to one event type if wanted.
  await expect(sheet(page).getByLabel(de("bookings", "report.eventType"), { exact: true })).toBeVisible();
  const { name, text } = await download(page, de("bookings", "report.download"));
  expect(name).toMatch(/^insights-cancellations-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(text.split("\r\n")[0]).toBe("reason,count");
  await context.close();
});

test("a manager downloads the team's bookings per member from the team's ⋮", async ({ browser }) => {
  const { context, page } = await as(browser, "manager");
  await page.goto(`/teams/${world.team}`);
  await openFromMenu(page);
  await expect(sheet(page)).toContainText("A CSV file of Customer Success's bookings, every host's.");
  await pick(page, "Report", "Bookings per member");
  await pick(page, "Member", "Ana Ruiz");
  const { text } = await download(page);
  const lines = text.trimEnd().split("\r\n");
  expect(lines[0]).toBe("userId,name,bookings,weight,sharePct,noShows");
  expect(lines.slice(1).map((l) => l.split(",")[1])).toEqual(["Ana Ruiz"]);
  // Another team they don't run: no figures.
  expect((await page.request.get(`/api/insights/over-time?from=2026-01-01&to=2026-01-31&teamId=${world.otherTeam}`)).status()).toBeGreaterThanOrEqual(403);
  await context.close();
});

test("in the Bookings list's team view a manager reports on that team; routing reports name the forms", async ({ browser }) => {
  const { context, page } = await as(browser, "manager");
  await page.goto(`/bookings?team=${world.team}`);
  await openFromMenu(page);
  await expect(sheet(page)).toContainText("Customer Success's bookings");
  await pick(page, "Report", "Routing: per form");
  await expect(sheet(page).getByLabel("Event type", { exact: true })).toHaveCount(0);
  const { name, text } = await download(page);
  expect(name).toMatch(/^insights-routing-forms-/);
  expect(text.split("\r\n")[0]).toBe("formId,formName,submissions,routedToEvent,booked,fallbackHit,hostFallback");
  await context.close();
});

test("an administrator who runs no team reports on a team, as the Bookings list shows them its bookings", async ({ browser }) => {
  const { context, page } = await as(browser, "admin", 390);
  await page.goto(`/teams/${world.team}`);
  await openFromMenu(page);
  const { text } = await download(page);
  expect(text.split("\r\n")[0]).toBe("bucket,accepted,cancelled");
  await context.close();
});
