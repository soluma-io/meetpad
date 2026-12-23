import { type Browser, expect, type Page, test } from "./fixtures";
import {
  configureProfile,
  createEventType,
  execSql,
  firstSlotButton,
  guardBrowserErrors,
  pickFirstAvailableDay,
  signUpVerified,
} from "./helpers";
import { uniqueEmail } from "./mailpit";

guardBrowserErrors();

test("a new account: the open set-up steps under Needs you, an empty Coming up, no tiles", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpVerified(page, "Nia New", "home");
  const main = page.locator("[data-shell=main]");
  await expect(page.locator("[data-shell=top-bar] h1")).toHaveText("Home");
  await expect(page.locator("[data-shell=top-bar]").getByRole("link", { name: "Event type" })).toHaveAttribute("href", "/event-types/new");
  await expect(main.getByText(/^Good (morning|afternoon|evening), Nia\.$/)).toBeVisible();

  const needs = main.getByRole("region", { name: "Needs you" });
  // The email is verified already, so its step is gone; the rest are open.
  await expect(needs.getByText("Verify your email address")).toHaveCount(0);
  await expect(needs.getByRole("listitem")).toHaveCount(4);
  // Payments to check are for whoever has some.
  await expect(needs.locator("[data-needs^=payment]")).toHaveCount(0);
  await expect(needs.getByRole("link", { name: "Choose username" })).toHaveAttribute("href", "/settings");
  await expect(needs.getByRole("link", { name: "Create event type" })).toHaveAttribute("href", "/event-types/new");
  await expect(needs.getByRole("link", { name: "Connect calendar" })).toHaveAttribute("href", "/availability/calendars");

  const comingUp = main.getByRole("region", { name: "Coming up" });
  await expect(comingUp.getByRole("heading", { name: "Nothing in the next 7 days" })).toBeVisible();
  // No tiles, no week line without bookings, no booking page line without a username.
  await expect(main.getByText("At a glance")).toHaveCount(0);
  await expect(main.locator("[data-home=week]")).toHaveCount(0);
  await expect(main.getByRole("button", { name: /Copy/ })).toHaveCount(0);

  // Needs you on the left, Coming up on the right.
  const [left, right] = await Promise.all([needs.boundingBox(), comingUp.boundingBox()]);
  expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x);

  await needs.getByRole("link", { name: "Connect calendar" }).click();
  await expect(page).toHaveURL(/\/availability\/calendars$/);
});

async function hostWithOneBooking(page: Page, browser: Browser): Promise<string> {
  const email = await signUpVerified(page, "Hana Host", "homebk");
  const username = `hana${Date.now().toString(36)}`;
  await configureProfile(page, username, "Europe/Istanbul");
  await createEventType(page, "Intro call", { minNotice: "0" });
  const context = await browser.newContext({ timezoneId: "Europe/Istanbul", locale: "en-US" });
  const guest = await context.newPage();
  await guest.goto(`/${username}/intro-call`);
  await pickFirstAvailableDay(guest);
  await (await firstSlotButton(guest)).click();
  await guest.getByLabel("Your name").fill("Bob Booker");
  await guest.getByLabel("Email").fill(uniqueEmail("booker"));
  await guest.getByRole("button", { name: "Confirm booking" }).click();
  await expect(guest.getByRole("heading", { name: /You are scheduled/ })).toBeVisible({ timeout: 20_000 });
  await context.close();
  // The first free slot can be any day; Home lists seven days, so move it three days out (past tomorrow).
  const host = `(SELECT id FROM "user" WHERE email = $1)`;
  await execSql(`UPDATE booking SET start_at = now() + interval '3 days', end_at = now() + interval '3 days 30 minutes' WHERE organizer_id = ${host}`, [email]);
  await execSql(`UPDATE booking_host SET blocked_start = now() + interval '3 days', blocked_end = now() + interval '3 days 30 minutes' WHERE user_id = ${host}`, [email]);
  return username;
}

test("with a booking later in the week: it is under Coming up, the row opens the booking sheet", async ({ page, browser }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const username = await hostWithOneBooking(page, browser);
  await page.goto("/home");
  const main = page.locator("[data-shell=main]");
  await expect(main.getByText("At a glance")).toHaveCount(0);

  // Only the step still open is left: no calendar is connected.
  const needs = main.getByRole("region", { name: "Needs you" });
  await expect(needs.getByRole("listitem")).toHaveCount(1);
  await expect(needs.getByRole("link", { name: "Connect calendar" })).toBeVisible();

  const bookingPage = main.getByRole("region", { name: "Your booking page" });
  await expect(bookingPage.getByRole("link", { name: new RegExp(`/${username}$`) })).toBeVisible();
  await expect(bookingPage.getByRole("button", { name: "Copy link" })).toBeVisible();

  const comingUp = main.getByRole("region", { name: "Coming up" });
  // Three days out: a weekday and date, not Today or Tomorrow.
  await expect(comingUp.getByRole("heading", { name: /^(Today|Tomorrow)$/ })).toHaveCount(0);
  const row = comingUp.locator("a[href*='/bookings?booking=']");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Intro call · Bob Booker");
  await row.click();
  await expect(page).toHaveURL(/\/bookings\?booking=/);
  await expect(page.locator("[data-shell=sheet]")).toContainText("Bob Booker");
  // It lands on Bookings, the Upcoming tab picked: a tab of the page, not a child in the menu.
  await expect(page.locator("[data-shell=top-bar] h1")).toHaveText("Bookings");
  await expect(page.locator("[data-shell=view-row]").getByRole("link", { name: /^Upcoming/ })).toHaveAttribute("aria-current", "page");
  await expect(page.locator("[data-shell=panel]").first().getByRole("link", { name: /^Upcoming/ })).toHaveCount(0);
});

test("on a phone Home is one column, Needs you first, with no sideways scroll", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await signUpVerified(page, "Pat Phone", "homephone");
  const main = page.locator("[data-shell=main]");
  const needs = main.getByRole("region", { name: "Needs you" });
  const comingUp = main.getByRole("region", { name: "Coming up" });
  await expect(needs).toBeVisible();
  const [top, bottom] = await Promise.all([needs.boundingBox(), comingUp.boundingBox()]);
  expect(top!.y + top!.height).toBeLessThanOrEqual(bottom!.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
