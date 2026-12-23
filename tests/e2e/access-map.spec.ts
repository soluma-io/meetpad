import { buildNav } from "../../features/dashboard/nav";
import { AVAILABILITY_VIEWS } from "../../features/schedules/views";
import { SETTINGS_FOOT, settingsGroups } from "../../features/settings/sections";
import { expect, type Page, test } from "./fixtures";
import { execSql, queryValue, signUpAs, waitForHydration } from "./helpers";

/**
 * The app's map, walked as each role: every place and Settings section a person has opens and has its
 * row, and every one they do not have has no row, no entry in the command menu, and an address that
 * ends somewhere else. What each role has comes from the lists the sidebar itself is built from, so a
 * row added there for a role the page refuses fails here.
 */
test.describe.configure({ timeout: 180_000 });

const places = (role: { isAdmin: boolean; managesTeam: boolean }) =>
  buildNav({ needs: { toConfirm: 0, calendarsToReconnect: 0 }, ...role }, (key) => key).map((node) => node.href);
const sections = (isAdmin: boolean, billing = false) => settingsGroups(isAdmin, { billing }).flatMap((group) => group.sections.map((s) => s.href));

const ALL_PLACES = places({ isAdmin: true, managesTeam: true });
const ALL_SECTIONS = [...sections(true, true), SETTINGS_FOOT.href];
const EVERYWHERE = [...ALL_PLACES, ...ALL_SECTIONS];
const SETTINGS_BILLING = "/settings/billing";
/** Availability's views: everyone's own, with no row of their own. */
const VIEWS = AVAILABILITY_VIEWS.map((v) => v.href);

const pathOf = (page: Page) => new URL(page.url()).pathname;
const rows = (page: Page, part: "nav" | "panel-foot") =>
  page.locator(`[data-shell=panel]:visible [data-shell=${part}] [data-shell=nav-item]`).evaluateAll((els) => els.map((el) => el.getAttribute("href")));

async function walk(page: Page, role: { isAdmin: boolean; managesTeam: boolean }) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const mine = { places: places(role), sections: sections(role.isAdmin) };
  const theirs = new Set([...mine.places, ...mine.sections, SETTINGS_FOOT.href]);

  // The rows: exactly the person's own, in the map's order.
  await page.goto("/home");
  expect(await rows(page, "nav")).toEqual(mine.places);
  expect(await rows(page, "panel-foot")).toEqual(["/settings"]);
  await page.goto("/settings");
  expect(await rows(page, "nav")).toEqual(mine.sections);
  expect(await rows(page, "panel-foot")).toEqual([SETTINGS_FOOT.href]);

  // The command menu: an entry for each of them and for no other (a row's value ends with its address).
  await page.locator("[data-shell=command-button]:visible").click();
  await expect(page.getByRole("option").first()).toBeVisible();
  const entries = await page.getByRole("option").evaluateAll((els) => els.map((el) => el.getAttribute("data-value") ?? ""));
  for (const href of EVERYWHERE.filter((h) => h !== SETTINGS_FOOT.href)) {
    expect.soft(entries.some((entry) => entry.endsWith(`:${href}`)), `${href} in the command menu`).toBe(theirs.has(href));
  }
  for (const href of VIEWS) expect.soft(entries, `${href} in the command menu`).toContain(`view:${href}`);

  // The addresses.
  for (const href of EVERYWHERE) {
    const answer = await page.goto(href);
    if (theirs.has(href)) {
      expect.soft(pathOf(page), `${href} opens`).toBe(href);
      expect.soft(answer?.status(), `${href} answers`).toBe(200);
      await expect.soft(page.locator("[data-shell=panel]:visible [aria-current=page]"), `${href} lights its row`).toHaveAttribute("href", href);
    } else {
      // A place or a section the person's role does not give them leads Home, Teams as much as Settings'
      // organization sections. Billing alone is a section the organization lacks (it did not sign itself up),
      // not one the role lacks: an administrator gets the 404 page there.
      const lacking = href === SETTINGS_BILLING && role.isAdmin;
      const away = lacking ? answer?.status() === 404 : pathOf(page) === "/home";
      expect.soft(away, `${href} is closed (ended on ${pathOf(page)}, ${answer?.status()})`).toBe(true);
    }
  }
  for (const href of VIEWS) {
    const answer = await page.goto(href);
    expect.soft(pathOf(page), `${href} opens`).toBe(href);
    expect.soft(answer?.status(), `${href} answers`).toBe(200);
    await expect.soft(page.locator("[data-shell=panel]:visible [aria-current=page]"), `${href} lights Availability`).toHaveAttribute("href", "/availability");
    await expect.soft(page.locator("[data-shell=view-row] [aria-current=page]"), `${href} lights its tab`).toHaveAttribute("href", href);
  }
}

test("a member has their own places and settings, and nothing else opens", async ({ page }) => {
  await signUpAs(page, "user", "Mel Member", "mapm");
  await walk(page, { isAdmin: false, managesTeam: false });
});

test("a team manager has Teams too, and nothing of the organization's", async ({ page }) => {
  const email = await signUpAs(page, "user", "Mara Manager", "mapg");
  const id = await queryValue<string>(`SELECT id FROM "user" WHERE email = $1`, [email]);
  const team = `map-${Date.now().toString(36)}`;
  await execSql(`INSERT INTO team (id, name, slug) VALUES ($1, 'Map team', $1)`, [team]);
  await execSql(`INSERT INTO membership (team_id, user_id, is_manager) VALUES ($1, $2, true)`, [team, id]);
  await walk(page, { isAdmin: false, managesTeam: true });
});

test("a team's page someone may not open answers as one that does not exist", async ({ page }) => {
  await signUpAs(page, "user", "Nell Nonmanager", "mapn");
  const team = `map-${Date.now().toString(36)}`;
  await execSql(`INSERT INTO team (id, name, slug) VALUES ($1, 'Closed team', $1)`, [team]);
  for (const href of [`/teams/${team}`, `/teams/${team}-missing`]) {
    const answer = await page.goto(href);
    expect.soft(answer?.status(), `${href} answers 404`).toBe(404);
    expect.soft(pathOf(page), `${href} stays put`).toBe(href);
  }
});

test("an administrator has every place and section", async ({ page }) => {
  await signUpAs(page, "admin", "Ada Admin", "mapa");
  await walk(page, { isAdmin: true, managesTeam: false });
});

test("an administrator signed in as a member has that member's places, and nothing of the organization's", async ({ page, browser }) => {
  const name = `Mo Mapped ${Date.now() % 100000}`;
  const member = await (await browser.newContext()).newPage();
  const email = await signUpAs(member, "user", name, "mapi");
  await member.context().close();
  const id = await queryValue<string>(`SELECT id FROM "user" WHERE email = $1`, [email]);
  await execSql(`UPDATE "user" SET impersonation_consent = 'read' WHERE id = $1`, [id]);
  await signUpAs(page, "admin", "Ida Admin", "mapj");
  await page.goto(`/settings/users/${id}`);
  await waitForHydration(page);
  await page.locator("[data-shell=top-bar]").getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: `Sign in as ${name}` }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Reason").fill("Walking the map");
  await dialog.getByRole("button", { name: `Sign in as ${name}` }).click();
  await expect(page.getByText(new RegExp(`You’re signed in as ${name}`))).toBeVisible();
  await walk(page, { isAdmin: false, managesTeam: false });
});

test("signed out, every address asks to sign in", async ({ page }) => {
  for (const href of [...EVERYWHERE, ...VIEWS, "/availability/troubleshoot", "/calendars"]) {
    await page.goto(href);
    expect.soft(pathOf(page), `${href} signed out`).toBe("/login");
  }
});
