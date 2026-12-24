import { type Browser, expect, test } from "./fixtures";
import { execSql, expectAccessible, guardBrowserErrors, pickDate, pickOption, waitForHydration } from "./helpers";
import { closeWorldPool, type Persona, seed, TZ, type World } from "./world";

/**
 * Time off's "Send people to" (AVL-009): the member names a teammate for days away, and their booking page then
 * says until when and links to that teammate, never with the reason or the note. A team's manager marking a
 * member's days is offered the people of the team they run.
 */
guardBrowserErrors();
test.describe.configure({ timeout: 120_000 });

let world: World;
test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  world = await seed(browser);
});
test.afterAll(closeWorldPool);

async function as(browser: Browser, who: Persona, width = 1440) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: TZ, locale: "en-US", ...(who !== "booker" && { storageState: world.state[who] }) });
  return { context, page: await context.newPage() };
}

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(Date.now());

test("the member names a teammate; their booking page links there, without the reason or the note", async ({ browser }) => {
  const { context, page } = await as(browser, "member");
  try {
    await page.goto("/availability/time-off?sheet=new");
    await waitForHydration(page);
    const sheet = page.locator("[data-shell=sheet]");
    const cover = sheet.getByLabel("Send people to");
    await expect(cover).toHaveText("No one");
    await expect(sheet).toContainText("Your reason and note stay private.");
    await cover.click();
    await expect(page.getByRole("option")).toHaveText(["No one", "Ines Mora", "Luis Vega", "Sam Lee"]);
    await page.keyboard.press("Escape");
    await pickDate(page, sheet.getByLabel("From", { exact: true }), today());
    await pickOption(page, sheet.getByLabel("Reason"), "Sick");
    await sheet.getByLabel("Note").fill("Clinic appointment");
    await pickOption(page, cover, "Luis Vega");
    await expectAccessible(page);
    await sheet.getByRole("button", { name: "Save" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("time-off-row")).toContainText("Sends people to Luis Vega");

    for (const width of [1440, 390]) {
      const guest = await as(browser, "booker", width);
      await guest.page.goto(`/${world.usernames.member}/coffee`);
      const notice = guest.page.locator("[data-away-notice]");
      await expect(notice).toContainText(/^Ana Ruiz is away through .+\. Book with Luis Vega$/);
      await expect(guest.page.locator("main")).not.toContainText("Clinic");
      await expect(guest.page.locator("main")).not.toContainText("Sick");
      // Inside the one card, above the calendar.
      await expect(guest.page.locator("[data-public-card] [data-away-notice]")).toHaveCount(1);
      await expectAccessible(guest.page);
      // The profile page says the same, by the same rule.
      await guest.page.goto(`/${world.usernames.member}`);
      const onProfile = guest.page.locator("[data-public-card] [data-away-notice]");
      await expect(onProfile).toContainText(/^Ana Ruiz is away through .+\. Book with Luis Vega$/);
      await expect(guest.page.locator("main")).not.toContainText(/Clinic|Sick/);
      await expectAccessible(guest.page);
      await guest.page.goto(`/${world.usernames.member}/coffee`);
      if (width === 390) {
        await notice.getByRole("link", { name: "Book with Luis Vega" }).click();
        await expect(guest.page).toHaveURL(new RegExp(`/${world.usernames.manager}$`));
      }
      await guest.context.close();
    }
  } finally {
    await execSql(`DELETE FROM out_of_office WHERE user_id = $1`, [world.ids.member]);
    await context.close();
  }
});

test("away with no one named: the booking page shows nothing of it", async ({ browser }) => {
  // Time off entered before "Send people to" existed, or with "No one": the absence stays the person's own.
  await execSql(
    `INSERT INTO out_of_office (id, user_id, start_at, end_at, reason, notes) VALUES (gen_random_uuid()::text, $1, now() - interval '1 hour', now() + interval '2 days', 'vacation', 'At the sea')`,
    [world.ids.member],
  );
  try {
    const guest = await as(browser, "booker", 390);
    await guest.page.goto(`/${world.usernames.member}/coffee`);
    await expect(guest.page.getByRole("heading", { name: /coffee/i }).first()).toBeVisible();
    await expect(guest.page.locator("[data-away-notice]")).toHaveCount(0);
    await expect(guest.page.locator("main")).not.toContainText(/is away|At the sea|Vacation/i);
    await guest.page.goto(`/${world.usernames.member}`);
    await expect(guest.page.getByRole("heading", { name: "Ana Ruiz" })).toBeVisible();
    await expect(guest.page.locator("[data-away-notice]")).toHaveCount(0);
    await guest.context.close();
  } finally {
    await execSql(`DELETE FROM out_of_office WHERE user_id = $1`, [world.ids.member]);
  }
});

test("a manager marking a member's days is offered the people of the team they run", async ({ browser }) => {
  const { context, page } = await as(browser, "manager");
  await page.goto(`/teams/${world.team}?tab=availability`);
  await page.getByRole("button", { name: "More actions for Ana Ruiz" }).click();
  await page.getByRole("menuitem", { name: "Add time off" }).click();
  const sheet = page.locator("[data-shell=sheet]");
  await expect(sheet.getByRole("heading", { name: "New time off for Ana Ruiz" })).toBeVisible();
  await expect(sheet).toContainText("With someone chosen, Ana Ruiz’s booking pages show until when they’re away and link to this person; with No one, they show nothing.");
  await sheet.getByLabel("Send people to").click();
  await expect(page.getByRole("option")).toHaveText(["No one", "Ines Mora", "Luis Vega", "Sam Lee"]);
  await page.keyboard.press("Escape");
  await expectAccessible(page);
  await context.close();
});
