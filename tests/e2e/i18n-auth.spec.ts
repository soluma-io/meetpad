import { expect, test } from "./fixtures";
import { guardBrowserErrors } from "./helpers";
import { de, expectNoEnglish } from "./i18n";

guardBrowserErrors();

// No session: the language comes from the browser's Accept-Language header.
test.describe("German browser, signed out", () => {
  test.use({ locale: "de-DE" });

  test("sign-in is German", async ({ page }) => {
    await page.goto("/login");
    await expect(page.locator("html")).toHaveAttribute("lang", "de");
    await expect(page.getByRole("heading", { name: de("auth", "login.title") })).toBeVisible();
    await expect(page.getByRole("button", { name: de("auth", "login.submit"), exact: true })).toBeVisible();
    await expect(page.getByLabel(de("auth", "fields.email"))).toBeVisible();
    await expect(page.getByRole("link", { name: de("auth", "login.forgot") })).toBeVisible();
    await page.getByRole("button", { name: de("auth", "login.useMagicLink") }).click();
    await expect(page.getByRole("button", { name: de("auth", "login.magicSubmit") })).toBeVisible();
    await expectNoEnglish(page, ["auth", "common"], ["MeetPad"]);
  });

  test("a wrong password shows the German error", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel(de("auth", "fields.email")).fill("niemand@example.test");
    await page.getByLabel(de("auth", "fields.password")).fill("falsches-Passwort-1");
    await page.getByRole("button", { name: de("auth", "login.submit"), exact: true }).click();
    await expect(page.getByText(de("auth", "errors.invalidEmailOrPassword"))).toBeVisible();
  });

  test("sign-up is German", async ({ page }) => {
    await page.goto("/signup");
    await expect(page.getByRole("heading", { name: de("auth", "signup.title") })).toBeVisible();
    await expect(page.getByRole("button", { name: de("auth", "signup.submit") })).toBeVisible();
    await expect(page.getByText(de("auth", "fields.passwordHint"))).toBeVisible();
    await expectNoEnglish(page, ["auth", "common"], ["MeetPad"]);
  });

  test("forgot-password is German", async ({ page }) => {
    await page.goto("/forgot-password");
    await expect(page.getByRole("heading", { name: de("auth", "forgot.title") })).toBeVisible();
    await expect(page.getByRole("button", { name: de("auth", "forgot.submit") })).toBeVisible();
    await expectNoEnglish(page, ["auth", "common"], ["MeetPad"]);
  });

  test("check-email is German", async ({ page }) => {
    await page.goto("/check-email?email=erika%40example.test");
    await expect(page.getByRole("heading", { name: de("auth", "checkEmail.title") })).toBeVisible();
    await expect(page.getByRole("link", { name: de("auth", "checkEmail.back") })).toBeVisible();
    await expectNoEnglish(page, ["auth", "common"], ["MeetPad", "erika@example.test"]);
  });

  test("the reset page with a bad link is German", async ({ page }) => {
    await page.goto("/reset-password");
    await expect(page.getByText(de("auth", "reset.invalidLink"))).toBeVisible();
  });

  test("the disabled-account notice on sign-in is German", async ({ page }) => {
    await page.goto("/login?error=disabled");
    await expect(page.getByText(de("auth", "login.notices.disabled"))).toBeVisible();
  });
});

test.describe("German browser, ?lang=en", () => {
  test.use({ locale: "de-DE" });

  test("?lang=en shows English and the links keep it", async ({ page }) => {
    await page.goto("/login?lang=en");
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Sign up" })).toHaveAttribute("href", "/signup?lang=en");
  });
});
