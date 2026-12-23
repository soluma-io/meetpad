import { expect, type Page, test } from "./fixtures";
import { createEventType, createTeamAsAdmin, guardBrowserErrors, pickOption, sectionAdd, signUpAs, waitForHydration } from "./helpers";
import { de, makeGerman } from "./i18n";

/**
 * Leaving a page with unsaved changes asks first (components/shell/leave-guard.tsx), the same way for
 * a link (the sidebar, a tab, Cancel), the command menu and the browser's Back: Stay keeps the page,
 * its address and what was typed; Leave goes. Nothing asks when nothing changed, after a save, or
 * for a move that keeps the changes (the editor's sections, a sheet on the same page).
 */

guardBrowserErrors();
test.describe.configure({ timeout: 180_000 });

const guard = (page: Page, title = "Leave without saving?") => page.getByRole("alertdialog", { name: title });
const sidebar = (page: Page) => page.locator("[data-shell=panel]:visible");
const footer = (page: Page) => page.locator("[data-shell=save-footer]");
const commandMenu = (page: Page) => page.getByRole("dialog", { name: "Go to or do" });

/** Stay: the dialog closes on "Stay", which has the focus, and the page is as it was. */
async function stay(page: Page, url: RegExp, field: ReturnType<Page["getByLabel"]>, value: string) {
  await expect(guard(page)).toBeVisible();
  await expect(guard(page).getByRole("button", { name: "Stay" })).toBeFocused();
  await guard(page).getByRole("button", { name: "Stay" }).click();
  await expect(guard(page)).toHaveCount(0);
  await expect(page).toHaveURL(url);
  await expect(field).toHaveValue(value);
}

async function leave(page: Page, url: RegExp) {
  await guard(page).getByRole("button", { name: "Leave without saving" }).click();
  await expect(page).toHaveURL(url);
  await expect(guard(page)).toHaveCount(0);
}

/** Goes through the command menu (Ctrl K): types, then Enter on the one row found. */
async function command(page: Page, query: string, row: string) {
  await page.keyboard.press("Control+k");
  await expect(commandMenu(page).getByRole("combobox")).toBeFocused();
  await page.keyboard.type(query);
  await expect(commandMenu(page).getByRole("option")).toHaveText([row]);
  await page.keyboard.press("Enter");
  await expect(commandMenu(page)).toHaveCount(0);
}

test("the event type editor asks before a link, the command menu or Back drops what is typed, never between its sections", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpAs(page, "user", "Lea Leave", "guardet");
  await createEventType(page, "Guarded call");
  await page.getByRole("link", { name: "Guarded call", exact: true }).click();
  await expect(page).toHaveURL(/\/event-types\/[^/]+\/basics$/);
  const base = new URL(page.url()).pathname.replace(/\/basics$/, "");
  const basics = new RegExp(`${base}/basics$`);
  await waitForHydration(page);
  const title = page.getByLabel("Title");
  const nav = sidebar(page).locator("[data-nav=editor]");
  const backToList = sidebar(page).locator("[data-shell=back-to-app]");

  // (d) Nothing changed: the way back to the list does not ask.
  await backToList.click();
  await expect(page).toHaveURL(/\/event-types$/);
  await page.goBack();
  await expect(page).toHaveURL(basics);
  await expect(guard(page)).toHaveCount(0);
  await waitForHydration(page);

  // (e) Moving between sections keeps what is typed and never asks, by link or by Back.
  await title.fill("Guarded call, longer");
  await nav.getByRole("link", { name: "Limits & buffers" }).click();
  await expect(page).toHaveURL(new RegExp(`${base}/limits$`));
  await expect(guard(page)).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(basics);
  await expect(guard(page)).toHaveCount(0);
  await expect(title).toHaveValue("Guarded call, longer");

  // (a) A sidebar link off the editor asks: Stay keeps the page and the edit, Leave goes.
  await backToList.click();
  await stay(page, basics, title, "Guarded call, longer");
  await backToList.click();
  await leave(page, /\/event-types$/);
  await expect(page.getByRole("link", { name: "Guarded call", exact: true })).toBeVisible();

  // (c) Back from the editor opened from the list: Stay keeps the page, its address and the edit, and
  // a second Back asks again; Leave goes back to the list.
  await page.getByRole("link", { name: "Guarded call", exact: true }).click();
  await expect(page).toHaveURL(basics);
  await waitForHydration(page);
  await expect(title).toHaveValue("Guarded call");
  await title.fill("Guarded call, again");
  await page.goBack();
  await stay(page, basics, title, "Guarded call, again");
  await page.goBack();
  await expect(guard(page)).toBeVisible();
  await leave(page, /\/event-types$/);
  await expect(page.getByRole("link", { name: "Guarded call", exact: true })).toBeVisible();

  // (b) The command menu asks the same way.
  await page.getByRole("link", { name: "Guarded call", exact: true }).click();
  await expect(page).toHaveURL(basics);
  await waitForHydration(page);
  await title.fill("Guarded call, by key");
  await command(page, "bookings", "Bookings");
  await stay(page, basics, title, "Guarded call, by key");
  await command(page, "bookings", "Bookings");
  await leave(page, /\/bookings/);

  // (f) Cancel is a way off the page too; (d) after Save nothing asks.
  await page.goto(`${base}/basics`);
  await waitForHydration(page);
  await title.fill("Guarded call, saved");
  await footer(page).getByRole("link", { name: "Cancel" }).click();
  await stay(page, basics, title, "Guarded call, saved");
  // So is the ⋮ menu's Duplicate, which goes to the list once the copy is made.
  await page.locator("[data-shell=top-bar]").getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  await stay(page, basics, title, "Guarded call, saved");
  await footer(page).getByRole("button", { name: /^Save/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Event type saved." })).toBeVisible();
  await footer(page).getByRole("link", { name: "Cancel" }).click();
  await expect(page).toHaveURL(/\/event-types$/);
  await expect(guard(page)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Guarded call, saved", exact: true })).toBeVisible();
});

test("Stay after Back or Forward undoes just that step: the way forward stays, no entry is doubled, the next step asks again", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpAs(page, "user", "Hal History", "guardhist");
  await createEventType(page, "History call");
  // [the list, the editor, Bookings], all in the app.
  await page.getByRole("link", { name: "History call", exact: true }).click();
  await expect(page).toHaveURL(/\/event-types\/[^/]+\/basics$/);
  const basics = new RegExp(`${new URL(page.url()).pathname}$`);
  await waitForHydration(page);
  await command(page, "bookings", "Bookings");
  await expect(page).toHaveURL(/\/bookings/);
  const entries = await page.evaluate(() => window.history.length);
  await page.goBack();
  await expect(page).toHaveURL(basics);
  await expect(guard(page)).toHaveCount(0);
  await waitForHydration(page);
  const title = page.getByLabel("Title");
  await title.fill("History call, typed");

  // Back, then Stay: the editor is back, and so is the way forward to Bookings.
  await page.goBack();
  await stay(page, basics, title, "History call, typed");
  // Forward, then Stay: back on the editor, with no second entry for it.
  await page.goForward();
  await stay(page, basics, title, "History call, typed");
  expect(await page.evaluate(() => window.history.length)).toBe(entries);
  // A second Back still asks; Leave lands on the list, the entry before the editor.
  await page.goBack();
  await stay(page, basics, title, "History call, typed");
  await page.goBack();
  await expect(guard(page)).toBeVisible();
  await leave(page, /\/event-types$/);
  // The history ahead is whole: the editor, then Bookings.
  await page.goForward();
  await expect(page).toHaveURL(basics);
  await expect(guard(page)).toHaveCount(0);
  await page.goForward();
  await expect(page).toHaveURL(/\/bookings/);
});

test("a new webhook asks once something is typed: a Settings link, the command menu, Back and Cancel; not after Save", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpAs(page, "admin", "Walt Leave", "guardwh");
  const newHook = /\/settings\/integrations\/webhooks\/new$/;
  await page.goto("/settings/integrations?tab=webhooks");
  await sectionAdd(page, "Webhooks", "Create webhook").click();
  await expect(page).toHaveURL(newHook);
  await waitForHydration(page);
  const url = page.getByLabel("Endpoint URL");

  // (d) A new webhook with nothing typed yet is left without a question.
  await sidebar(page).getByRole("link", { name: "Profile", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(guard(page)).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(newHook);
  await waitForHydration(page);

  // (a) A link in the Settings nav.
  await url.fill("https://1.1.1.1/hooks/guard");
  await sidebar(page).getByRole("link", { name: "Profile", exact: true }).click();
  await stay(page, newHook, url, "https://1.1.1.1/hooks/guard");
  // (b) The command menu.
  await command(page, "prefer", "Settings: Preferences");
  await stay(page, newHook, url, "https://1.1.1.1/hooks/guard");
  // (f) Cancel.
  await footer(page).getByRole("link", { name: "Cancel" }).click();
  await stay(page, newHook, url, "https://1.1.1.1/hooks/guard");
  // (c) Back, twice.
  await page.goBack();
  await stay(page, newHook, url, "https://1.1.1.1/hooks/guard");
  await page.goBack();
  await expect(guard(page)).toBeVisible();
  await leave(page, /\/settings\/integrations\?tab=webhooks$/);

  // (d) Saved: Done, the webhook's own page, and a saved change leave without a question.
  await sectionAdd(page, "Webhooks", "Create webhook").click();
  await expect(page).toHaveURL(newHook);
  await waitForHydration(page);
  await url.fill("https://1.1.1.1/hooks/guard");
  await pickOption(page, page.getByLabel("Covers"), "Every booking on this server");
  await footer(page).getByRole("button", { name: /^Save/ }).click();
  await expect(page.getByLabel("Signing secret")).toHaveValue(/^whsec_/, { timeout: 15_000 });
  await footer(page).getByRole("link", { name: "Done" }).click();
  await expect(page).toHaveURL(/\/settings\/integrations\/webhooks\/(?!new$)[\w-]+$/);
  await expect(guard(page)).toHaveCount(0);
  await waitForHydration(page);
  // The server writes the address its own way (no :443, a trailing slash): saved is still saved.
  await url.fill("https://1.1.1.1:443");
  await footer(page).getByRole("button", { name: /^Save/ }).click();
  await expect(page.locator("main").getByRole("status").filter({ hasText: /^Saved\.$/ })).toBeVisible();
  await expect(footer(page).getByRole("button", { name: /^Save/ })).toBeDisabled();
  await sidebar(page).getByRole("link", { name: "Profile", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(guard(page)).toHaveCount(0);
});

test("a team's Settings tab asks before another tab, a link, the command menu or Back drops a change; a sheet on the tab does not", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpAs(page, "admin", "Tia Leave", "guardteam");
  const team = `Guard ${Date.now().toString(36)}`;
  const teamId = await createTeamAsAdmin(page, team);
  const settings = new RegExp(`/teams/${teamId}\\?tab=settings$`);
  const tabs = page.getByRole("navigation", { name: team });
  const name = page.getByLabel("Team name");

  // (d) Nothing changed: another tab opens at once.
  await tabs.getByRole("link", { name: /^Settings/ }).click();
  await expect(page).toHaveURL(settings);
  await waitForHydration(page);
  await tabs.getByRole("link", { name: /^Members/ }).click();
  await expect(page).toHaveURL(/\?tab=members$/);
  await expect(guard(page)).toHaveCount(0);
  await tabs.getByRole("link", { name: /^Settings/ }).click();
  await expect(page).toHaveURL(settings);
  await waitForHydration(page);

  // (a) Another tab of the team is another page; Stay keeps the change.
  await name.fill(`${team} renamed`);
  await tabs.getByRole("link", { name: /^Members/ }).click();
  await stay(page, settings, name, `${team} renamed`);
  // An anchor on the tab is the same page.
  await page.evaluate(() => {
    const a = document.createElement("a");
    a.href = "#member-attributes";
    a.textContent = "to the attributes";
    document.querySelector("main")!.prepend(a);
  });
  await page.getByRole("link", { name: "to the attributes" }).click();
  await expect(page).toHaveURL(/\?tab=settings#member-attributes$/);
  await expect(guard(page)).toHaveCount(0);
  await expect(name).toHaveValue(`${team} renamed`);
  // So is a sheet opened over it, and its close.
  const sheet = page.locator("[data-shell=sheet]");
  await sectionAdd(page, "Member attributes", "Attribute").click();
  await expect(sheet).toBeVisible();
  await expect(guard(page)).toHaveCount(0);
  await sheet.getByRole("link", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(guard(page)).toHaveCount(0);
  await expect(page).toHaveURL(settings);
  await expect(name).toHaveValue(`${team} renamed`);
  // (b) The command menu.
  await command(page, "bookings", "Bookings");
  await stay(page, settings, name, `${team} renamed`);
  // (a) A sidebar link: Leave goes.
  await sidebar(page).getByRole("link", { name: "Bookings", exact: true }).click();
  await expect(guard(page)).toBeVisible();
  await leave(page, /\/bookings/);

  // (c) Back from the tab to the team's first tab.
  await page.goto(`/teams/${teamId}`);
  await tabs.getByRole("link", { name: /^Settings/ }).click();
  await expect(page).toHaveURL(settings);
  await waitForHydration(page);
  await name.fill(`${team} again`);
  await page.goBack();
  await stay(page, settings, name, `${team} again`);
  await page.goBack();
  await expect(guard(page)).toBeVisible();
  await leave(page, new RegExp(`/teams/${teamId}$`));

  // (f) Cancel asks while there is a change; (d) after Save it goes at once.
  await tabs.getByRole("link", { name: /^Settings/ }).click();
  await expect(page).toHaveURL(settings);
  await waitForHydration(page);
  await expect(name).toHaveValue(team);
  await name.fill(`${team} saved`);
  await footer(page).getByRole("link", { name: "Cancel" }).click();
  await stay(page, settings, name, `${team} saved`);
  await footer(page).getByRole("button", { name: /^Save/ }).click();
  await expect(footer(page).getByRole("status")).toHaveText("Saved.");
  await footer(page).getByRole("link", { name: "Cancel" }).click();
  await expect(page).toHaveURL(/\/teams$/);
  await expect(guard(page)).toHaveCount(0);
});

test("a routing form keeps what is typed between Questions and Rules, asks before its other tabs, and not after Save", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpAs(page, "user", "Rita Route", "guardrf");
  await page.goto("/routing-forms/new");
  await waitForHydration(page);
  const name = page.getByLabel("Name", { exact: true });
  await name.fill("Guarded form");
  await pickOption(page, page.locator("#newFieldType"), "Text");
  await page.getByRole("button", { name: "Add question" }).click();
  await page.locator("#f-label-0").fill("Topic");
  await page.locator("#f-key-0").fill("topic");
  await pickOption(page, page.locator("#fallback-kind"), "A custom message");
  await page.locator("#fallback-message").fill("Thanks.");
  // A new form is one page: the sidebar asks.
  await sidebar(page).getByRole("link", { name: "Bookings", exact: true }).click();
  await stay(page, /\/routing-forms\/new$/, name, "Guarded form");
  // Saving it opens the form: nothing asks on the way.
  await footer(page).getByRole("button", { name: /^Save/ }).click();
  await expect(page).toHaveURL(/\/routing-forms\/(?!new$)[^/]+$/);
  await expect(guard(page)).toHaveCount(0);
  const form = new URL(page.url()).pathname;
  const questions = new RegExp(`${form}$`);
  await page.goto(form);
  await waitForHydration(page);
  const tabs = page.locator("[data-shell=view-row]");

  // Questions and Rules are one form: what is typed stays, nothing asks.
  await name.fill("Guarded form, renamed");
  await tabs.getByRole("link", { name: /^Rules/ }).click();
  await expect(page).toHaveURL(new RegExp(`${form}\\?tab=rules$`));
  await expect(guard(page)).toHaveCount(0);
  await tabs.getByRole("link", { name: /^Questions/ }).click();
  await expect(page).toHaveURL(questions);
  await expect(guard(page)).toHaveCount(0);
  await expect(name).toHaveValue("Guarded form, renamed");
  // Responses is another page.
  await tabs.getByRole("link", { name: /^Responses/ }).click();
  await stay(page, questions, name, "Guarded form, renamed");
  // After Save it goes at once.
  await footer(page).getByRole("button", { name: /^Save/ }).click();
  await expect(page.locator("main").getByText("Saved.", { exact: true })).toBeVisible();
  await tabs.getByRole("link", { name: /^Responses/ }).click();
  await expect(page).toHaveURL(new RegExp(`${form}\\?tab=responses$`));
  await expect(guard(page)).toHaveCount(0);
});

test("a new routing form left as it opened goes without asking", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpAs(page, "user", "Owen Opened", "guardopened");
  await page.goto("/routing-forms/new");
  await waitForHydration(page);
  await sidebar(page).getByRole("link", { name: "Bookings", exact: true }).click();
  await expect(page).toHaveURL(/\/bookings/);
  await expect(guard(page)).toHaveCount(0);
});

test("the question is asked in German for a German admin", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const email = await signUpAs(page, "admin", "Greta Gehen", "guardde");
  await makeGerman(email);
  await page.goto("/settings/integrations/webhooks/new");
  await waitForHydration(page);
  const url = page.locator("#webhook-url");
  await url.fill("https://1.1.1.1/hooks/de");
  await footer(page).getByRole("link", { name: de("integrations", "webhook.cancel") }).click();
  const dialog = guard(page, de("ui", "leaveGuard.title"));
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(de("ui", "leaveGuard.body"))).toBeVisible();
  await expect(dialog.getByRole("button", { name: de("ui", "leaveGuard.stay") })).toBeFocused();
  await dialog.getByRole("button", { name: de("ui", "leaveGuard.stay") }).click();
  await expect(url).toHaveValue("https://1.1.1.1/hooks/de");
  await footer(page).getByRole("link", { name: de("integrations", "webhook.cancel") }).click();
  await dialog.getByRole("button", { name: de("ui", "leaveGuard.leave") }).click();
  await expect(page).toHaveURL(/\/settings\/integrations$/);
});
