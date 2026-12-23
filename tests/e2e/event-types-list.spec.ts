import { expect, test } from "./fixtures";
import { configureProfile, createEventType, signUpVerified, waitForHydration } from "./helpers";

test.describe.configure({ timeout: 120_000 });

test("event types: one table with tabs and search in the view row, row menu, and the Embed sheet", async ({ page }) => {
  await signUpVerified(page, "Lia List", "etlist");
  const username = `etl${Date.now().toString(36)}`;
  await configureProfile(page, username, "Europe/Istanbul");
  await createEventType(page, "Alpha chat");
  await createEventType(page, "Beta talk");

  // Hide one from the booking page.
  await page.getByRole("link", { name: "Beta talk", exact: true }).click();
  await waitForHydration(page);
  await page.locator("[data-shell=top-bar]").getByRole("switch", { name: "Hidden" }).click();
  await page.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Event type saved." })).toBeVisible();
  await page.goto("/event-types");

  // Top bar: the place, its one "+ Event type" and a ⋮ holding the booking page.
  const bar = page.locator('[data-shell="top-bar"]');
  await expect(bar.getByRole("heading", { level: 1, name: "Event types" })).toBeVisible();
  await expect(bar.locator('[data-icon="event-types"]')).toBeVisible();
  await expect(bar.locator("[data-primary-action]")).toHaveCount(1);
  await expect(bar.getByRole("link", { name: "Event type" })).toHaveAttribute("href", "/event-types/new");
  await bar.getByRole("button", { name: "More actions", exact: true }).click();
  await expect(page.getByRole("menu").getByText("Your booking page")).toBeVisible();
  for (const name of ["Copy link", "Preview page", "Embed"]) {
    await expect(page.getByRole("menuitem", { name })).toBeVisible();
  }
  await expect(page.getByRole("menuitem", { name: "Preview page" })).toHaveAttribute("target", "_blank");
  await expect(page.getByRole("menuitem", { name: "Embed" })).toHaveAttribute("href", /embed=profile/);
  await page.keyboard.press("Escape");

  // View row: tabs with counts and a search field.
  const row = page.locator('[data-shell="view-row"]');
  const tabs = row.getByRole("navigation", { name: "Event type status" });
  for (const [label, count] of [
    ["All", "2"],
    ["Active", "1"],
    ["Hidden", "1"],
    ["Off", "0"],
  ]) {
    // A zero count is not drawn: the tab reads its word alone.
    const name = count === "0" ? label : `${label} ${count}`;
    await expect(tabs.getByRole("link", { name, exact: true })).toBeVisible();
  }
  const search = row.getByRole("searchbox", { name: "Search event types" });
  await expect(search).toBeVisible();
  expect((await search.boundingBox())?.height).toBe(28); // as tall as the row's other controls (Filter)

  // ?tab=hidden lists one row.
  await page.goto("/event-types?tab=hidden");
  const main = page.locator('[data-shell="main"]');
  await expect(main.getByRole("link", { name: "Beta talk", exact: true })).toBeVisible();
  await expect(main.getByRole("link", { name: "Alpha chat", exact: true })).toHaveCount(0);

  // Row ⋮ and the switch as the last cell before it.
  await page.goto("/event-types");
  await page.getByRole("button", { name: "More actions for Alpha chat" }).click();
  for (const name of ["Copy link", "Edit", "Embed", "Duplicate", "Move up", "Move down", "Delete"]) {
    await expect(page.getByRole("menuitem", { name })).toBeVisible();
  }
  await page.keyboard.press("Escape");
  const alpha = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Alpha chat", exact: true }) });
  const cells = alpha.locator(":scope > *");
  // The link under the title is the booking page's path; This week is a bare count under its heading, or why there is none.
  await expect(alpha.getByText(`/${username}/alpha-chat`, { exact: true })).toBeVisible();
  await expect(alpha.locator("[data-week]")).toHaveText("0", { useInnerText: true });
  const beta = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Beta talk", exact: true }) });
  await expect(beta.getByText("by link", { exact: true })).toBeVisible();
  await expect(cells.nth(-2).getByRole("switch", { name: "Alpha chat can be booked" })).toBeVisible();
  await expect(cells.nth(-1).getByRole("button", { name: "More actions for Alpha chat" })).toBeVisible();

  // The Embed sheet from the top bar ⋮.
  await bar.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Embed" }).click();
  const sheet = page.locator('[data-shell="sheet"]');
  await expect(page).toHaveURL(/embed=profile/);
  await expect(sheet.getByRole("heading", { name: "Embed" })).toBeVisible();
  const sheetTabs = sheet.getByRole("navigation", { name: "Embed type" });
  for (const name of ["Inline", "Floating button", "Popup"]) {
    await expect(sheetTabs.getByRole("link", { name })).toBeVisible();
  }
  await expect(sheet.locator("[data-sheet-action]")).toHaveText(/Copy code/);
});

test("the list shows only its own messages: text put in the address is not shown", async ({ page }) => {
  await signUpVerified(page, "Ada Address", "etaddr");
  const planted = "Your account is locked";
  await page.goto(`/event-types?error=${encodeURIComponent(`${planted}. Call 555 0100.`)}`);
  await expect(page.locator('[data-shell="top-bar"]').getByRole("heading", { level: 1, name: "Event types" })).toBeVisible();
  await expect(page.getByText(planted)).toHaveCount(0);
  // The code a refused delete comes back with still tells why, in the reader's language.
  await page.goto("/event-types?error=upcoming");
  await expect(page.getByRole("status").filter({ hasText: "This event type has upcoming bookings." })).toBeVisible();
});
