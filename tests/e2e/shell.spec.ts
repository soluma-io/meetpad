import { expect, type Page, test } from "./fixtures";
import { expectAccessible, signUpVerified } from "./helpers";

const box = async (page: Page, sel: string) => (await page.locator(sel).first().boundingBox())!;

test("full width: sidebar 256 with a 48 px head and the picture, flat 28 px places, Settings pinned at the foot", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpVerified(page, "Sasha Shell", "shellw");
  await page.goto("/event-types");
  const panel = page.locator("[data-shell=panel]").first();
  expect((await box(page, "[data-shell=panel]")).width).toBe(256);
  expect((await box(page, "[data-shell=panel-head]")).height).toBe(48);
  expect((await box(page, "[data-shell=nav-item]")).height).toBe(28);
  expect((await box(page, "[data-shell=top-bar-row]")).height).toBe(48);
  // A1: the picture opens Profile; no email, no menu.
  await expect(panel.getByRole("link", { name: "Your profile: Sasha Shell" })).toHaveAttribute("href", "/settings");
  await expect(panel.getByRole("button", { name: "Account menu" })).toHaveCount(0);
  await expect(panel.getByText(/@/)).toHaveCount(0);
  // A2: one flat list, no children; A3: Settings under a line at the foot.
  await expect(panel.locator("[data-shell=nav] [data-shell=nav-item]")).toHaveText(["Home", "Bookings", "Event types", "Routing forms", "Availability", "Calendars"]);
  expect(await panel.evaluate((el) => el.lastElementChild?.getAttribute("data-shell"))).toBe("panel-foot");
  await expect(panel.locator("[data-shell=panel-foot]").getByRole("link", { name: "Settings" })).toBeVisible();
  await expect(panel.getByRole("link", { name: "Event types" })).toHaveAttribute("aria-current", "page");
  await page.goto("/bookings");
  await expect(panel.getByRole("link", { name: /^Bookings/ })).toHaveAttribute("aria-current", "page");
  // Inside Settings the sidebar becomes the Settings nav, with the way back at its top and Help at its foot.
  await page.goto("/settings/preferences");
  await expect(panel.locator("[data-shell=nav]")).toHaveAttribute("data-nav", "settings");
  await expect(panel.getByRole("link", { name: "Back to MeetPad" })).toHaveAttribute("href", "/home");
  await expect(panel.getByRole("link", { name: "Preferences" })).toHaveAttribute("aria-current", "page");
  const foot = panel.locator("[data-shell=panel-foot]");
  await expect(foot.locator("[data-shell=nav-item]")).toHaveText(["Help"]);
  await expect(foot.getByRole("link", { name: "Help" })).not.toHaveAttribute("aria-current", "page");
  expect(await page.evaluate(() => getComputedStyle(document.body).fontSize)).toBe("13px");
  await expect(page.getByRole("button", { name: "Open menu" })).toBeHidden();
  await expectAccessible(page);
});

test("1024 to 1279: the sidebar is a 64 px rail of icons, each named", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await signUpVerified(page, "Remy Rail", "shellr");
  expect((await box(page, "[data-shell=panel]")).width).toBe(64);
  const panel = page.locator("[data-shell=panel]").first();
  await panel.getByRole("link", { name: "Availability" }).click();
  await expect(page).toHaveURL(/\/availability/);
  await expect(page.getByRole("button", { name: "Open menu" })).toBeHidden();
});

test("medium: the sidebar is a 280 px drawer from the hamburger and closes on a tap", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await signUpVerified(page, "Mia Medium", "shellm");
  await expect(page.locator("[data-shell=panel]").first()).toBeHidden();
  await page.getByRole("button", { name: "Open menu" }).click();
  const drawer = page.getByRole("dialog", { name: "Menu" });
  expect((await drawer.boundingBox())!.width).toBeCloseTo(280, 0);
  await drawer.getByRole("link", { name: "Availability" }).click();
  await expect(page).toHaveURL(/\/availability/);
  await expect(drawer).toBeHidden();
});

test("phone: drawer 300, with Settings at its foot", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signUpVerified(page, "Pat Phone", "shellp");
  await page.getByRole("button", { name: "Open menu" }).click();
  const drawer = page.getByRole("dialog", { name: "Menu" });
  expect((await drawer.boundingBox())!.width).toBeCloseTo(300, 0);
  await drawer.getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/settings$/);
});

test("N opens the top bar's + action when nothing is being typed", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpVerified(page, "Nia Key", "shelln");
  await page.goto("/event-types");
  await page.locator("main").click({ position: { x: 5, y: 200 } });
  await page.keyboard.press("n");
  await expect(page).toHaveURL(/new|sheet=/);
});
