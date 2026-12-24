import { type Browser, expect, type Page, test } from "./fixtures";
import { expectAccessible, guardBrowserErrors } from "./helpers";
import { waitForEmail } from "./mailpit";
import { closeWorldPool, type Persona, seed, TZ, type World } from "./world";

/**
 * Bookings' "+ Booking" (BKG-017): a host books a meeting for someone on an event type the server lets them
 * book, at a free time or, with Any time, at a time they choose. The attendee gets the confirmation and the new
 * booking opens in the sheet. Each role is offered the event types the booking allows it.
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

async function openNew(page: Page) {
  await page.goto("/bookings");
  await page.locator("[data-shell=top-bar]").getByRole("link", { name: "Booking" }).click();
  await expect(page).toHaveURL(/[?&]sheet=new/);
  await expect(sheet(page).getByRole("heading", { name: "New booking" })).toBeVisible();
}

async function eventTypes(page: Page): Promise<string[]> {
  await expect(async () => {
    await sheet(page).getByLabel("Event type", { exact: true }).click();
    await expect(page.getByRole("listbox")).toBeVisible({ timeout: 1000 });
  }).toPass();
  const names = await page.getByRole("option").allTextContents();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  return names;
}

test("a member books a free time of their own event type for someone", async ({ browser }) => {
  const { context, page } = await as(browser, "member");
  await openNew(page);
  // Their own type, and the team's types they host; nothing of the manager's.
  expect(await eventTypes(page)).toEqual(["Coffee chat", "Onboarding · Customer Success", "Quarterly review · Customer Success"]);
  await expectAccessible(page);

  const calendar = sheet(page).locator('section[aria-label="Choose a date"]');
  await expect(calendar).toHaveAttribute("aria-busy", "false", { timeout: 15_000 });
  const days = calendar.getByRole("group", { name: "Days" }).locator("button:not([disabled])");
  if ((await days.count()) === 0) {
    await sheet(page).getByRole("button", { name: "Next month" }).click();
    await expect(calendar).toHaveAttribute("aria-busy", "false", { timeout: 15_000 });
  }
  await days.first().click();
  const slot = sheet(page).locator('section[aria-label="Choose a time"] li button').first();
  await slot.click();
  await expect(slot).toHaveAttribute("aria-pressed", "true");

  await sheet(page).getByLabel("Name", { exact: true }).fill("Kim Lee");
  await sheet(page).getByLabel("Email", { exact: true }).fill("kim.lee@example.com");
  await expect(sheet(page).getByTestId("host-booking-who")).toHaveText("Kim Lee gets the confirmation and a link to manage it.");
  await expectAccessible(page);
  await sheet(page).locator("[data-shell=sheet-foot]").getByRole("button", { name: /Book/ }).click();

  // The new booking opens in the sheet, and the attendee has their confirmation.
  await expect(page).toHaveURL(/[?&]booking=/);
  await expect(sheet(page).getByRole("heading", { name: /Kim Lee/ })).toBeVisible();
  await waitForEmail("kim.lee@example.com", /Coffee chat/);
  await context.close();
});

test("any time is a day and a time, and a missing name or address is said under its field", async ({ browser }) => {
  const { context, page } = await as(browser, "member");
  await openNew(page);
  await sheet(page).getByRole("switch", { name: "Any time" }).click();
  await expect(sheet(page).locator('section[aria-label="Choose a date"]')).toHaveCount(0);
  await expect(sheet(page).getByLabel("Day", { exact: true })).toBeVisible();
  await expect(sheet(page).getByLabel("Time", { exact: true })).toBeVisible();
  await expectAccessible(page);
  // Missing a name and an address: each says so under its field, and the sheet stays.
  await sheet(page).locator("[data-shell=sheet-foot]").getByRole("button", { name: /Book/ }).click();
  await expect(sheet(page).locator("#host-booking-name-error")).toHaveText("Enter their name.");
  await expect(sheet(page).locator("#host-booking-email-error")).toHaveText("Enter their email address.");
  await expect(page).toHaveURL(/[?&]sheet=new/);
  await context.close();
});

test("a manager is offered their own types, their managed copy and the team's", async ({ browser }) => {
  const { context, page } = await as(browser, "manager");
  await openNew(page);
  expect(await eventTypes(page)).toEqual(["Consultation", "Intro call", "Product demo", "Onboarding · Customer Success", "Quarterly review · Customer Success"]);
  await context.close();
});

test("at 390 the sheet is the screen and nothing is cut", async ({ browser }) => {
  const { context, page } = await as(browser, "member", 390);
  await page.goto("/bookings?sheet=new");
  await expect(sheet(page).getByRole("heading", { name: "New booking" })).toBeVisible();
  const box = await sheet(page).boundingBox();
  expect(box?.width).toBe(390);
  const overflow = await sheet(page).evaluate((el) => [...el.querySelectorAll("input, button, [role=combobox]")].filter((c) => c.getBoundingClientRect().right > el.getBoundingClientRect().right + 0.5 && !c.closest("[role=group]")).length);
  expect(overflow).toBe(0);
  await expectAccessible(page);
  await context.close();
});
