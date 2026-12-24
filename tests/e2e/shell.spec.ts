import { expect, type Page, test } from "./fixtures";
import { addMemberAsAdmin, createTeamAsAdmin, expectAccessible, expectSaved, signUpAs, signUpVerified, waitForHydration } from "./helpers";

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
  await expect(panel.locator("[data-shell=nav] [data-shell=nav-item]")).toHaveText(["Home", "Bookings", "Event types", "Routing forms", "Availability"]);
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

/** The command menu: the dialog, its search and the names of its rows. */
const commandMenu = (page: Page) => page.getByRole("dialog", { name: "Go to or do" });
const commandRows = (page: Page) => commandMenu(page).getByRole("option").allTextContents();

test("the command menu: from a field with the key, filters, goes on Enter, and Esc puts the cursor back", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpAs(page, "user", "Cora Command", "shellc");
  await page.goto("/settings");
  await waitForHydration(page);
  const name = page.getByLabel("Name", { exact: true });
  await name.focus();
  await page.keyboard.press("Control+k");
  await expect(commandMenu(page).getByRole("combobox")).toBeFocused();
  const rows = await commandRows(page);
  expect(rows).toEqual([
    "Home", "Bookings", "Event types", "Routing forms", "Availability", "Schedules", "Calendars", "Time off", "Limits", "Troubleshooter",
    "New booking", "New event type", "New schedule", "New routing form", "Connect a calendar",
    "Settings: Profile", "Settings: Preferences", "Settings: Security", "Settings: Integrations", "Help",
  ]);
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(commandMenu(page)).toBeHidden();
  await expect(name).toBeFocused();
  // The same key closes it too.
  await page.keyboard.press("Control+k");
  await expect(commandMenu(page)).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(commandMenu(page)).toBeHidden();
  // Never over another open dialog.
  await page.getByRole("button", { name: "Delete account" }).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(commandMenu(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);

  // The button in the Settings nav opens it; typing finds, Enter goes.
  await page.locator("[data-shell=command-button]:visible").click();
  await page.keyboard.type("users");
  await expect(commandMenu(page).getByText("Nothing found.")).toBeVisible();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("prefer");
  await expect(commandMenu(page).getByRole("option")).toHaveText(["Settings: Preferences"]);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/settings\/preferences$/);
  await expect(commandMenu(page)).toHaveCount(0);

  // Dark: the menu keeps its contrast.
  await page.getByRole("radio", { name: "Dark", exact: true }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expectSaved(page);
  await page.goto("/home");
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.locator("[data-shell=command-button]:visible").click();
  await expect(commandMenu(page)).toBeVisible();
  await expectAccessible(page);
});

test("the command menu over a side panel: Esc closes only the menu", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpVerified(page, "Sid Panel", "shells");
  await page.goto("/availability?sheet=new");
  await waitForHydration(page);
  const field = page.locator("[data-shell=sheet] input:visible").first();
  await field.focus();
  await page.keyboard.press("Control+k");
  await expect(commandMenu(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(commandMenu(page)).toBeHidden();
  await expect(page.locator("[data-shell=sheet]")).toBeVisible();
  await expect(field).toBeFocused();
});

test("the command menu lists an admin's sections and teams, and a manager's own teams only", async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpAs(page, "admin", "Ada Command", "shella");
  const stamp = Date.now().toString(36);
  const [run, other] = [`Run ${stamp}`, `Other ${stamp}`];
  const teamId = await createTeamAsAdmin(page, run);
  await createTeamAsAdmin(page, other);
  await page.goto("/home");
  await page.locator("[data-shell=command-button]:visible").click();
  const rows = await commandRows(page);
  for (const row of ["Teams", "Invite someone", "New team", "Settings: Users", "Settings: Audit log", run, other]) expect(rows).toContain(row);

  const managerPage = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const email = await signUpAs(managerPage, "user", "Max Manager", "shellg");
  await addMemberAsAdmin(page, teamId, email, { manager: true });
  await managerPage.goto("/home");
  await managerPage.locator("[data-shell=command-button]:visible").click();
  const theirs = await commandRows(managerPage);
  for (const row of ["Teams", run]) expect(theirs).toContain(row);
  for (const row of [other, "New team", "Invite someone", "Settings: Users"]) expect(theirs).not.toContain(row);
  await commandMenu(managerPage).getByRole("option", { name: run }).click();
  await expect(managerPage).toHaveURL(new RegExp(`/teams/${teamId}$`));
  await managerPage.context().close();
});

test("the command menu on a phone: from the drawer, which closes; the width of the screen, 44 px rows", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signUpVerified(page, "Pru Phone", "shellq");
  const drawer = page.getByRole("dialog", { name: "Menu" });
  await page.getByRole("button", { name: "Open menu" }).click();
  await drawer.getByRole("button", { name: "Go to…" }).click();
  await expect(drawer).toBeHidden();
  await expect(commandMenu(page).getByRole("combobox")).toBeFocused();
  // The dialog grows in; measure it at rest.
  await expect.poll(async () => (await commandMenu(page).boundingBox())!.width).toBe(390 - 16);
  expect((await commandMenu(page).getByRole("option").first().boundingBox())!.height).toBe(44);
  const list = commandMenu(page).getByRole("listbox");
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Open menu" })).toBeFocused();

  await page.getByRole("button", { name: "Open menu" }).click();
  await drawer.getByRole("button", { name: "Go to…" }).click();
  await commandMenu(page).getByRole("option", { name: "Settings: Preferences" }).click();
  await expect(page).toHaveURL(/\/settings\/preferences$/);
  await expect(drawer).toHaveCount(0);
});

test("the Settings nav with every section keeps Help in view, in the rail and the drawer at 800 px", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await signUpAs(page, "admin", "Hugo Height", "shellh");
  await page.goto("/settings/help");
  const under = async (panel: ReturnType<Page["locator"]>) => {
    const nav = (await panel.locator("[data-shell=nav]").boundingBox())!;
    const foot = (await panel.locator("[data-shell=panel-foot]").boundingBox())!;
    expect(nav.y + nav.height).toBeLessThanOrEqual(foot.y);
    expect(foot.y + foot.height).toBeLessThanOrEqual(800);
    await expect(panel.locator("[data-shell=panel-foot]").getByRole("link", { name: "Help" })).toHaveAttribute("aria-current", "page");
  };
  const rail = page.locator("[data-shell=panel]").first();
  await under(rail);
  // In the rail the button is its glyph, still named.
  await expect(rail.getByRole("button", { name: "Go to…" })).toBeVisible();
  await page.setViewportSize({ width: 768, height: 800 });
  await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByRole("dialog", { name: "Menu" })).toBeVisible();
  await under(page.getByRole("dialog", { name: "Menu" }).locator("[data-shell=panel]"));
});
