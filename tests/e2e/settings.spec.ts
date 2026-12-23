import { expect, test } from "./fixtures";
import { configureProfile, execSql, expectAccessible, expectSaved, expectTopBar, guardBrowserErrors, pickOption, queryValue, signUpAs, signUpVerified, waitForHydration } from "./helpers";

/**
 * Settings (0.14): one page per section, a section nav beside the page (a row of tabs on a phone),
 * every setting saved as it changes (no Save button). A refused save shows at its field and loses
 * nothing. Language is each person's own (Preferences) and, for new accounts, the instance's (General).
 */
guardBrowserErrors();

test("settings: sections are pages beside a section nav; the frame follows the standard", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const email = await signUpVerified(page, "Sam Settings", "settings");
  // A member: on an empty database the first account is the administrator, whose Delete account is off.
  await execSql(`UPDATE "user" SET role = 'user' WHERE email = $1`, [email]);
  await page.goto("/settings");
  await waitForHydration(page);

  const bar = page.locator("[data-shell=top-bar]");
  await expectTopBar(page, "Profile");
  await expect(bar.getByRole("button", { name: /save/i })).toHaveCount(0);
  const sections = page.getByRole("navigation", { name: "Settings" });
  await expect(sections.getByRole("link", { name: "Profile" })).toHaveAttribute("aria-current", "page");
  // The title sits on the left, after the path.
  expect((await bar.locator("h1").boundingBox())!.x).toBeLessThan(500);
  await expectAccessible(page);

  await sections.getByRole("link", { name: "Preferences" }).click();
  await expect(page).toHaveURL(/\/settings\/preferences$/);
  await expect(page.getByRole("combobox", { name: "Language" })).toBeVisible();
  await expect(page.getByLabel("Time zone")).toBeVisible();
  await expect(page.getByLabel("Username")).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByLabel("Username")).toBeVisible();

  // Profile ends with Sign out and the Danger zone, which only asks.
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await page.getByRole("button", { name: "Delete account" }).click();
  await expect(page.getByRole("alertdialog").getByRole("heading", { name: "Delete your account?" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);

  // Help is pinned at the foot of the nav; its row is lit on its page.
  const help = page.locator("[data-shell=panel-foot]").getByRole("link", { name: "Help" });
  await expect(sections.getByRole("link")).toHaveText(["Profile", "Preferences", "Security", "Integrations"]);
  await help.click();
  await expect(page.getByRole("link", { name: "User guide" })).toBeVisible();
  await expect(help).toHaveAttribute("aria-current", "page");
});

test("settings save as they change: text after a pause, switches and selects at once", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpVerified(page, "Sol Saves", "settingss");
  await page.goto("/settings");
  await waitForHydration(page);

  await page.getByLabel("Name", { exact: true }).fill("Sol Saved");
  await expectSaved(page);
  await page.getByRole("switch", { name: "Allow group bookings with you" }).click();
  await expectSaved(page);
  // The sidebar's picture follows the new name.
  await page.goto("/home");
  await expect(page.locator("[data-shell=panel]").first().getByRole("link", { name: "Your profile: Sol Saved" })).toBeVisible();

  await page.goto("/settings/preferences");
  await waitForHydration(page);
  await pickOption(page, page.getByLabel("First day"), "Sunday");
  await expectSaved(page);
  await pickOption(page, page.getByLabel("Clock"), "12-hour (2:30 PM)");
  await expectSaved(page);
  await page.getByRole("radio", { name: "Dark", exact: true }).check();
  await expectSaved(page);
  await expect(page.locator("html")).toHaveClass(/dark/);

  await page.goto("/settings");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Sol Saved");
  await expect(page.getByRole("switch", { name: "Allow group bookings with you" })).toBeChecked();
  await page.goto("/settings/preferences");
  await expect(page.getByLabel("First day")).toContainText("Sunday");
  await expect(page.getByLabel("Clock")).toContainText("12-hour");
});

test("each person picks their language; the app and its sidebar switch at once and stay switched", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpVerified(page, "Lena Sprache", "settingsl");
  await page.goto("/settings/preferences");
  await waitForHydration(page);
  await pickOption(page, page.getByRole("combobox", { name: "Language" }), "Deutsch");
  await expect(page.locator("[data-shell=top-bar] h1")).toHaveText("Präferenzen");
  // Inside Settings the sidebar is the Settings nav; its way back reads in German too.
  await expect(page.locator("[data-shell=panel]").first().getByRole("link", { name: "Zurück zu MeetPad" })).toBeVisible();
  await page.goto("/home");
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await page.goto("/settings/preferences");
  await waitForHydration(page);
  await pickOption(page, page.getByRole("combobox", { name: "Sprache" }), "English");
  await expect(page.locator("[data-shell=top-bar] h1")).toHaveText("Preferences");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
});

test("an admin sets the instance's default language in General; new accounts start in it", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpAs(page, "admin", "Gina General", "settingsg");
  await page.goto("/settings/general");
  await waitForHydration(page);
  await pickOption(page, page.getByLabel("Default language"), "Deutsch");
  await expectSaved(page);
  try {
    const visitor = await browser.newContext({ locale: "fr-FR" });
    const login = await visitor.newPage();
    await login.goto("/login");
    // A browser that asks for a language MeetPad lacks gets the instance's.
    await expect(login.locator("html")).toHaveAttribute("lang", "de");
    await visitor.close();
  } finally {
    await execSql("UPDATE organization_settings SET default_locale = NULL");
    // Each server process caches the instance settings for 15 s.
    await new Promise((resolve) => setTimeout(resolve, 15_500));
  }
});

test("a refused save shows its error at the field, keeps the value and holds back nothing else", async ({ browser }) => {
  const stamp = Date.now().toString(36);
  const other = await (await browser.newContext()).newPage();
  await signUpVerified(other, "Ona Other", "settingso");
  await configureProfile(other, `ona${stamp}`, "UTC");
  await other.context().close();

  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const raeEmail = await signUpVerified(page, "Rae Refused", "settingsr");
  await configureProfile(page, `rae${stamp}`, "UTC");
  await page.goto("/settings");
  await waitForHydration(page);

  const username = page.getByLabel("Username");
  await username.fill(`ona${stamp}`);
  await expect(page.getByText("This username is already taken")).toBeVisible();
  await expect(username).toHaveAttribute("aria-invalid", "true");
  await expect(username).toHaveValue(`ona${stamp}`);
  await expect(page.locator("main form > [role=status]")).toHaveText("Not saved.");
  await username.fill("dashboard");
  await expect(page.getByText("This username is reserved")).toBeVisible();

  // Another setting on the page still saves; the refused one waits in its field.
  await page.getByLabel("Name", { exact: true }).fill("Rae Kept");
  await expect.poll(() => queryValue<string>('select name from "user" where email = $1', [raeEmail])).toBe("Rae Kept");
  await expect(page.getByText("This username is reserved")).toBeVisible();
  await expect(username).toHaveValue("dashboard");

  // Leaving with a refused value asks first.
  const asked = page.waitForEvent("dialog").then(async (dialog) => {
    expect(dialog.type()).toBe("beforeunload");
    await dialog.accept();
  });
  await page.goto("/settings/preferences");
  await asked;
  await page.goto("/settings");
  await expect(page.getByLabel("Username")).toHaveValue(`rae${stamp}`);
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Rae Kept");

  // Fixing it saves it.
  await page.getByLabel("Username").fill(`rae${stamp}x`);
  await expectSaved(page);
  await page.reload();
  await expect(page.getByLabel("Username")).toHaveValue(`rae${stamp}x`);
  await page.context().close();
});

test("settings on a phone: one bar, the sections in the menu in place of the app's", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signUpVerified(page, "Pia Settings", "settingsp");
  await page.goto("/settings");
  await waitForHydration(page);
  await expect(page.locator("header:visible")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Open menu" })).toBeVisible();
  await expect(page.locator("[data-shell=top-bar] h1")).toHaveText("Profile");
  await expect(page.locator("[data-settings-nav]")).toHaveCount(0);
  await page.getByRole("button", { name: "Open menu" }).click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.locator("[data-nav=settings]")).toBeVisible();
  await expect(drawer.locator("[data-nav=app]")).toHaveCount(0);
  await expect(drawer.getByRole("link", { name: "Back to MeetPad" })).toHaveAttribute("href", "/home");
  await drawer.getByRole("link", { name: "Help" }).click();
  await expect(page).toHaveURL(/\/settings\/help$/);
  await expect(page.locator("[data-shell=top-bar] h1")).toHaveText("Help");
  // The column takes the width, 16 px at the sides.
  const section = (await page.getByRole("heading", { name: "Keyboard" }).locator("xpath=ancestor::section[1]").boundingBox())!;
  expect(section.x).toBe(16);
  expect(section.width).toBe(390 - 32);
});
