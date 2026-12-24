import { type Browser, expect, type Page, test } from "./fixtures";
import {
  configureProfile,
  createEventType,
  execSql,
  expectAccessible,
  expectSaved,
  expectTopBar,
  firstSlotButton,
  guardBrowserErrors,
  pickDate,
  pickOption,
  queryValue,
  signUpVerified,
  waitForHydration,
} from "./helpers";
import { uniqueEmail } from "./mailpit";

guardBrowserErrors();

/** From the Availability list into the default schedule's page. */
async function openWorkingHours(page: Page) {
  await page.goto("/availability");
  await page
    .locator("[data-shell=main]")
    .getByRole("link", { name: /^Working hours/ })
    .click();
  await expect(page).toHaveURL(/\/availability\/[^/?]+$/);
  await waitForHydration(page);
}

test("the list: one row per schedule, + Schedule and the troubleshooter in the top bar", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpVerified(page, "Lia List", "avlist");
  await page.goto("/availability");

  const bar = page.locator("[data-shell=top-bar]");
  await expect(bar.getByRole("heading", { name: "Availability", level: 1 })).toBeVisible();
  await expect(bar.getByRole("link", { name: "Schedule", exact: true })).toBeVisible();
  await bar.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Troubleshooter" })).toHaveAttribute(
    "href",
    "/availability/troubleshoot",
  );
  await page.keyboard.press("Escape");

  const list = page.getByRole("list", { name: "Schedules" });
  const row = list.getByRole("link", { name: /^Working hours/ });
  await expect(row).toContainText("Default");
  await expect(row).toContainText("Mon – Fri · 09:00 – 17:00");
  await expectAccessible(page);
});

test("a schedule's page: path, ⋮, name and time zone, a row per day, Save in the footer", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpVerified(page, "Ava Availability", "avail");
  await openWorkingHours(page);

  const bar = page.locator("[data-shell=top-bar]");
  await expectTopBar(page, "Availability", ["Working hours"]);
  await expect(bar.locator("h1").getByRole("link", { name: "Availability" })).toHaveAttribute("href", "/availability");
  await expect(bar.getByRole("button", { name: "Save" })).toHaveCount(0);
  await expect(bar.getByRole("link", { name: /New schedule|Schedule/ })).toHaveCount(0);
  await bar.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Make default" })).toBeDisabled();
  await expect(page.getByRole("menuitem", { name: "Troubleshooter" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Delete" })).toBeDisabled();
  await page.keyboard.press("Escape");

  const main = page.locator("[data-shell=main]");
  await expect(main.getByText("Default schedule · Used by 0 event types")).toBeVisible();
  await expect(main.getByLabel("Name")).toHaveValue("Working hours");
  await expect(main.getByLabel("Time zone")).toBeVisible();
  await expect(main.getByText("40 hours a week")).toBeVisible();
  for (const day of ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]) {
    await expect(main.getByRole("switch", { name: `${day} available` })).toBeVisible();
  }
  await expect(main.getByRole("combobox", { name: "Monday range 1 start" })).toBeVisible();
  await expect(main.getByRole("combobox", { name: "Monday range 1 end" })).toBeVisible();
  await expect(main.getByRole("button", { name: "Remove Monday range 1" })).toBeVisible();
  await expect(main.getByRole("button", { name: "Add a range to Monday" })).toBeVisible();
  await expect(main.getByTestId("day-row").filter({ hasText: "Sunday" })).toContainText("Unavailable");
  await expect(main.getByText("Date overrides", { exact: true })).toBeVisible();
  // "+ Add an override" sits at the end of the section's heading line, like every section's add button.
  await expect(
    main.locator("[data-section-head]", { has: page.getByRole("heading", { name: "Date overrides" }) }).getByRole("button", { name: "Add an override" }),
  ).toBeVisible();
  await expect(main.getByText("Week at a glance")).toHaveCount(0);

  await main.getByRole("button", { name: "Copy Monday’s hours to other days" }).click();
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Copy Monday’s hours to" })).toBeVisible();
  await page.keyboard.press("Escape");

  const footer = page.locator("[data-shell=save-footer]");
  await expect(footer.getByRole("button", { name: "Save" })).toBeVisible();
  await expectAccessible(page);
});

test("editing the hours: add and remove a range, turn a day on, discard, save", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpVerified(page, "Eddie Edit", "avedit");
  await openWorkingHours(page);
  const main = page.locator("[data-shell=main]");
  const footer = page.locator("[data-shell=save-footer]");

  await main.getByRole("button", { name: "Add a range to Monday" }).click();
  await expect(main.getByRole("combobox", { name: "Monday range 2 start" })).toHaveText("17:00");
  await expect(footer).toContainText("Unsaved changes");
  await footer.getByRole("button", { name: "Discard" }).click();
  await expect(main.getByRole("combobox", { name: "Monday range 2 start" })).toHaveCount(0);
  await expect(footer).not.toContainText("Unsaved changes");

  await main.getByRole("switch", { name: "Saturday available" }).click();
  await expect(main.getByRole("combobox", { name: "Saturday range 1 start" })).toHaveText("09:00");
  await main.getByRole("button", { name: "Remove Friday range 1" }).click();
  await expect(main.getByTestId("day-row").filter({ hasText: "Friday" })).toContainText("Unavailable");
  await footer.getByRole("button", { name: "Save" }).click();
  await expect(footer.getByText("Schedule saved.")).toBeVisible();
  await page.reload();
  await expect(main.getByRole("switch", { name: "Saturday available" })).toBeChecked();
  await expect(main.getByRole("switch", { name: "Friday available" })).not.toBeChecked();
});

test("on a phone the time zone and the day rows fit the width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signUpVerified(page, "Pia Phone", "avphone");
  await openWorkingHours(page);
  const main = page.locator("[data-shell=main]");
  await expect(main.getByLabel("Time zone")).toBeInViewport();
  const copy = main.getByRole("button", { name: "Copy Monday’s hours to other days" });
  await copy.scrollIntoViewIfNeeded();
  const box = (await copy.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(page.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" })).toBeVisible();
});

test("a new schedule is made in the side panel; Make default moves the marker", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpVerified(page, "Ned Newschedule", "avnew");
  await page.goto("/availability");
  await page.locator("[data-shell=top-bar]").getByRole("link", { name: "Schedule", exact: true }).click();
  const sheet = page.locator("[data-shell=sheet]");
  await expect(sheet.getByRole("heading", { name: "New schedule" })).toBeVisible();
  await expect(sheet.getByLabel("Name")).toBeVisible();
  await expect(sheet.getByLabel("Time zone")).toBeVisible();
  await sheet.getByLabel("Name").fill("Support hours");
  await sheet.getByRole("button", { name: "Save" }).click();
  const bar = page.locator("[data-shell=top-bar]");
  await expectTopBar(page, "Availability", ["Support hours"]);
  await expect(page).toHaveURL(/\/availability\/[^/?]+$/);

  await bar.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Make default" }).click();
  await expect(page.locator("[data-shell=main]").getByText(/^Default schedule/)).toBeVisible();

  await bar.getByRole("link", { name: "Availability" }).click();
  const list = page.getByRole("list", { name: "Schedules" });
  await expect(list.getByRole("link")).toHaveCount(2);
  await expect(list.getByRole("link", { name: /^Support hours/ })).toContainText("Default");
  await expect(list.getByRole("link", { name: /^Working hours/ })).not.toContainText("Default");
});

test("an old address for the new-schedule sheet beside a schedule opens it on the list", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpVerified(page, "Olly Oldlink", "avold");
  await openWorkingHours(page);
  await page.goto(`${page.url()}?sheet=new`);
  await expect(page).toHaveURL(/\/availability\?sheet=new$/);
  await expect(page.locator("[data-shell=sheet]").getByRole("heading", { name: "New schedule" })).toBeVisible();
});

test("the troubleshooter: under Availability, inputs in a filter row, a table of Time, Status and Because of", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpVerified(page, "Tess Trouble", "avtroub");
  await configureProfile(page, `tess${Date.now().toString(36)}`, "Europe/Istanbul");
  await createEventType(page, "Intro call", { minNotice: "0" });
  await page.goto("/availability/troubleshoot");
  const bar = page.locator("[data-shell=top-bar]");
  await expectTopBar(page, "Availability", ["Troubleshooter"]);
  await expect(bar.locator("h1").getByRole("link", { name: "Availability" })).toHaveAttribute("href", "/availability");
  await expect(bar.getByRole("link", { name: /New schedule/ })).toHaveCount(0);
  const row = page.getByRole("group", { name: "Event type, host and date" });
  await expect(row).toHaveAttribute("data-filter-row");
  await expect(row).toContainText("Event type");
  await expect(row).toContainText("Host");
  await expect(row).toContainText("Date");
  await expect(page.getByRole("columnheader", { name: "Time" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Status" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Because of" })).toBeVisible();
  // The heading writes the day as the picker does: one date, one way of writing it.
  const picked = (await row.locator("[data-slot=date-picker-trigger]").innerText()).trim();
  expect(picked).toMatch(/^\w{3}, \w{3} \d{1,2}, \d{4}$/);
  await expect(page.locator("h2", { hasText: "Europe/Istanbul" })).toContainText(picked);
  await expectAccessible(page);
  // On a phone the reason folds under the status, and the filters take the whole width.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("columnheader", { name: "Because of" })).toBeHidden();
  await expect(page.locator("[data-troubleshoot-slot] td span.block").first()).toBeVisible();
  const widths = await row.locator("[data-chip]").evaluateAll((chips) => chips.map((c) => Math.round(c.getBoundingClientRect().width)));
  expect(new Set(widths).size, `chips: ${widths}`).toBe(1);
});

const HOST_TZ = "Europe/Istanbul";
const DAY_MS = 86_400_000;
const isoOf = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: HOST_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);

/** Tuesday and Wednesday of next week, at least 7 days ahead, as yyyy-MM-dd. */
function tuesdayAndWednesday() {
  let at = Date.now() + 7 * DAY_MS;
  while (new Date(`${isoOf(at)}T12:00:00Z`).getUTCDay() !== 2) at += DAY_MS;
  return [isoOf(at), isoOf(at + DAY_MS)] as const;
}

/** A host with a public event type that can be booked at any time ahead, and a guest's page on it. */
async function bookableHost(page: Page, browser: Browser, name: string, prefix: string) {
  const email = await signUpVerified(page, name, prefix);
  const username = `${prefix}${Date.now().toString(36)}`;
  await configureProfile(page, username, HOST_TZ);
  await createEventType(page, "Intro call", { minNotice: "0" });
  await execSql(`UPDATE event_type SET horizon_type = 'unlimited' WHERE owner_user_id = (SELECT id FROM "user" WHERE email = $1)`, [email]);
  const context = await browser.newContext({ timezoneId: HOST_TZ, locale: "en-US" });
  const guest = await context.newPage();
  return { guest, url: `/${username}/intro-call`, email };
}

/** Whether the public page offers times on `iso`. */
async function expectDay(guest: Page, url: string, iso: string, state: "open" | "closed") {
  await guest.goto(`${url}?date=${iso}`);
  const calendar = guest.locator('section[aria-label="Choose a date"]');
  await expect(calendar).toHaveAttribute("aria-busy", "false", { timeout: 15_000 });
  const label = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", year: "numeric", month: "long", day: "numeric" }).format(Date.parse(`${iso}T12:00:00Z`));
  await expect(calendar.getByRole("button", { name: state === "open" ? label : `${label}, no times available`, exact: true })).toBeEnabled({ enabled: state === "open" });
}

test("time off: a day away closes on the booking page, the day after stays open; a wrong range and an overlap save nothing", async ({ page, browser }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { guest, url } = await bookableHost(page, browser, "Tia Timeoff", "avtoff");
  const [tuesday, wednesday] = tuesdayAndWednesday();
  await expectDay(guest, url, tuesday, "open");

  await page.goto("/availability/time-off");
  await waitForHydration(page);
  const main = page.locator("[data-shell=main]");
  const rows = page.getByTestId("time-off-row");
  await expect(page.locator("[data-shell=view-row] [aria-current=page]")).toHaveText("Time off");
  await expect(main.getByText("Nobody can book you on these days")).toBeVisible();
  await expectAccessible(page);

  const add = page.locator("[data-shell=top-bar]").getByRole("link", { name: "Time off", exact: true });
  const sheet = page.locator("[data-shell=sheet]");
  const save = sheet.getByRole("button", { name: "Save" });
  await add.click();
  await expect(sheet.getByRole("heading", { name: "New time off" })).toBeVisible();
  // No day picked: asked for at both fields.
  await save.click();
  await expect(sheet.getByText("Pick a day", { exact: true })).toHaveCount(2);
  // The end before the start: the server's words at the field.
  await pickDate(page, sheet.getByLabel("To", { exact: true }), tuesday);
  // A day picked is no longer the one that was refused; the other field still asks.
  await expect(sheet.locator("#time-off-end-error")).toHaveCount(0);
  await expect(sheet.locator("#time-off-start-error")).toHaveText("Pick a day");
  await pickDate(page, sheet.getByLabel("From", { exact: true }), wednesday);
  await save.click();
  await expect(sheet.locator("#time-off-end-error")).toHaveText("End must be on or after start");
  await expectAccessible(page);
  await expect(rows).toHaveCount(0);
  await pickDate(page, sheet.getByLabel("From", { exact: true }), tuesday);
  await pickOption(page, sheet.getByLabel("Reason"), "Vacation");
  await sheet.getByLabel("Note").fill("At the sea");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(/\/availability\/time-off$/);
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Vacation · At the sea");
  await expectDay(guest, url, tuesday, "closed");
  await expectDay(guest, url, wednesday, "open");

  // The same day again: refused at the field, and still one entry.
  await add.click();
  await pickDate(page, sheet.getByLabel("From", { exact: true }), tuesday);
  await save.click();
  await expect(sheet.locator("#time-off-start-error")).toHaveText("This overlaps another out-of-office entry");
  await page.reload();
  await expect(rows).toHaveCount(1);
  await page.goto("/availability/time-off");

  // Edit: through Wednesday too.
  await rows.getByRole("button", { name: /^More actions for/ }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await expect(sheet.getByRole("heading", { name: "Edit time off" })).toBeVisible();
  await expect(sheet.getByLabel("Note")).toHaveValue("At the sea");
  await pickDate(page, sheet.getByLabel("To", { exact: true }), wednesday);
  // Without a connection: said in the sheet, in the words every save gives, and the sheet keeps what was picked.
  await page.context().setOffline(true);
  await save.click();
  await expect(sheet.getByRole("alert")).toHaveText("Couldn't save. Check your connection and try again.");
  await page.context().setOffline(false);
  await save.click();
  await expect(sheet).toHaveCount(0);
  await expectDay(guest, url, wednesday, "closed");
  await page.emulateMedia({ colorScheme: "dark" });
  await expectAccessible(page);

  // On a phone the row is whole and the sheet covers the page.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(rows.locator("span").first()).toBeVisible();
  const cut = await rows.locator("span").evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== "inline").length);
  expect(cut).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await add.click();
  await expect(sheet).toBeVisible();
  expect(await sheet.boundingBox()).toMatchObject({ x: 0, y: 0, width: 390 });
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });

  // A teammate named through the API who is in none of the person's teams any more: kept by name, refused at the field, and taken off.
  await page.getByRole("button", { name: /^More actions for/ }).click();
  const edit = await page.getByRole("menuitem", { name: "Edit" }).getAttribute("href");
  await page.keyboard.press("Escape");
  const entryId = new URL(edit!, page.url()).searchParams.get("entry")!;
  const formerId = `former-${entryId}`;
  await execSql(
    `INSERT INTO "user" (id, organization_id, name, email) SELECT $1::text, organization_id, 'Fay Former', $1::text || '@example.com' FROM "user" WHERE id = (SELECT user_id FROM out_of_office WHERE id = $2)`,
    [formerId, entryId],
  );
  await execSql(`UPDATE out_of_office SET forward_to_user_id = $1 WHERE id = $2`, [formerId, entryId]);
  await page.goto(edit!);
  await waitForHydration(page);
  const cover = sheet.getByLabel("Send people to");
  await expect(cover).toHaveText("Fay Former");
  await save.click();
  await expect(sheet.locator("#time-off-cover-error")).toHaveText("Pick a teammate from one of your teams");
  await expectAccessible(page);
  await pickOption(page, cover, "No one");
  await expect(cover).toHaveText("No one");
  await save.click();
  await expect(sheet).toHaveCount(0);
  await expect(rows).toHaveCount(1);
  await expect(rows).not.toContainText("Fay Former");
  expect(await queryValue<number>(`SELECT count(*)::int FROM out_of_office WHERE id = $1 AND forward_to_user_id IS NULL`, [entryId])).toBe(1);

  // Delete without a connection: said in the dialog, and the entry stays.
  await rows.getByRole("button", { name: /^More actions for/ }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = page.getByRole("alertdialog");
  await page.route("**/availability/time-off", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await dialog.getByRole("button", { name: "Delete time off" }).click();
  await expect(dialog).toContainText("Couldn't save. Check your connection and try again.");
  await page.unroute("**/availability/time-off");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(rows).toHaveCount(1);

  // Delete asks first; then both days open again.
  await rows.getByRole("button", { name: /^More actions for/ }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  await expect(rows).toHaveCount(1);
  await rows.getByRole("button", { name: /^More actions for/ }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete time off" }).click();
  await expect(rows).toHaveCount(0);
  await expectDay(guest, url, tuesday, "open");
  await expectDay(guest, url, wednesday, "open");
  await guest.context().close();
});

test("public holidays: a country's next holiday closes, its switch opens it; quick flips all hold; a failed save puts the switch back", async ({ page, browser }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { guest, url, email } = await bookableHost(page, browser, "Holly Holiday", "avholi");
  await page.goto("/availability/time-off");
  await waitForHydration(page);
  const rows = page.getByTestId("holiday-row");
  await expect(rows).toHaveCount(0);
  await page.getByLabel("Country").click();
  await page.getByPlaceholder("Search countries…").fill("Germany");
  await page.getByRole("option", { name: "Germany" }).click();
  await expect(rows.first()).toBeVisible();
  await expect(rows.getByRole("switch", { checked: false })).toHaveCount(0);
  await expectSaved(page);

  // The next one on a weekday after today (the default schedule has no weekends).
  const listed = await rows.evaluateAll((els) => els.map((el) => /(\w{3}), (\w{3} \d+, \d{4})/.exec(el.textContent ?? "")!.slice(1, 3)));
  const next = listed.findIndex(([weekday, day]) => !["Sat", "Sun"].includes(weekday) && Date.parse(`${day} UTC`) > Date.now() + DAY_MS);
  const iso = new Date(Date.parse(`${listed[next][1]} UTC`)).toISOString().slice(0, 10);
  await expectDay(guest, url, iso, "closed");
  await rows.nth(next).getByRole("switch").click();
  await expect(rows.nth(next)).toContainText("Working");
  await expectSaved(page);
  await expectDay(guest, url, iso, "open");
  await expectAccessible(page);

  // Two more at once: both are kept.
  const others = [0, 1, 2].filter((i) => i !== next).slice(0, 2);
  await page.evaluate(
    (at) => {
      const switches = document.querySelectorAll<HTMLElement>("[data-testid=holiday-row] [role=switch]");
      for (const i of at) switches[i].click();
    },
    others,
  );
  await expectSaved(page);
  await page.reload();
  await waitForHydration(page);
  await expect(rows.getByRole("switch", { checked: false })).toHaveCount(3);

  // No connection: said at the section, and the switch of a day off (none of the three above) is back.
  const dayOff = rows.nth([0, 1, 2, 3].find((i) => i !== next && !others.includes(i))!).getByRole("switch");
  await page.route("**/availability/time-off", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await dayOff.click();
  await expect(page.locator("#holiday-country-error")).toHaveText("Couldn't save. Check your connection and try again.");
  await expect(dayOff).toBeChecked();
  await page.unroute("**/availability/time-off");

  // A flip and another country in one breath: the country is saved with that day still worked.
  await page.getByLabel("Country").click();
  await page.getByPlaceholder("Search countries…").fill("Austria");
  const flipped = await dayOff.elementHandle();
  await page.getByRole("option", { name: "Austria", exact: true }).evaluate((option: HTMLElement, el) => {
    (el as HTMLElement).click();
    option.click();
  }, flipped);
  await expect(page.getByLabel("Country")).toHaveText("Austria");
  // Picking closes the list. Opened again before it is gone, it would still hold "Austria" in its search.
  await expect(page.getByPlaceholder("Search countries…")).toHaveCount(0);
  const stored = `SELECT country_code || ' ' || jsonb_array_length(disabled_dates) FROM holiday_setting WHERE user_id = (SELECT id FROM "user" WHERE email = $1)`;
  await expect.poll(() => queryValue<string>(stored, [email])).toBe("AT 4");
  await expectSaved(page);

  // None: no holidays, and nothing closed.
  await page.getByLabel("Country").click();
  await page.getByRole("option", { name: "None", exact: true }).click();
  await expect(rows).toHaveCount(0);
  await expectSaved(page);
  await page.reload();
  await expect(page.getByLabel("Country")).toHaveText("None");
  await guest.context().close();
});

test("limits: one booking a day closes a day that has one, an emptied field opens it, a wrong value is kept with its error", async ({ page, browser }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { guest, url } = await bookableHost(page, browser, "Lin Limits", "avlim");
  const [tuesday, wednesday] = tuesdayAndWednesday();
  await expectDay(guest, url, tuesday, "open");
  await (await firstSlotButton(guest)).click();
  await guest.getByLabel("Your name").fill("Bob Booker");
  await guest.getByLabel("Email").fill(uniqueEmail("booker"));
  await guest.getByRole("button", { name: "Confirm booking" }).click();
  await expect(guest.getByRole("heading", { name: /You are scheduled/ })).toBeVisible({ timeout: 20_000 });
  await expectDay(guest, url, tuesday, "open");

  await page.goto("/availability/limits");
  await waitForHydration(page);
  await expect(page.locator("[data-shell=view-row] [aria-current=page]")).toHaveText("Limits");
  await expect(page.locator("[data-shell=save-footer]")).toHaveCount(0);
  await expectAccessible(page);
  const perDay = page.getByRole("group", { name: "Bookings", exact: true }).getByLabel("Per day");
  await perDay.fill("1");
  await expectSaved(page);
  await page.reload();
  await waitForHydration(page);
  await expect(perDay).toHaveValue("1");
  await expectDay(guest, url, tuesday, "closed");
  await expectDay(guest, url, wednesday, "open");

  // Text that is no number: refused at the field, not taken for an empty one, and the saved limit still holds.
  await perDay.press("ControlOrMeta+a");
  await perDay.pressSequentially("5-");
  await expect(perDay).toHaveValue("5-");
  await expect(page.locator("[id='bookingLimits.day-error']")).toHaveText("Enter a whole number from 1 to 10000, or leave it empty.");
  await page.reload();
  await waitForHydration(page);
  await expect(perDay).toHaveValue("1");

  // More than the most: the error at the field, what was typed stays, and the saved limit still holds.
  await perDay.fill("10001");
  await expect(page.getByText("Enter a whole number from 1 to 10000, or leave it empty.")).toBeVisible();
  await expect(perDay).toHaveValue("10001");
  await expect(perDay).toHaveAttribute("aria-invalid", "true");
  await expectDay(guest, url, tuesday, "closed");

  await perDay.fill("");
  await expectSaved(page);
  await page.reload();
  await expect(perDay).toHaveValue("");
  await expectDay(guest, url, tuesday, "open");
  await guest.context().close();
});
