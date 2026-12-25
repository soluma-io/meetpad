import { type Browser, expect, type Page, test } from "./fixtures";
import { expectAccessible, guardBrowserErrors } from "./helpers";
import { waitForEmail } from "./mailpit";
import { closeWorldPool, type Persona, seed, TZ, type World } from "./world";

/**
 * Booking changes from Bookings (BKG-015, BKG-016): a new location and more guests from the booking's sheet, each
 * saying who gets an email before it goes; several bookings at once from the list's selection, saying how many
 * bookings and emails. Each role is offered what the server allows it.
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

/** The sheet footer's ⋮, once the page is live. */
async function sheetMenu(page: Page, item: string) {
  await expect(async () => {
    await sheet(page).locator("[data-shell=sheet-foot]").getByRole("button", { name: "More actions" }).click();
    await expect(page.getByRole("menuitem", { name: item })).toBeVisible({ timeout: 1000 });
  }).toPass();
  await page.getByRole("menuitem", { name: item }).click();
}

test("a host changes the location and adds a guest, told first who gets an email", async ({ browser }) => {
  const { context, page } = await as(browser, "member");
  await page.goto("/bookings");
  await expect(sheet(page).getByRole("heading", { name: "Onboarding with Lena Fischer" })).toBeVisible();

  await sheetMenu(page, "Change location");
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("2 people get an updated invitation: Lena Fischer and you.");
  await dialog.getByLabel("Where").click();
  await page.getByRole("option", { name: "In person" }).click();
  await dialog.getByLabel("Address").fill("Hauptstraße 5, Berlin");
  await dialog.getByRole("button", { name: "Change location" }).click();
  await expect(sheet(page)).toContainText("The location was updated.");
  await expect(sheet(page)).toContainText("Hauptstraße 5, Berlin");
  // Lena booked in German: her update is worded in German, its lines kept apart in the plain text too.
  const moved = await waitForEmail("lena.fischer@example.com", /^Aktualisiert: Onboarding with Lena Fischer$/);
  const text = moved.text.replace(/\r\n/g, "\n");
  expect(text).toContain("Der Ort dieser Buchung hat sich geändert.\n\nOnboarding with Lena Fischer\n");
  expect(text).toContain("\nWo: Hauptstraße 5, Berlin\n");
  expect(text).toContain("Buchung ansehen");
  expect(text).not.toMatch(/location|Where:|View booking/);

  await sheetMenu(page, "Add guests");
  await expect(dialog).toContainText("Each new guest gets the invitation");
  await dialog.getByLabel("Email addresses, one per line (up to 10)").fill("kai.brandt@example.com");
  await expect(dialog).toContainText("The new guest gets the invitation, and 2 people already on it an update: Lena Fischer and you.");
  await dialog.getByRole("button", { name: "Add 1 guest" }).click();
  await expect(sheet(page)).toContainText("Added 1 guest.");
  await expect(sheet(page)).toContainText("kai.brandt@example.com");
  await expect.poll(async () => (await waitForEmail("lena.fischer@example.com", /^Aktualisiert: Onboarding/)).text).toContain("Zu dieser Buchung wurden Gäste hinzugefügt.");
  await context.close();
});

test("a member's own list offers selection on their own bookings only", async ({ browser }) => {
  const { context, page } = await as(browser, "member", 390);
  await page.goto("/bookings?select=1");
  await expect(page.getByRole("checkbox")).toHaveCount(1);
  // The team's view is not theirs to run: it narrows their own bookings, so the selection is still only theirs.
  await page.goto(`/bookings?team=${world.team}&select=1`);
  await expect(page.getByRole("checkbox")).toHaveCount(1);
  await context.close();
});

test("a manager selects the team's bookings and cancels two, told how many emails go out (each booker and host)", async ({ browser }) => {
  const { context, page } = await as(browser, "manager");
  await page.goto(`/bookings?team=${world.team}`);
  await expectAccessible(page);
  await page.getByRole("link", { name: "Select" }).click();
  await expect(page).toHaveURL(/select=1/);
  // While selecting, no booking opens beside the list.
  await expect(sheet(page)).toHaveCount(0);
  await expect(async () => {
    await page.getByRole("checkbox", { name: /Onboarding with Selin Aydin/ }).click({ timeout: 1000 });
    await expect(page.getByTestId("bulk-bar")).toContainText("1 selected", { timeout: 1000 });
  }).toPass();
  await page.getByRole("checkbox", { name: /Onboarding with Lena Fischer/ }).click();
  const bar = page.getByTestId("bulk-bar");
  await expect(bar).toContainText("2 selected");
  await expectAccessible(page);
  // The manager hosts Selin's booking, not Lena's: the team's right cancels both. (The seeded bookings can't be
  // moved online, so none offers a new time; who may ask for one is the unit and integration tests'.)
  await expect(bar.getByRole("button", { name: "Cancel (2)" })).toBeEnabled();
  await expect(bar.getByRole("button", { name: /Ask for new times/ })).toHaveCount(0);
  await page.getByRole("checkbox", { name: /Onboarding with Lena Fischer/ }).click();
  await page.getByRole("checkbox", { name: /Product demo with Ravi Shah/ }).click();
  await expect(bar).toContainText("2 selected");
  await bar.getByRole("button", { name: "Cancel (2)" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("heading", { name: "Cancel 2 bookings?" })).toBeVisible();
  await expect(dialog).toContainText("4 emails go out");
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Cancel 2 bookings" }).click();
  await expect(bar).toContainText("2 bookings changed.");
  await expect(page.getByRole("checkbox", { name: /Selin Aydin/ })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: /Ravi Shah/ })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: /Lena Fischer/ })).toHaveCount(1);
  await context.close();
});
