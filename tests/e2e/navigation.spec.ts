import { expect, test } from "./fixtures";
import { addMemberAsAdmin, createEventType, createTeamAsAdmin, guardBrowserErrors, signUpAs, signUpVerified } from "./helpers";

/**
 * The app's map (0.14.0): each address says where you are, the old addresses still land on the
 * pages they moved to, and every role finds its way in and back out. Admin, manager, member and a
 * signed-out visitor each take their own path.
 */

guardBrowserErrors();
test.describe.configure({ timeout: 120_000 });

test("signed out: an old address still asks to sign in", async ({ page }) => {
  for (const from of ["/dashboard", "/settings/calendars", "/calendars", "/admin/users", "/settings?tab=region"]) {
    await page.goto(from);
    await expect(page).toHaveURL(/\/login/);
  }
});

test("Calendars' old addresses take one step, query kept; signed out they come back to the new address", async ({ page, request }) => {
  for (const from of ["/calendars", "/settings/calendars"]) {
    const answer = await request.get(`${from}?connected=google`, { maxRedirects: 0 });
    expect(answer.status(), from).toBe(307);
    const to = new URL(answer.headers().location, "http://x");
    expect(to.pathname + to.search, from).toBe("/availability/calendars?connected=google");
    await page.goto(`${from}?connected=google`);
    expect(new URL(page.url()).pathname, from).toBe("/login");
    expect(new URL(page.url()).searchParams.get("next"), from).toBe("/availability/calendars?connected=google");
  }
});

test("member: old addresses land on the new ones; Organization, Teams and admin pages are not theirs", async ({ page }) => {
  await signUpAs(page, "user", "Mona Map", "navm");
  const moves: [string, RegExp][] = [
    ["/dashboard", /\/home$/],
    ["/settings/profile", /\/settings$/],
    ["/settings/calendars", /\/availability\/calendars$/],
    ["/calendars?sheet=connect", /\/availability\/calendars\?sheet=connect$/],
    ["/settings/apps", /\/settings\/integrations$/],
    ["/settings?tab=apps", /\/settings\/integrations/],
    ["/settings?tab=integrations", /\/settings\/integrations/],
    ["/settings?tab=region", /\/settings\/preferences/],
    ["/settings?tab=appearance", /\/settings\/preferences/],
    ["/settings?tab=security", /\/settings\/security/],
    ["/settings?tab=booking", /\/settings\?tab=booking$/],
  ];
  for (const [from, to] of moves) {
    await page.goto(from);
    await expect(page).toHaveURL(to);
  }
  await page.goto("/settings/integrations");
  await expect(page.locator("[data-shell=top-bar] h1")).toHaveText("Integrations");
  const sections = page.getByRole("navigation", { name: "Settings" });
  await expect(sections.getByRole("link", { name: "Integrations" })).toHaveAttribute("aria-current", "page");
  await expect(sections.getByRole("link")).toHaveText(["Profile", "Preferences", "Security", "Integrations"]);
  // Help is pinned at the foot of the Settings nav, under its groups.
  await expect(page.locator("[data-shell=panel-foot]").getByRole("link")).toHaveText(["Help"]);
  await expect(page.locator("[data-settings-nav]").getByText("Organization")).toHaveCount(0);

  // The editor's path leads back to the list it came from.
  await createEventType(page, "Map call");
  await page.getByRole("link", { name: "Map call", exact: true }).click();
  await expect(page).toHaveURL(/\/event-types\/[^/?]+/);
  await page.locator("[data-shell=top-bar]").getByRole("link", { name: "Event types" }).first().click();
  await expect(page).toHaveURL(/\/event-types$/);

  expect((await page.goto("/teams"))?.status()).toBe(404);
  for (const path of ["/admin", "/admin/users", "/admin/settings"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/home$/);
  }
  for (const path of ["/settings/users", "/settings/access", "/settings/general", "/settings/branding", "/settings/integrations/webhooks/new"]) {
    await page.goto(path);
    await expect(page).not.toHaveURL(new RegExp(`${path}$`));
  }
});

test("admin: Administration's old addresses open Settings > Organization and Teams", async ({ page }) => {
  await signUpAs(page, "admin", "Ada Atlas", "nava");
  const moves: [string, RegExp][] = [
    ["/admin", /\/settings\/users$/],
    ["/admin/users", /\/settings\/users$/],
    ["/admin/users?tab=signups", /\/settings\/access/],
    ["/admin/users?tab=security", /\/settings\/access/],
    ["/admin/platform", /\/settings\/access$/],
    ["/admin/teams", /\/teams$/],
    ["/admin/branding", /\/settings\/branding$/],
    ["/admin/theme", /\/settings\/branding\?tab=theme$/],
    ["/admin/emails", /\/settings\/branding\?tab=emails$/],
    ["/admin/integrations", /\/settings\/integrations$/],
    ["/admin/integrations/webhooks/new", /\/settings\/integrations\/webhooks\/new$/],
    ["/admin/integrations/apps/new", /\/settings\/integrations\/apps\/new$/],
    ["/admin/integrations?tab=calendars", /\/settings\/integrations\?tab=calendars$/],
    ["/admin/security", /\/settings\/audit-log$/],
    ["/admin/security?tab=sso", /\/settings\/access/],
    ["/admin/security?tab=blocklist", /\/settings\/access/],
    ["/admin/settings", /\/settings\/general$/],
    ["/admin/payments", /\/settings\/payments$/],
    ["/admin/audit-log", /\/settings\/audit-log$/],
    ["/admin/no-such-page", /\/settings$/],
  ];
  for (const [from, to] of moves) {
    await page.goto(from);
    await expect(page).toHaveURL(to);
  }
  await page.goto("/settings");
  const sections = page.getByRole("navigation", { name: "Settings" });
  await expect(sections.getByRole("link")).toHaveText(["Profile", "Preferences", "Security", "General", "Users", "Access", "Branding", "Payments", "Integrations", "Audit log"]);
  // Help is pinned at the foot of the Settings nav, under its groups.
  await expect(page.locator("[data-shell=panel-foot]").getByRole("link")).toHaveText(["Help"]);
  await sections.getByRole("link", { name: "Users" }).click();
  await expect(page).toHaveURL(/\/settings\/users$/);
  await expect(page.locator("[data-shell=top-bar] h1")).toHaveText("Users");
});

test("manager: Teams lists the teams they run; a team's ⋮ opens its bookings", async ({ page, browser }) => {
  await signUpAs(page, "admin", "Ada Atlas", "navb");
  const teamName = `Atlas Desk ${Date.now().toString(36)}`;
  const teamId = await createTeamAsAdmin(page, teamName);
  await page.goto("/teams");
  await expect(page.getByRole("link", { name: new RegExp(teamName) }).first()).toBeVisible();

  const managerContext = await browser.newContext();
  const manager = await managerContext.newPage();
  const email = await signUpVerified(manager, "Milo Manager", "navg");
  await addMemberAsAdmin(page, teamId, email, { manager: true });

  await manager.goto("/teams");
  await expect(manager.locator("[data-shell=top-bar] h1")).toHaveText("Teams");
  await expect(manager.locator("[data-shell=panel]").first().getByRole("link", { name: "Teams" })).toBeVisible();
  await expect(manager.locator("[data-shell=top-bar] [data-primary-action]")).toHaveCount(0);
  await manager.getByRole("link", { name: new RegExp(teamName) }).first().click();
  await expect(manager).toHaveURL(new RegExp(`/teams/${teamId}`));

  // The path leads back to the list.
  await expect(manager.locator("[data-shell=top-bar]").getByRole("link", { name: "Teams", exact: true }).first()).toHaveAttribute("href", "/teams");

  await manager.locator("[data-shell=top-bar]").getByRole("button", { name: "More actions" }).click();
  await manager.getByRole("menuitem", { name: "Bookings" }).click();
  await expect(manager).toHaveURL(new RegExp(`/bookings\\?team=${teamId}`));
  await managerContext.close();
});
