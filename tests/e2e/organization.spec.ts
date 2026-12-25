import { type Browser, expect, type Page, test } from "./fixtures";
import { addMemberAsAdmin, createTeamAsAdmin, expectAccessible, expectTopBar, firstSlotButton, guardBrowserErrors, pickFirstAvailableDay, queryValue, saveFromFooter, signUpAs, topLevelMenu, waitForHydration } from "./helpers";
import { uniqueEmail } from "./mailpit";

/**
 * The organization model end to end: one server, two roles (admin and member) and managers per
 * team. A member's menu is their own things; an admin runs every team without joining it; a
 * manager runs how their team works and nothing more; someone only in a team reads it and may
 * leave it; every other address answers 404 or Home.
 * Runs in order: the admin's steps make the people and teams the later steps open.
 */
test.describe.configure({ mode: "serial", timeout: 150_000 });
guardBrowserErrors();

const stamp = Date.now().toString(36);
const RUN = `Org ${stamp}`;
const OTHER = `Other ${stamp}`;
const ELSEWHERE = `Elsewhere ${stamp}`;
const PERSONAL_MENU = ["Home", "Bookings", "Event types", "Routing forms", "Availability"];

let admin: Page;
let manager: Page;
let member: Page;
let managerEmail: string;
let memberEmail: string;
let adminEmail: string;
/** The team the manager manages; the admin is never in it. */
let runId: string;
/** A team the manager is in without managing it. */
let otherId: string;
/** A team the manager is not in. */
let elsewhereId: string;

async function freshPage(browser: Browser): Promise<Page> {
  return (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
}

test.beforeAll(async ({ browser }) => {
  member = await freshPage(browser);
  memberEmail = await signUpAs(member, "user", "Mo Member", "orgmember");
  manager = await freshPage(browser);
  managerEmail = await signUpAs(manager, "user", "Mia Manager", "orgmanager");
  admin = await freshPage(browser);
  adminEmail = await signUpAs(admin, "admin", "Ada Admin", "orgadmin");
});

test.afterAll(async () => {
  await Promise.all([admin, manager, member].map((page) => page?.context().close()));
});

test("a member's menu is only their own things, and admin and team addresses are closed to them", async () => {
  await member.goto("/home");
  expect(await topLevelMenu(member)).toEqual(PERSONAL_MENU);
  const panel = member.locator("[data-shell=panel]");
  await expect(panel.getByRole("link", { name: /^Teams/ })).toHaveCount(0);
  for (const path of ["/settings/users", "/settings/access", "/settings/general", "/settings/branding", "/settings/integrations/webhooks/new"]) {
    await member.goto(path);
    await expect(member).toHaveURL(/\/home$/);
  }
  // Settings has only their own sections.
  await member.goto("/settings");
  await expect(member.getByRole("navigation", { name: "Settings" }).getByText("Organization")).toHaveCount(0);
  // A team that exists: the member is not in it, so it is not there for them.
  elsewhereId = await createTeamAsAdmin(admin, ELSEWHERE);
  const answer = await member.goto(`/teams/${elsewhereId}`);
  expect(answer?.status()).toBe(404);
  await expect(member.getByRole("heading", { name: "Page not found" })).toBeVisible();
});

test("an account's admin address tells a member nothing, not even in the page's title", async () => {
  const adminId = await queryValue<string>(`SELECT id FROM "user" WHERE email = $1`, [adminEmail]);
  expect(adminId).toBeTruthy();
  // The admin does get the name there, so the check below can fail.
  await admin.goto(`/settings/users/${adminId}`);
  await expect(admin).toHaveTitle(/Ada Admin/);
  // The answer to a member, before any redirect is followed: it carries no name.
  const answer = await member.request.get(`/settings/users/${adminId}`, { maxRedirects: 0 });
  expect(answer.status()).toBeLessThan(400);
  expect(await answer.text()).not.toContain("Ada Admin");
  // And where it lands them: Home, with their own name only.
  await member.goto(`/settings/users/${adminId}`);
  await expect(member).toHaveURL(/\/home$/);
  await expect(member).not.toHaveTitle(/Ada Admin/);
});

test("an admin who is not in a team runs it without ever joining", async ({ browser }) => {
  runId = await createTeamAsAdmin(admin, RUN);
  await expectTopBar(admin, "Teams", [RUN]);
  await expect(admin.getByText("You are not in this team.")).toBeVisible();
  await expect(admin.getByRole("button", { name: "Add me" })).toBeVisible();
  await expectAccessible(admin);

  // Adds a member, then makes them the team's manager from the row's ⋮.
  await addMemberAsAdmin(admin, runId, managerEmail);
  const row = admin.getByRole("table", { name: "Team members" }).getByRole("row").filter({ hasText: managerEmail });
  await row.getByRole("button", { name: "More actions for Mia Manager" }).click();
  await admin.getByRole("menuitem", { name: "Make manager" }).click();
  await expect(row).toContainText("Manager");
  await expect.poll(() => queryValue<boolean>(`SELECT is_manager FROM membership WHERE team_id = $1 AND user_id = (SELECT id FROM "user" WHERE email = $2)`, [runId, managerEmail])).toBe(true);

  // A team event type: made, given its host, and edited.
  await admin.goto(`/teams/${runId}/event-types/new?type=collective`);
  await waitForHydration(admin);
  await admin.getByLabel("Title").fill("Kickoff");
  await admin.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" }).click();
  await expect(admin).toHaveURL(new RegExp(`/teams/${runId}/event-types/[^/?]+/hosts$`));
  await admin.getByLabel("Mia Manager").check();
  await admin.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" }).click();
  await expect(admin.getByText("Hosts saved.")).toBeVisible();
  await admin.getByRole("navigation", { name: "Event type settings" }).getByRole("link", { name: "Limits & buffers" }).click();
  await admin.getByLabel("Minimum notice", { exact: true }).fill("0");
  await admin.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" }).click();
  await expect(admin.getByText("Event type saved.")).toBeVisible();
  await admin.goto(`/teams/${runId}`);
  await admin.getByRole("link", { name: "Kickoff", exact: true }).click();
  await waitForHydration(admin);
  await admin.getByRole("navigation", { name: "Event type settings" }).getByRole("link", { name: "Basics" }).click();
  await admin.getByLabel("Title").fill("Kickoff call");
  await admin.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" }).click();
  await expect.poll(() => queryValue<string>(`SELECT title FROM event_type WHERE team_id = $1 AND slug = 'kickoff'`, [runId])).toBe("Kickoff call");
  await admin.goto(`/teams/${runId}`);
  await expect(admin.getByRole("link", { name: "Kickoff call", exact: true })).toBeVisible();

  // Someone books it; the admin sees the booking among the team's bookings.
  const guest = await freshPage(browser);
  await guest.goto(`/team/org-${stamp}/kickoff`);
  await pickFirstAvailableDay(guest);
  await (await firstSlotButton(guest)).click();
  await guest.getByLabel("Your name").fill("Gus Guest");
  await guest.getByLabel("Email").fill(uniqueEmail("orgguest"));
  await guest.getByRole("button", { name: "Confirm booking" }).click();
  await expect(guest.getByRole("heading", { name: "You are scheduled" })).toBeVisible();
  await admin.goto(`/bookings?team=${runId}`);
  await expect(admin.locator("[data-shell=main]").getByText("Gus Guest").first()).toBeVisible();
  // A team with upcoming bookings cannot be deleted: the guest cancels first.
  await guest.getByRole("button", { name: "Cancel booking" }).click();
  await guest.getByRole("button", { name: "Confirm cancellation" }).click();
  await expect(guest.getByRole("heading", { name: "This booking is cancelled" })).toBeVisible();
  await guest.context().close();

  // Never joined: the admin is still not in the team.
  expect(await queryValue<string>(`SELECT count(*)::text FROM membership m JOIN "user" u ON u.id = m.user_id WHERE m.team_id = $1 AND u.role = 'admin'`, [runId])).toBe("0");

  // The second team: the manager is in it without managing it.
  otherId = await createTeamAsAdmin(admin, OTHER);
  await addMemberAsAdmin(admin, otherId, managerEmail);
  await addMemberAsAdmin(admin, otherId, memberEmail);
});

test("a manager sees Teams with only their team, and runs how it works but not who is in it", async () => {
  await manager.goto("/home");
  expect(await topLevelMenu(manager)).toEqual([...PERSONAL_MENU, "Teams"]);
  const panel = manager.locator("[data-shell=panel]");
  // Teams opens the list of the teams they run; a row opens the team.
  await panel.getByRole("link", { name: /^Teams/ }).click();
  await expect(manager).toHaveURL(/\/teams$/);
  await manager.locator("[data-shell=main]").getByRole("link", { name: new RegExp(RUN) }).first().click();
  await expect(manager).toHaveURL(new RegExp(`/teams/${runId}$`));
  const bar = manager.locator("[data-shell=top-bar]");
  await expect(manager.getByText("You are not in this team.")).toHaveCount(0);

  // Event types: makes one.
  await manager.goto(`/teams/${runId}/event-types/new?type=round_robin`);
  await waitForHydration(manager);
  await manager.getByLabel("Title").fill("Manager intro");
  await manager.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" }).click();
  // Saved: its editor, not still the "new" page, whose save the next address would cut off.
  await expect(manager).toHaveURL(new RegExp(`/teams/${runId}/event-types/(?!new\\b)[^/?]+`));
  await manager.goto(`/teams/${runId}`);
  await expect(manager.getByRole("link", { name: "Manager intro", exact: true })).toBeVisible();

  // Availability: a new team schedule opens in its editor.
  await manager.goto(`/teams/${runId}?tab=availability`);
  await bar.getByRole("link", { name: "Schedule", exact: true }).click();
  const sheet = manager.locator("[data-shell=sheet]");
  await sheet.getByLabel("Name").fill("Support hours");
  await sheet.getByRole("button", { name: /^Create/ }).click();
  await expect(manager).toHaveURL(new RegExp(`/teams/${runId}/schedules/[^/?]+`));
  expect(await queryValue<string>(`SELECT count(*)::text FROM schedule WHERE team_id = $1 AND name = 'Support hours'`, [runId])).toBe("1");

  // Settings: Limits, saved from the footer, and Member attributes; no identity fields and no Danger zone.
  await manager.goto(`/teams/${runId}?tab=settings`);
  await waitForHydration(manager);
  await expect(manager.getByRole("heading", { name: "Member attributes", exact: true })).toBeVisible();
  await expect(manager.getByLabel("Team name")).toHaveCount(0);
  await expect(manager.getByLabel("Team URL")).toHaveCount(0);
  await expect(manager.getByRole("heading", { name: "Danger zone" })).toHaveCount(0);
  await expect(manager.getByRole("button", { name: "Delete team" })).toHaveCount(0);
  await manager.getByRole("group", { name: "Bookings per host" }).getByLabel("Per day").fill("3");
  await saveFromFooter(manager);
  expect(await queryValue<string>(`SELECT booking_limits::text FROM team WHERE id = $1`, [runId])).toContain('"day": 3');

  // Members: the table, without "+ Member", Invite or a member's role menu.
  await manager.goto(`/teams/${runId}?tab=members`);
  await expect(manager.getByRole("table", { name: "Team members" }).getByRole("row").filter({ hasText: managerEmail })).toBeVisible();
  await expect(bar.locator("[data-primary-action]")).toHaveCount(0);
  await bar.getByRole("button", { name: "More actions", exact: true }).click();
  await expect(manager.getByRole("menuitem", { name: "Invite" })).toHaveCount(0);
  await manager.keyboard.press("Escape");
  await expect(manager.getByRole("menuitem", { name: "Make manager" })).toHaveCount(0);
  await expectAccessible(manager);
});

test("a manager gets the member's page for a team they are only in, and the 404 page for one they are not in", async () => {
  // Only in it (TEAM-022): read only, without tabs; their own team keeps its manager's page.
  for (const page of [manager, member]) {
    expect((await page.goto(`/teams/${otherId}`))?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "People" })).toBeVisible();
    await expect(page.locator("[data-shell=view-row]")).toHaveCount(0);
    for (const tab of ["members", "availability", "settings", "workflows", "routing-forms"]) {
      expect((await page.goto(`/teams/${otherId}?tab=${tab}`))?.status(), tab).toBe(200);
      await expect(page.locator("[data-shell=view-row]"), tab).toHaveCount(0);
    }
  }
  await manager.goto(`/teams/${runId}`);
  await expect(manager.locator("[data-shell=view-row]")).toBeVisible();
  const answer = await manager.goto(`/teams/${elsewhereId}`);
  expect(answer?.status()).toBe(404);
  await expect(manager.getByRole("heading", { name: "Page not found" })).toBeVisible();
});

test("the admin deletes the team, still without joining it", async () => {
  await admin.goto(`/teams/${runId}?tab=settings`);
  await expect(admin.getByText("You are not in this team.")).toBeVisible();
  await admin.getByRole("button", { name: "Delete team" }).click();
  const dialog = admin.getByRole("alertdialog");
  await expect(dialog.getByRole("heading", { name: `Delete ${RUN}?` })).toBeVisible();
  await dialog.getByRole("button", { name: "Delete team" }).click();
  await expect(admin).toHaveURL(/\/teams$/);
  await expect(admin.getByRole("link", { name: `Open ${RUN}` })).toHaveCount(0);
  expect(await queryValue<string>(`SELECT count(*)::text FROM team WHERE id = $1`, [runId])).toBe("0");
  // The former manager keeps Teams: they are still in the other team.
  await manager.goto("/home");
  expect(await topLevelMenu(manager)).toEqual([...PERSONAL_MENU, "Teams"]);
});

test("the old personal addresses for webhooks, apps and connect open Settings > Integrations", async () => {
  for (const path of ["/settings/webhooks", "/settings/apps", "/settings/connect/x"]) {
    const answer = await member.goto(path);
    expect(answer?.status(), path).toBe(200);
    await expect(member, path).toHaveURL(/\/settings\/integrations$/);
  }
});
