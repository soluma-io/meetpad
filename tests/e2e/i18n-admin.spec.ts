import { expect, test } from "./fixtures";
import { execSql, expectTopBar, signUpVerified, waitForHydration } from "./helpers";
import { de, expectNoEnglish, makeGerman } from "./i18n";

test.describe.configure({ timeout: 240_000 });

// Product and format names the pages show as they are.
const FIXTURES = ["MeetPad", "AGPL-3.0", "SOURCE_URL", "shadcn/ui", "PNG", "JPEG", "WebP", "SVG", "ICO", "JPG", "KB", "iOS", "OAuth", "Favicon", "Google", "Microsoft", "UTC"];
const NAMESPACES = ["admin", "settings", "twoFactor", "shell", "ui", "common"] as const;

test("a German administrator finds Users, Sign-ups, an account's page and Branding in German", async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // A cold dev server compiles the sign-up page on the first visit: wait for it before typing.
  await page.goto("/signup");
  await waitForHydration(page);
  const email = await signUpVerified(page, "Erika Mustermann", "i18nadmin");
  await execSql('update "user" set role = $1 where email = $2', ["admin", email]);
  await makeGerman(email);
  const memberContext = await browser.newContext();
  const memberPage = await memberContext.newPage();
  await memberPage.goto("/signup");
  await waitForHydration(memberPage);
  const memberEmail = await signUpVerified(memberPage, "Max Beispiel", "i18nmember");
  await execSql('update "user" set role = $1 where email = $2', ["user", memberEmail]);
  await memberContext.close();
  const fixtures = [...FIXTURES, email, memberEmail, "Erika Mustermann", "Max Beispiel"];
  const bar = page.locator('[data-shell="top-bar"]');

  // Users: the list, its filter and quick filters.
  await page.goto("/settings/users");
  await waitForHydration(page);
  await expect(bar.getByRole("heading", { level: 1 })).toHaveText(de("admin", "users.title"));
  await expect(page).toHaveTitle(new RegExp(de("admin", "meta.users")));
  await expect(page.getByText(de("admin", "users.accountsDescription"))).toBeVisible();
  const chips = page.getByRole("navigation", { name: de("admin", "users.quickFilters") });
  await expect(chips.getByRole("link", { name: new RegExp(`^${de("admin", "users.chips.administrators")} \\d+$`) })).toBeVisible();
  await expect(page.getByTestId(`user-row-${email}`).getByText(de("admin", "users.you"))).toBeVisible();
  await expect(page.getByTestId(`user-row-${memberEmail}`).getByText(de("admin", "users.status.active"))).toBeVisible();
  await expectNoEnglish(page, [...NAMESPACES], fixtures);
  await page.getByRole("button", { name: new RegExp(`^${de("admin", "users.filter")}`) }).click();
  await expect(page.getByRole("menuitemradio", { name: de("admin", "users.filters.anyRole") })).toBeVisible();
  await expect(page.getByRole("menuitemradio", { name: de("admin", "users.filters.disabled") })).toBeVisible();
  await page.keyboard.press("Escape");

  // General: the instance's default language and the defaults of new accounts.
  await page.goto("/settings/general");
  await waitForHydration(page);
  await expect(page.getByLabel(de("admin", "platform.defaultLanguage"))).toBeVisible();
  await expect(page.getByText(de("admin", "platform.defaultLanguageHint"))).toBeVisible();
  await expect(page.getByText(de("admin", "signups.defaultsDescription"))).toBeVisible();
  await expectNoEnglish(page, [...NAMESPACES], fixtures);

  // Access: sign-ups and two-factor.
  await page.goto("/settings/access");
  await waitForHydration(page);
  await expect(page.getByLabel(de("admin", "signups.label"))).toBeVisible();
  await expectNoEnglish(page, [...NAMESPACES], fixtures);

  // One account's page and its dialogs.
  await page.goto("/settings/users");
  await page.getByTestId(`user-row-${memberEmail}`).click();
  await expect(page).toHaveURL(/\/settings\/users\/[^/?]+$/);
  await expectTopBar(page, de("settings", "nav.sections.users"), ["Max Beispiel"]);
  await expect(page.getByText(de("admin", "user.roleDescription"))).toBeVisible();
  await expect(page.getByRole("button", { name: de("admin", "user.disable") })).toBeVisible();
  await expectNoEnglish(page, [...NAMESPACES], fixtures);
  await page.getByRole("button", { name: de("admin", "user.disable") }).click();
  const disableDialog = page.getByRole("alertdialog");
  await expect(disableDialog.getByRole("heading", { name: de("admin", "user.disableTitle").replace("{name}", "Max Beispiel") })).toBeVisible();
  await expect(disableDialog.getByText(de("admin", "user.disableDescription"))).toBeVisible();
  await disableDialog.getByRole("button", { name: de("admin", "user.cancel") }).click();
  await page.getByRole("button", { name: de("admin", "user.deleteButton") }).click();
  const deleteDialog = page.getByRole("alertdialog");
  await expect(deleteDialog.getByText(de("admin", "user.deleteDescription"))).toBeVisible();
  await deleteDialog.getByLabel(de("admin", "user.deleteConfirm").replace("{email}", memberEmail)).fill("falsch@example.org");
  await deleteDialog.getByRole("button", { name: de("admin", "user.deleteButton") }).click();
  await expect(deleteDialog.getByText(de("admin", "server.doesntMatch"))).toBeVisible({ timeout: 30_000 });
  await deleteDialog.getByRole("button", { name: de("admin", "user.cancel") }).click();
  await expect(page.getByText(de("admin", "user.twoFactorOff").replace("{name}", "Max Beispiel"))).toBeVisible();
  await expectNoEnglish(page, [...NAMESPACES], fixtures);

  // Branding: Identity (a refusal in German), Theme, Emails and Pages.
  await page.goto("/settings/branding");
  await waitForHydration(page);
  await expect(bar.getByRole("heading", { level: 1 })).toHaveText(de("admin", "branding.title"));
  await expect(page.getByText(de("admin", "assets.default")).first()).toBeVisible();
  await expect(page.getByRole("button", { name: de("admin", "assets.upload") }).first()).toBeVisible();
  const appName = page.getByLabel(de("admin", "identity.appName"));
  const saved = await appName.inputValue();
  await appName.fill("");
  await expect(page.getByText(de("admin", "server.appNameRequired"))).toBeVisible({ timeout: 30_000 });
  await appName.fill(saved);
  await expectNoEnglish(page, [...NAMESPACES], fixtures);

  const tabs = page.getByRole("navigation", { name: de("admin", "branding.title") });
  await tabs.getByRole("link", { name: de("admin", "branding.tabs.theme") }).click();
  await expect(page.getByText(de("admin", "theme.surfacesDescription"))).toBeVisible();
  await expect(page.getByLabel(`${de("admin", "theme.colors.primary")} (hell)`, { exact: true })).toBeVisible();
  await expect(page.getByLabel("Hintergrund (dunkel)", { exact: true })).toBeVisible();
  await expect(page.getByLabel(de("admin", "theme.previewLight"))).toBeVisible();
  await expect(page.getByLabel(de("admin", "theme.previewDark"))).toBeVisible();
  await expect(page.getByText(/^Kontrast der Schaltfläche: \d+,\d:1/).first()).toBeVisible();
  await expectNoEnglish(page, [...NAMESPACES], fixtures);
  // The wrong-contrast refusal comes back in German too.
  await page.getByLabel(`${de("admin", "theme.colors.primary")} (hell)`, { exact: true }).fill("#fafafa");
  await expect(page.getByText(/^Zu nah (an|am) /).first()).toBeVisible({ timeout: 30_000 });
  await page.getByLabel(`${de("admin", "theme.colors.primary")} (hell)`, { exact: true }).fill("");
  await expect(page.getByText(/^Zu nah (an|am) /)).toHaveCount(0, { timeout: 30_000 });

  await tabs.getByRole("link", { name: de("admin", "branding.tabs.emails") }).click();
  await expect(page.getByText(de("admin", "emails.previewText"))).toBeVisible();
  await expect(page.getByLabel(de("admin", "emails.footerLabel"), { exact: true })).toHaveAttribute("placeholder", /Gesendet von /);
  await expectNoEnglish(page, [...NAMESPACES], fixtures);

  await tabs.getByRole("link", { name: de("admin", "branding.tabs.pages") }).click();
  await expect(page.getByText(de("admin", "pages.noticeDescription"))).toBeVisible();
  await expect(page.getByLabel(de("admin", "pages.headline"))).toHaveAttribute("placeholder", de("booking", "landing.headline"));
  await expectNoEnglish(page, [...NAMESPACES], fixtures);
});
