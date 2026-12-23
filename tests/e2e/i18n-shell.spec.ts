import { expect, test } from "./fixtures";
import { guardBrowserErrors, signUpVerified } from "./helpers";
import { de, expectNoEnglish, makeGerman } from "./i18n";

guardBrowserErrors();

test("a German host sees the panel and the home page in German", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const email = await signUpVerified(page, "Gerda Gastgeber", "i18nshell");
  await makeGerman(email);
  await page.goto("/home");

  const panel = page.locator("[data-shell=panel]").first();
  await expect(panel.getByRole("navigation", { name: de("shell", "chrome.main") })).toBeVisible();
  await expect(panel.getByRole("link", { name: de("shell", "nav.eventTypes") })).toBeVisible();
  await expect(panel.getByRole("link", { name: de("shell", "nav.availability") })).toBeVisible();
  await expect(page.locator("[data-shell=top-bar] h1")).toHaveText(de("shell", "home.title"));

  const main = page.locator("[data-shell=main]");
  await expect(main.getByRole("heading", { name: de("shell", "home.needs.title") })).toBeVisible();
  await expect(main.getByRole("heading", { name: de("shell", "home.comingUp.title") })).toBeVisible();
  await expect(panel.getByRole("link", { name: de("shell", "chrome.profile").replace("{name}", "Gerda Gastgeber") })).toBeVisible();
  await expect(panel.getByRole("link", { name: de("shell", "nav.settings") })).toBeVisible();

  await expectNoEnglish(page, ["shell", "ui", "common"], ["Gerda Gastgeber", email, "localhost"]);

  // The command menu too: its button, its key, its groups and rows.
  const button = panel.getByRole("button", { name: de("shell", "commands.button") });
  await expect(button).toContainText("Strg K");
  await button.click();
  const menu = page.getByRole("dialog", { name: de("shell", "commands.title") });
  await expect(menu.getByPlaceholder(de("shell", "commands.placeholder"))).toBeFocused();
  await expect(menu.getByRole("option", { name: de("shell", "commands.newSchedule") })).toBeVisible();
  await expect(menu.getByRole("option", { name: "Einstellungen: Präferenzen" })).toBeVisible();
  await expectNoEnglish(page, ["shell", "settings", "ui", "common"], ["Gerda Gastgeber", email, "localhost"]);
  await page.keyboard.type("zzz");
  await expect(menu.getByText(de("shell", "commands.empty"))).toBeVisible();
});

test("?lang=en overrides a German account and the menu returns to English", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const email = await signUpVerified(page, "Greta Gast", "i18nlang");
  await makeGerman(email);
  await page.goto("/home?lang=en");
  await expect(page.locator("[data-shell=panel]").first().getByRole("link", { name: "Event types" })).toBeVisible();
  await expect(page.locator("[data-shell=top-bar] h1")).toHaveText("Home");
});

test("the phone drawer speaks German", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const email = await signUpVerified(page, "Pia Phone", "i18nphone");
  await makeGerman(email);
  await page.goto("/home");
  await page.getByRole("button", { name: de("shell", "chrome.openMenu") }).click();
  const drawer = page.getByRole("dialog", { name: de("shell", "chrome.menuTitle") });
  await expect(drawer.getByRole("link", { name: de("shell", "nav.eventTypes") })).toBeVisible();
});
