import { expect, test } from "./fixtures";
import { guardBrowserErrors } from "./helpers";
import { closeWorldPool, seed, type World } from "./world";

guardBrowserErrors();

/**
 * Settings > Payments lists every payment charged at another amount than its price (PAY-003).
 * "Open booking" opens that booking for the administrator, though they don't host it: its details
 * and payment, read-only, with "Mark as checked". Home tells both: the booking's host, one row that
 * opens the booking; an administrator, how many there are and where.
 */

let world: World;
test.beforeAll(async ({ browser }) => {
  world = await seed(browser);
});
test.afterAll(closeWorldPool);

test("an administrator opens the booking of a payment to review, which someone else hosts", async ({ browser }) => {
  // The world's consultation paid 45 instead of 50, hosted by the manager.
  const paid = { uid: world.paymentToReview };
  const context = await browser.newContext({ storageState: world.state.admin, locale: "en-US" });
  const page = await context.newPage();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/settings/payments");
    const item = page.getByTestId("payments-to-review").getByRole("listitem").filter({ has: page.locator(`a[href*="${paid.uid}"]`) });
    await item.getByRole("link", { name: "Open booking" }).click();
    await expect(page).toHaveURL(new RegExp(`/bookings\\?booking=${paid.uid}$`));
    const sheet = page.locator("[data-shell=sheet]");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("heading", { name: "Consultation with Priya Nair" })).toBeVisible();
    await expect(sheet).toContainText("Luis Vega");
    await expect(sheet.getByRole("button", { name: "Mark as checked" })).toBeVisible();
    // None of the hosts' actions: no footer with Accept, Join or the ⋮ menu.
    await expect(sheet.locator("[data-shell=sheet-foot]")).toHaveCount(0);
  }
  await context.close();
});

test("a member's link to someone else's booking opens nothing", async ({ browser }) => {
  const paid = { uid: world.paymentToReview };
  const context = await browser.newContext({ storageState: world.state.member, locale: "en-US" });
  const page = await context.newPage();
  await page.goto(`/bookings?booking=${paid.uid}`);
  await expect(page.locator("[data-shell=top-bar]").getByRole("heading", { name: "Bookings", level: 1 })).toBeVisible();
  await expect(page.getByText("Consultation with Priya Nair")).toHaveCount(0);
  await context.close();
});

test("Home tells whose turn it is to check a payment, until it is checked", async ({ browser }) => {
  const as = async (who: "admin" | "manager" | "member") => {
    const context = await browser.newContext({ storageState: world.state[who], locale: "en-US", viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto("/home");
    await expect(page.locator("[data-shell=top-bar] h1")).toHaveText("Home");
    return { page, needs: page.locator("[data-needs]"), close: () => context.close() };
  };

  // Someone who hosts no such booking and is no administrator is told nothing.
  const member = await as("member");
  await expect(member.page.locator("[data-home]").first()).toBeVisible();
  await expect(member.needs.filter({ hasText: /to check|Check the payment/ })).toHaveCount(0);
  await member.close();

  // An administrator who hosts none: one row for them all, to where they are listed.
  const admin = await as("admin");
  const all = admin.needs.filter({ hasText: /\d+ payments? to check/ });
  await expect(all).toHaveCount(1);
  await expect(admin.needs.filter({ hasText: "Priya Nair" })).toHaveCount(0);
  await all.getByRole("link").click();
  await expect(admin.page).toHaveURL(/\/settings\/payments$/);
  await expect(admin.page.getByTestId("payments-to-review").locator(`a[href*="${world.paymentToReview}"]`)).toBeVisible();
  await admin.close();

  // The host: the booking, its booker and the amounts, as Settings > Payments writes them. The row opens it, to be checked there.
  const host = await as("manager");
  const row = host.needs.filter({ hasText: "Priya Nair" });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Charged €45.00, the price was €50.00.");
  await row.getByRole("link").click();
  await expect(host.page).toHaveURL(new RegExp(`/bookings\\?booking=${world.paymentToReview}$`));
  await host.page.locator("[data-shell=sheet]").getByRole("button", { name: "Mark as checked" }).click();
  await expect(host.page.locator("[data-shell=sheet]").getByRole("button", { name: "Mark as checked" })).toHaveCount(0);
  await host.page.goto("/home");
  await expect(host.page.locator("[data-home]").first()).toBeVisible();
  await expect(host.needs.filter({ hasText: "Priya Nair" })).toHaveCount(0);
  await host.close();
});
