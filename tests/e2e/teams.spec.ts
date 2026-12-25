import { randomUUID } from "node:crypto";
import { type Browser, expect, type Page, test } from "./fixtures";
import { addMemberAsAdmin, configureProfile, createTeamAsAdmin, execSql, expectAccessible, expectTopBar, firstSlotButton, guardBrowserErrors, pickDate, pickFirstAvailableDay, pickOption, queryValue, saveFromFooter, sectionAdd, signUpAs, waitForHydration } from "./helpers";
import { uniqueEmail, waitForEmail } from "./mailpit";

/**
 * Teams end to end (critical flow 7): an admin makes a team and puts two people in it, a
 * round-robin event type with weighted and prioritised hosts sends each booking to the right host
 * (TEAM-005/006), and the team page's tabs work as one page (rules 13 and 14): Members, Invite,
 * Availability on request, Settings saved as they change.
 */

guardBrowserErrors();
test.describe.configure({ timeout: 150_000 });

async function book(page: Page, path: string, name: string) {
  await page.goto(path);
  await pickFirstAvailableDay(page);
  await (await firstSlotButton(page)).click();
  const email = uniqueEmail(name.toLowerCase().replace(/\W+/g, ""));
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Confirm booking" }).click();
  await expect(page.getByRole("heading", { name: "You are scheduled" })).toBeVisible();
  return email;
}

test("round robin assigns each booking to the correct host (flow 7)", async ({ browser }) => {
  const stamp = Date.now().toString(36);
  const ruiContext = await browser.newContext();
  const rui = await ruiContext.newPage();
  const ruiEmail = await signUpAs(rui, "user", "Rui Robin", "rrmember");
  const olgaContext = await browser.newContext();
  const olga = await olgaContext.newPage();
  const olgaEmail = await signUpAs(olga, "user", "Olga Host", "rrhost");
  await configureProfile(olga, `olga${stamp}`, "UTC");

  // The admin makes the team and puts both in it; the admin is not in it.
  const adminContext = await browser.newContext();
  const admin = await adminContext.newPage();
  await signUpAs(admin, "admin", "Ari Admin", "rradmin");
  const teamId = await createTeamAsAdmin(admin, `Robin ${stamp}`);
  const teamPath = `/teams/${teamId}`;
  const teamSlug = `robin-${stamp}`;
  await expectAccessible(admin);
  await addMemberAsAdmin(admin, teamId, olgaEmail);
  await addMemberAsAdmin(admin, teamId, ruiEmail);

  // Round-robin event type with both hosts; Rui has the higher priority (TEAM-006).
  await admin.goto(`${teamPath}/event-types/new?type=round_robin`);
  await waitForHydration(admin);
  await admin.getByLabel("Title").fill("Team intro");
  const save = admin.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" });
  await save.click();
  // A new team event type opens on its hosts, which the editor's Save sends with the rest.
  await expect(admin).toHaveURL(/\/hosts$/);
  await expect(admin.locator("[data-shell=top-bar]")).toContainText("Team intro");
  await admin.getByLabel("Olga Host").check();
  await admin.getByLabel("Rui Robin").check();
  await pickOption(admin, admin.getByLabel("Priority for Rui Robin"), "highest");
  await expect(admin.locator("[data-shell=save-footer]")).toContainText("Unsaved changes");
  await save.click();
  await expect(admin.getByText("Hosts saved.")).toBeVisible();
  await expect(admin.locator("[data-shell=save-footer]")).not.toContainText("Unsaved changes");
  await expectAccessible(admin);
  await admin.getByRole("navigation", { name: "Event type settings" }).getByRole("link", { name: "Limits & buffers" }).click();
  await admin.getByLabel("Minimum notice", { exact: true }).fill("0");
  await save.click();
  await expect(admin.getByText("Event type saved.")).toBeVisible();

  // The public team page lists it (TEAM-001).
  const guestContext = await browser.newContext({ timezoneId: "UTC" });
  const guest = await guestContext.newPage();
  await guest.goto(`/team/${teamSlug}`);
  await expect(guest.getByRole("heading", { name: `Robin ${stamp}` })).toBeVisible();
  await expect(guest.getByRole("link", { name: /Team intro/ })).toBeVisible();
  await expectAccessible(guest);

  // 1st booking: tie on load, so priority decides: Rui.
  const firstEmail = await book(guest, `/team/${teamSlug}/team-intro`, "First Guest");
  await expect(guest.getByText("Rui Robin", { exact: true })).toBeVisible();
  await expectAccessible(guest);

  // Rescheduling from the confirmation page opens the team's booking page, not the host's (BKG-009).
  const reschedule = guest.getByRole("link", { name: "Reschedule" });
  await expect(reschedule).toHaveAttribute("href", new RegExp(`^/team/${teamSlug}/team-intro\\?reschedule=`));
  await reschedule.click();
  await expect(guest.getByText(/Rescheduling your booking from/)).toBeVisible();
  await waitForEmail(firstEmail, /^Confirmed: Team intro/);
  await waitForEmail(ruiEmail, /^Confirmed: Team intro/);

  // 2nd booking of the same earliest slot: Rui is busy then, so Olga gets it.
  await book(guest, `/team/${teamSlug}/team-intro`, "Second Guest");
  await expect(guest.getByText("Olga Host", { exact: true })).toBeVisible();

  // After cancelling, "Book again" also points at the team's booking page.
  await guest.getByRole("button", { name: "Cancel booking" }).click();
  await guest.getByRole("button", { name: "Confirm cancellation" }).click();
  await expect(guest.getByRole("heading", { name: "This booking is cancelled" })).toBeVisible();
  await expect(guest.getByRole("link", { name: "Book again" })).toHaveAttribute("href", `/team/${teamSlug}/team-intro`);

  // The host's Bookings: the team's badge, and the team filter separates team from personal bookings.
  await rui.goto("/bookings");
  await expect(rui.getByText("First Guest").first()).toBeVisible();
  await expect(rui.getByText(`Team: Robin ${stamp}`).first()).toBeAttached();
  await rui.locator("[data-shell=view-row]").getByRole("button", { name: /^Filter/ }).click();
  await pickOption(rui, rui.getByLabel("Team", { exact: true }), "Personal only");
  await expect(rui).toHaveURL(/team=personal/);
  await expect(rui.getByText("First Guest")).toHaveCount(0);
  await rui.locator("[data-shell=view-row]").getByRole("button", { name: /^Filter/ }).click();
  await pickOption(rui, rui.getByLabel("Team", { exact: true }), `Robin ${stamp}`);
  await expect(rui.getByText("First Guest").first()).toBeVisible();
  await expectAccessible(rui);

  // A new collective event type starts without hosts: both pages warn until hosts are set; "assign
  // all team members" fixes it for everyone, including people who join later.
  await admin.goto(`${teamPath}/event-types/new?type=collective`);
  await waitForHydration(admin);
  await admin.getByLabel("Title").fill("All hands");
  await admin.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" }).click();
  await expect(admin.getByText(/No hosts yet, so the booking page shows no times/)).toBeVisible();
  await admin.goto(teamPath);
  await expect(admin.getByText("No hosts · no times offered")).toBeVisible();
  await admin.getByRole("link", { name: "All hands" }).click();
  await admin.getByRole("switch", { name: "Assign all team members" }).click();
  await expect(admin.getByLabel("Rui Robin")).toBeChecked();
  await expect(admin.getByLabel("Rui Robin")).toBeDisabled();
  await admin.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" }).click();
  await expect(admin.getByText("Hosts saved.")).toBeVisible();
  await expect(admin.getByText(/No hosts yet/)).toHaveCount(0);
  await expectAccessible(admin);
  await admin.goto(teamPath);
  await expect(admin.getByText("No hosts · no times offered")).toHaveCount(0);
  await expect(admin.getByText("All team members")).toBeVisible();

  await Promise.all([guestContext.close(), adminContext.close(), olgaContext.close(), ruiContext.close()]);
});

test("team page: tabs, Availability from another tab, invitations, Settings saved as they change", async ({ browser }) => {
  const stamp = Date.now().toString(36);
  const admin = await (await browser.newContext()).newPage();
  const invited = await (await browser.newContext()).newPage();
  await signUpAs(admin, "admin", "Tess Tabs", "tabsadmin");
  const invitedEmail = await signUpAs(invited, "user", "Abel Accept", "tabsaccept");
  await admin.setViewportSize({ width: 1440, height: 900 });

  const teamId = await createTeamAsAdmin(admin, `Tabs ${stamp}`);
  const teamPath = `/teams/${teamId}`;
  const bar = admin.locator("[data-shell=top-bar]");
  await expectTopBar(admin, "Teams", [`Tabs ${stamp}`]);
  await expect(admin.getByText("No event types yet")).toBeVisible();
  // Six tabs: the work, the people, then the configuration.
  const tabs = admin.getByRole("navigation", { name: `Tabs ${stamp}` });
  await expect(tabs.getByRole("link")).toHaveText(["Event types", "Routing forms", "Workflows", "Members", "Availability", "Settings"]);
  await expect(tabs.getByRole("link", { name: /^Event types/ })).toHaveAttribute("aria-current", "page");

  // The admin adds themselves from the quiet line, and is then a team member like anyone else.
  await expect(admin.getByText("You are not in this team.")).toBeVisible();
  await admin.getByRole("button", { name: "Add me" }).click();
  await expect(admin.getByText("You are not in this team.")).toHaveCount(0);

  // Availability is loaded on request: opening it from another tab shows the members' grid.
  await admin.goto(`${teamPath}?tab=members`);
  await tabs.getByRole("link", { name: /^Availability/ }).click();
  await expect(admin).toHaveURL(/tab=availability/);
  await expect(admin.getByRole("rowheader", { name: /Tess Tabs/ })).toBeVisible();
  await expectAccessible(admin);

  // Invite by email from the Members tab's sheet; the person answers on their Home.
  await admin.goto(`${teamPath}?tab=members`);
  await expect(bar.locator("[data-primary-action]")).toHaveText("Member");
  await bar.getByRole("button", { name: "More actions", exact: true }).click();
  await admin.getByRole("menuitem", { name: "Invite" }).click();
  const sheet = admin.locator("[data-shell=sheet]");
  await waitForHydration(admin);
  await sheet.getByLabel("Email address").fill(invitedEmail);
  await sheet.getByRole("button", { name: /^Send invite/ }).click();
  await expect(sheet.getByText(`Invitation sent to ${invitedEmail}.`)).toBeVisible();
  await waitForEmail(invitedEmail, /invited you to Tabs/);
  await admin.goto(`${teamPath}?tab=members`);
  await expect(admin.getByRole("table", { name: "Pending invitations" })).toContainText(invitedEmail);
  await invited.goto("/home");
  await invited.getByRole("button", { name: `Accept the invitation to Tabs ${stamp}` }).click();
  await expect(invited.getByText(`You joined Tabs ${stamp}.`)).toBeVisible();
  // A team member who does not manage the team gets its read-only page, without the manager's tabs.
  expect((await invited.goto(teamPath))?.status()).toBe(200);
  await expect(invited.getByRole("heading", { name: "People" })).toBeVisible();
  await expect(invited.locator("[data-shell=view-row]")).toHaveCount(0);

  // The admin makes them a manager from the row's ⋮, then removes them, which asks first.
  await admin.goto(`${teamPath}?tab=members`);
  const row = admin.getByRole("table", { name: "Team members" }).getByRole("row").filter({ hasText: invitedEmail });
  await row.getByRole("button", { name: "More actions for Abel Accept" }).click();
  await admin.getByRole("menuitem", { name: "Make manager" }).click();
  await expect(row).toContainText("Manager");
  await expect((await invited.goto(teamPath))?.status()).toBe(200);
  await row.getByRole("button", { name: "More actions for Abel Accept" }).click();
  await admin.getByRole("menuitem", { name: "Remove" }).click();
  await admin.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(row).toHaveCount(0);

  // Settings (rule 13): one column, saved from the footer like every item's page; Cancel goes back to Teams.
  await admin.goto(`${teamPath}?tab=settings`);
  await waitForHydration(admin);
  const footer = admin.locator("[data-shell=save-footer]");
  await expect(footer.getByRole("button", { name: /^Save/ })).toBeDisabled();
  await expect(footer.getByRole("link", { name: "Cancel" })).toHaveAttribute("href", "/teams");
  await expect(admin.getByRole("link", { name: "Webhooks for this team" })).toHaveAttribute(
    "href",
    `/settings/integrations?tab=webhooks&scope=team:${teamId}`,
  );
  await expectAccessible(admin);
  // A refused value stays in its field with the reason under it; nothing is saved until it is fixed.
  const color = admin.getByLabel("Brand color", { exact: true });
  await color.fill("blue");
  await admin.getByLabel("Team name").fill(`Tabs ${stamp} renamed`);
  await footer.getByRole("button", { name: /^Save/ }).click();
  await expect(admin.getByText("Use a hex color like #2563eb")).toBeVisible();
  await expect(color).toHaveAttribute("aria-invalid", "true");
  await expect(footer).toContainText("Not saved: fix the highlighted fields.");
  await color.fill("#2563eb");
  await saveFromFooter(admin);
  await admin.reload();
  await expectTopBar(admin, "Teams", [`Tabs ${stamp} renamed`]);
  await expect(admin.getByLabel("Brand color", { exact: true })).toHaveValue("#2563eb");
  // Delete team is the Danger zone, behind a confirm.
  await expect(admin.getByRole("heading", { name: "Danger zone" })).toBeVisible();
  await admin.getByRole("button", { name: "Delete team" }).click();
  await expect(admin.getByRole("alertdialog")).toBeVisible();
  await admin.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  await expect(admin.getByRole("alertdialog")).toHaveCount(0);
  await expect(admin).toHaveURL(/\?tab=settings$/);
});

/** The page's sections by their headings, top to bottom (an empty list's own line is not a section). */
const sections = (page: Page) => page.locator("[data-shell=content] h2:not([data-type-exception])");
const tabRow = (page: Page, team: string) => page.getByRole("navigation", { name: team });
const footerOf = (page: Page) => page.locator("[data-shell=save-footer]");

test.describe("a team's schedules on Availability and its attributes in Settings", () => {
  /** A team of an admin who is not in it, run by a manager who is not an admin; one more member only takes part. */
  async function teamWithManager(browser: Browser) {
    const name = `Six ${Date.now().toString(36)}`;
    const open = async () => (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    const [admin, manager, member] = [await open(), await open(), await open()];
    const managerEmail = await signUpAs(manager, "user", "Mara Manager", "sixmanager");
    const memberEmail = await signUpAs(member, "user", "Milo Member", "sixmember");
    await signUpAs(admin, "admin", "Ava Admin", "sixadmin");
    const teamId = await createTeamAsAdmin(admin, name);
    await addMemberAsAdmin(admin, teamId, managerEmail);
    await addMemberAsAdmin(admin, teamId, memberEmail);
    await queryValue(`UPDATE membership SET is_manager = true WHERE team_id = $1 AND user_id = (SELECT id FROM "user" WHERE email = $2) RETURNING is_manager`, [teamId, managerEmail]);
    return { name, admin, manager, member, memberEmail, path: `/teams/${teamId}` };
  }

  test("an old link opens the tab that now holds it, and only the member's page for someone who does not run the team", async ({ browser }) => {
    const { name, manager, member, path } = await teamWithManager(browser);
    const current = tabRow(manager, name).locator("[aria-current=page]");
    await manager.goto(`${path}?tab=schedules`);
    await expect(manager).toHaveURL(/\?tab=availability$/);
    await expect(current).toHaveText("Availability");
    await expect(manager.getByRole("table", { name: "Team schedules" })).toBeVisible();
    // What else the address asked for is kept: the New schedule sheet opens.
    await manager.goto(`${path}?tab=schedules&schedule=new`);
    await expect(manager).toHaveURL(/\?tab=availability&schedule=new$/);
    await expect(manager.locator("[data-shell=sheet]").getByLabel("Name")).toBeVisible();

    // On a short window the section is down the page: the link lands on it, clear of the bars.
    await manager.setViewportSize({ width: 1440, height: 500 });
    await manager.goto(`${path}?tab=attributes`);
    await expect(manager).toHaveURL(/\?tab=settings#member-attributes$/);
    await expect(current).toHaveText("Settings");
    const heading = manager.getByRole("heading", { name: "Member attributes", exact: true });
    await expect(heading).toBeInViewport();
    const row = (await manager.locator("[data-shell=view-row]").boundingBox())!;
    await expect.poll(async () => (await heading.boundingBox())!.y).toBeGreaterThanOrEqual(row.y + row.height);
    // The heading itself keeps clear of the bars, however much room there is to scroll below it.
    expect(await heading.evaluate((el) => parseFloat(getComputedStyle(el).scrollMarginTop))).toBeGreaterThanOrEqual(row.y + row.height);

    for (const tab of ["schedules", "availability", "attributes", "settings"]) {
      expect((await member.goto(`${path}?tab=${tab}`))?.status(), tab).toBe(200);
      await expect(member, tab).toHaveURL(`${path}?tab=${tab}`);
      await expect(member.locator("[data-shell=view-row]"), tab).toHaveCount(0);
      await expect(member.getByRole("table", { name: "Team schedules" }), tab).toHaveCount(0);
    }
  });

  test("Availability holds the team's schedules, then the members' availability", async ({ browser }) => {
    const { manager, path } = await teamWithManager(browser);
    await manager.goto(`${path}?tab=availability`);
    await expect(sections(manager)).toHaveText(["Schedules", "Members' availability"]);
    await expect(manager.getByText("No team schedules yet.")).toBeVisible();
    await expect(manager.getByRole("rowheader", { name: /Mara Manager/ })).toBeVisible();
    await expect(manager.locator("[data-shell=top-bar] [data-primary-action]")).toHaveText("Schedule");
    await expectAccessible(manager);

    // The section's own add button opens the same sheet as the top bar's.
    await sectionAdd(manager, "Schedules", "Schedule").click();
    const sheet = manager.locator("[data-shell=sheet]");
    await sheet.getByLabel("Name").fill("Support hours");
    // Paging the members' grid below keeps the sheet open, and what was typed in it.
    const period = manager.getByRole("navigation", { name: "Period" });
    for (const [link, url] of [
      ["Next", /&view=week&date=[\d-]+&schedule=new$/],
      ["Day", /&view=day&date=[\d-]+&schedule=new$/],
      ["Previous", /&view=day&date=[\d-]+&schedule=new$/],
    ] as const) {
      const before = manager.url();
      await period.getByRole("link", { name: link, exact: true }).click();
      await expect(manager).not.toHaveURL(before);
      await expect(manager, link).toHaveURL(url);
      await expect(sheet.getByLabel("Name"), link).toHaveValue("Support hours");
    }
    await sheet.getByRole("button", { name: /^Create/ }).click();
    await expect(manager).toHaveURL(new RegExp(`${path}/schedules/[^/?]+$`));

    // The schedule's page leads back to the tab it is on: its path, Cancel, and Delete.
    const back = `${path}?tab=availability`;
    await expect(manager.locator("[data-shell=top-bar] [data-shell=crumb] a")).toHaveAttribute("href", back);
    await expect(footerOf(manager).getByRole("link", { name: "Cancel" })).toHaveAttribute("href", back);
    await footerOf(manager).getByRole("link", { name: "Cancel" }).click();
    await expect(manager).toHaveURL(/\?tab=availability$/);
    await manager.getByRole("link", { name: "Open Support hours" }).click();
    // The team's page has a ⋮ of the same name: wait until the schedule's own page is there.
    await expect(manager).toHaveURL(new RegExp(`${path}/schedules/[^/?]+$`));
    await expect(footerOf(manager)).toBeVisible();
    await manager.getByRole("button", { name: "More actions", exact: true }).click();
    await manager.getByRole("menuitem", { name: /^Delete/ }).click();
    await manager.getByRole("alertdialog").getByRole("button", { name: /^Delete/ }).click();
    await expect(manager).toHaveURL(/\?tab=availability$/);
    await expect(manager.getByText("No team schedules yet.")).toBeVisible();
  });

  test("a manager adds, changes and removes a member's time off from the grid; the member sees who added it", async ({ browser }) => {
    const { admin, manager, member, memberEmail, path } = await teamWithManager(browser);
    const day = new Date(Date.now() + 15 * 86_400_000).toISOString().slice(0, 10);
    const sheet = manager.locator("[data-shell=sheet]");
    await manager.goto(`${path}?tab=availability`);
    // Every member's row has the ⋮, the manager's own too: the service lets them manage both.
    await expect(manager.getByRole("rowheader").getByRole("button", { name: /^More actions for/ })).toHaveCount(2);
    await manager.getByRole("button", { name: "More actions for Milo Member" }).click();
    await manager.getByRole("menuitem", { name: "Add time off" }).click();
    await expect(sheet.getByRole("heading", { name: "New time off for Milo Member" })).toBeVisible();
    await expect(sheet).toContainText("Bookings they already have stay as they are.");
    await pickDate(manager, sheet.getByLabel("From", { exact: true }), day);
    await pickOption(manager, sheet.getByLabel("Reason"), "Sick");
    await sheet.getByLabel("Note").fill("Called in");
    await manager.keyboard.press("ControlOrMeta+Enter");
    // Saved, the sheet is the member's list, with the grid where it was.
    await expect(sheet.getByRole("heading", { name: "Time off: Milo Member" })).toBeVisible();
    await expect(manager).toHaveURL(/\?tab=availability&timeOff=[^&]+$/);
    const rows = sheet.getByTestId("time-off-row");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Sick · Called in · Added by Mara Manager");
    await expectAccessible(manager);

    // Edit from the list: back to the list with the change.
    await rows.getByRole("button", { name: /^More actions for/ }).click();
    await manager.getByRole("menuitem", { name: "Edit" }).click();
    await expect(sheet.getByRole("heading", { name: "Edit time off for Milo Member" })).toBeVisible();
    await sheet.getByLabel("Note").fill("Back next week");
    await manager.keyboard.press("ControlOrMeta+Enter");
    await expect(sheet.getByRole("heading", { name: "Time off: Milo Member" })).toBeVisible();
    await expect(rows).toContainText("Sick · Back next week · Added by Mara Manager");

    // The member sees it on their own page, says who added it, and may change it as their own.
    await member.goto("/availability/time-off");
    const own = member.getByTestId("time-off-row");
    await expect(own).toHaveCount(1);
    await expect(own).toContainText("Sick · Back next week · Added by Mara Manager");
    await own.getByRole("button", { name: /^More actions for/ }).click();
    await expect(member.getByRole("menuitem", { name: "Edit" })).toBeVisible();
    await member.keyboard.press("Escape");

    // An administrator who manages nothing gets no ⋮, and the address alone opens no sheet.
    const memberId = await queryValue<string>(`SELECT id FROM "user" WHERE email = $1`, [memberEmail]);
    await admin.goto(`${path}?tab=availability`);
    await expect(admin.getByRole("rowheader", { name: /Milo Member/ })).toBeVisible();
    await expect(admin.getByRole("button", { name: /^More actions for (Milo Member|Mara Manager)$/ })).toHaveCount(0);
    for (const entry of ["", "&entry=new"]) {
      await admin.goto(`${path}?tab=availability&timeOff=${memberId}${entry}`);
      await expect(admin.getByRole("rowheader", { name: /Milo Member/ })).toBeVisible();
      await expect(admin.locator("[data-shell=sheet]")).toHaveCount(0);
    }
    // The grid shows the day off to everyone who may open it, this administrator too: "Time off", never why.
    await admin.goto(`${path}?tab=availability&view=day&date=${day}`);
    const grid = admin.getByRole("table", { name: "Team availability" });
    const away = grid.getByRole("row").filter({ hasText: "Milo Member" }).getByRole("img");
    await expect(away).toHaveAttribute("aria-label", new RegExp(`^Milo Member, ${day}: Time off`));
    await expect(away.locator("[data-time-off]")).toHaveCount(1);
    await expect(grid.getByRole("row").filter({ hasText: "Mara Manager" }).locator("[data-time-off]")).toHaveCount(0);
    expect(await grid.innerHTML()).not.toMatch(/Sick|Back next week|Called in/);
    await expectAccessible(admin);

    // The manager deletes it: the list says it in the member's words, and is empty after.
    await rows.getByRole("button", { name: /^More actions for/ }).click();
    await manager.getByRole("menuitem", { name: "Delete" }).click();
    const dialog = manager.getByRole("alertdialog");
    await expect(dialog).toContainText("People can book Milo Member on these days again.");
    await dialog.getByRole("button", { name: "Delete time off" }).click();
    await expect(rows).toHaveCount(0);
    await expect(sheet).toContainText("Nobody can book them on these days.");
    await member.reload();
    await expect(own).toHaveCount(0);
  });

  test("Settings holds the member attributes, which never count as changes to its form", async ({ browser }) => {
    const { admin, manager, path } = await teamWithManager(browser);
    // An administrator's sections, in order; a manager's are the two they can change and no other heading.
    await admin.goto(`${path}?tab=settings`);
    await expect(sections(admin)).toHaveText(["Name and URL", "Logo and color", "Private", "Limits", "Member attributes", "Webhooks", "Danger zone"]);
    await manager.goto(`${path}?tab=settings`);
    await waitForHydration(manager);
    await expect(sections(manager)).toHaveText(["Limits", "Member attributes"]);
    await expect(manager.getByText("No attributes yet")).toBeVisible();
    await expect(manager.locator("[data-shell=top-bar] [data-primary-action]")).toHaveCount(0);
    await expectAccessible(manager);

    const save = footerOf(manager).getByRole("button", { name: /^Save/ });
    const sheet = manager.locator("[data-shell=sheet]");
    const add = async (name: string) => {
      await sectionAdd(manager, "Member attributes", "Attribute").click();
      await sheet.getByLabel("Name", { exact: true }).fill(name);
      await sheet.getByRole("button", { name: /^Create/ }).click();
      await expect(sheet).toHaveCount(0);
      await expect(manager.getByRole("link", { name: `Open ${name}` })).toBeVisible();
    };
    // Adding one changes nothing in the form.
    await add("Region");
    await expect(save).toBeDisabled();
    await expect(footerOf(manager)).not.toContainText("Unsaved changes");
    // A limit typed before adding another is still there, still unsaved, and saves.
    const perDay = manager.getByRole("group", { name: "Bookings per host" }).getByLabel("Per day");
    await perDay.fill("3");
    await add("Level");
    await expect(perDay).toHaveValue("3");
    await expect(footerOf(manager)).toContainText("Unsaved changes");
    await saveFromFooter(manager);

    // Import and Export are in the section's own menu, not in the team's.
    await manager.locator("[data-shell=top-bar]").getByRole("button", { name: "More actions", exact: true }).click();
    await expect(manager.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
    await expect(manager.getByRole("menuitem", { name: /CSV/ })).toHaveCount(0);
    await manager.keyboard.press("Escape");
    const menu = manager.locator("[data-section-head]").getByRole("button", { name: "More actions for Member attributes" });
    await menu.click();
    const download = manager.waitForEvent("download");
    await manager.getByRole("menuitem", { name: "Export CSV" }).click();
    expect((await download).suggestedFilename()).toMatch(/\.csv$/);
    await menu.click();
    await manager.getByRole("menuitem", { name: "Import CSV" }).click();
    await sheet.getByLabel("CSV file").setInputFiles({ name: "values.csv", mimeType: "text/csv", buffer: Buffer.from("email,region\nnobody@example.com,North\n") });
    await sheet.getByRole("button", { name: /^Import/ }).click();
    await expect(sheet.getByText("1 line was not imported")).toBeVisible();
    await sheet.getByRole("link", { name: "Cancel" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(save).toBeDisabled();

    // An attribute's page leads back to the section: its path, Cancel, and Delete.
    const back = `${path}?tab=settings#member-attributes`;
    await manager.getByRole("link", { name: "Open Region" }).click();
    await expect(manager.locator("[data-shell=top-bar] [data-shell=crumb] a")).toHaveAttribute("href", back);
    await expect(footerOf(manager).getByRole("link", { name: "Cancel" })).toHaveAttribute("href", back);
    await manager.getByRole("button", { name: "Delete attribute" }).click();
    await manager.getByRole("alertdialog").getByRole("button", { name: "Delete attribute" }).click();
    await expect(manager).toHaveURL(/\?tab=settings#member-attributes$/);
    await expect(manager.getByRole("link", { name: "Open Level" })).toBeVisible();
    await expect(manager.getByRole("link", { name: "Open Region" })).toHaveCount(0);
    await expect(save).toBeDisabled();
  });

  test("on a phone: six tabs, and each section's add button on its heading's line", async ({ browser }) => {
    const { name, manager, path } = await teamWithManager(browser);
    await manager.setViewportSize({ width: 390, height: 844 });
    await manager.goto(`${path}?tab=availability`);
    await expect(tabRow(manager, name).getByRole("link")).toHaveText(["Event types", "Routing forms", "Workflows", "Members", "Availability", "Settings"]);
    await expect(manager.locator("[data-shell=top-bar] [data-primary-action]")).toHaveText("Schedule");
    const onOneLine = async (section: string, label: string) => {
      const heading = (await manager.getByRole("heading", { name: section, exact: true }).boundingBox())!;
      const add = (await sectionAdd(manager, section, label).boundingBox())!;
      expect(Math.abs(heading.y + heading.height / 2 - (add.y + add.height / 2)), section).toBeLessThanOrEqual(2);
    };
    await onOneLine("Schedules", "Schedule");
    await manager.goto(`${path}?tab=settings`);
    await expect(manager.locator("[data-shell=top-bar] [data-primary-action]")).toHaveCount(0);
    await onOneLine("Member attributes", "Attribute");
  });
});

test("a managed event type assigned to a member who already uses its address: named beside them, taken over once agreed (TEAM-008)", async ({ browser }) => {
  const stamp = Date.now().toString(36);
  const cy = await (await browser.newContext()).newPage();
  const cyEmail = await signUpAs(cy, "user", "Cy Clash", "takeovercy");
  const admin = await (await browser.newContext()).newPage();
  const adminEmail = await signUpAs(admin, "admin", "Ari Admin", "takeoveradmin");
  const teamId = await createTeamAsAdmin(admin, `Takeover ${stamp}`);
  await addMemberAsAdmin(admin, teamId, cyEmail);
  // Cy's own event type, and the team's managed one on the same address.
  const slug = `intro-${stamp}`;
  const [mine, template] = [randomUUID(), randomUUID()];
  await execSql(`INSERT INTO event_type (id, owner_user_id, title, slug, duration_minutes) VALUES ($1, (SELECT id FROM "user" WHERE email = $2), 'My intro', $3, 30)`, [mine, cyEmail, slug]);
  await execSql(
    `INSERT INTO event_type (id, owner_user_id, team_id, scheduling_type, title, slug, duration_minutes) VALUES ($1, (SELECT id FROM "user" WHERE email = $2), $3, 'managed', 'Team intro', $4, 30)`,
    [template, adminEmail, teamId, slug],
  );

  await admin.goto(`/teams/${teamId}/event-types/${template}/assignment`);
  await waitForHydration(admin);
  const member = admin.getByRole("checkbox", { name: "Cy Clash", exact: true });
  const save = admin.locator("[data-shell=save-footer]").getByRole("button", { name: /^Save/ });
  const clash = admin.locator("[data-clash]");
  await expect(admin.getByRole("checkbox", { name: /^Take over/ })).toHaveCount(0);
  await member.check();
  await save.click();
  // Named beside Cy, with the address; the offer says what happens to theirs before anyone agrees.
  await expect(clash).toContainText(`Cy Clash already has an event type at /${slug}.`);
  await expect(member).toHaveAttribute("aria-invalid", "true");
  await expect(member).toHaveAccessibleDescription(`Cy Clash already has an event type at /${slug}.`);
  const takeOver = admin.getByRole("checkbox", { name: `Take over /${slug}` });
  await expect(takeOver).not.toBeChecked();
  await expect(takeOver).toHaveAccessibleDescription(
    `Theirs is renamed to /${slug}-personal and hidden. Nothing is deleted, and existing bookings are unchanged. Cy Clash gets an email about it.`,
  );
  await expect(admin.getByText("Please fix the highlighted fields.")).toBeVisible();

  // Agreed: saved, Cy's own moved and Cy told; the question is gone with that save.
  await takeOver.check();
  await save.click();
  await expect(admin.getByText("Assignments saved.")).toBeVisible();
  await expect(clash).toHaveCount(0);
  const mail = await waitForEmail(cyEmail, new RegExp(`/${slug} was renamed`));
  expect(mail.text).toContain(`/${slug}-personal`);
  await admin.reload();
  await waitForHydration(admin);
  await expect(member).toBeChecked();
  await expect(admin.getByRole("checkbox", { name: /^Take over/ })).toHaveCount(0);
});

test("every team member on a managed event type's Assignment screen: switched on, filtered, switched off (TEAM-020, TEAM-023)", async ({ browser }) => {
  const stamp = Date.now().toString(36);
  const [cy, dee, eve] = [await (await browser.newContext()).newPage(), await (await browser.newContext()).newPage(), await (await browser.newContext()).newPage()];
  const cyEmail = await signUpAs(cy, "user", "Cy Clash", "everycy");
  const deeEmail = await signUpAs(dee, "user", "Dee Emea", "everydee");
  const eveEmail = await signUpAs(eve, "user", "Eve Apac", "everyeve");
  const admin = await (await browser.newContext()).newPage();
  const adminEmail = await signUpAs(admin, "admin", "Ari Admin", "everyadmin");
  const teamId = await createTeamAsAdmin(admin, `Everyone ${stamp}`);
  for (const email of [cyEmail, deeEmail, eveEmail]) await addMemberAsAdmin(admin, teamId, email);
  // Cy already uses the address; Dee is in EMEA, Eve in APAC.
  const slug = `intro-${stamp}`;
  const [mine, template, region, emea, apac] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await execSql(`INSERT INTO event_type (id, owner_user_id, title, slug, duration_minutes) VALUES ($1, (SELECT id FROM "user" WHERE email = $2), 'My intro', $3, 30)`, [mine, cyEmail, slug]);
  await execSql(
    `INSERT INTO event_type (id, owner_user_id, team_id, scheduling_type, title, slug, duration_minutes) VALUES ($1, (SELECT id FROM "user" WHERE email = $2), $3, 'managed', 'Team intro', $4, 30)`,
    [template, adminEmail, teamId, slug],
  );
  await execSql(`INSERT INTO attribute (id, team_id, name, slug, type) VALUES ($1, $2, 'Region', 'region', 'single_select')`, [region, teamId]);
  await execSql(`INSERT INTO attribute_option (id, attribute_id, value, position) VALUES ($1, $3, 'EMEA', 0), ($2, $3, 'APAC', 1)`, [emea, apac, region]);
  for (const [email, option] of [[deeEmail, emea], [eveEmail, apac]]) {
    await execSql(`INSERT INTO member_attribute (id, team_id, user_id, attribute_id, option_id) VALUES ($1, $2, (SELECT id FROM "user" WHERE email = $3), $4, $5)`, [randomUUID(), teamId, email, region, option]);
  }
  const copies = async () =>
    Number(await queryValue<string>(`SELECT count(*) FROM event_type WHERE parent_id = $1`, [template]));

  // Tall enough that the filter's rows don't sit under the sticky Save bar, where axe counts its buttons as neighbours.
  await admin.setViewportSize({ width: 1280, height: 1000 });
  await admin.goto(`/teams/${teamId}/event-types/${template}/assignment`);
  await waitForHydration(admin);
  const everyone = admin.getByRole("switch", { name: "Assign all team members" });
  const save = admin.locator("[data-shell=save-footer]").getByRole("button", { name: /^Save/ });
  const change = admin.locator("[data-assignment-change]");
  await expect(everyone).not.toBeChecked();
  await expect(change).toHaveCount(0);

  // On: Cy, on the address, is named with the offer and doesn't block the save; the others get a copy.
  await everyone.click();
  await expect(admin.getByText("Every team member gets a copy, including people who join later.")).toBeVisible();
  await expect(admin.locator("[data-clash]")).toContainText(`Cy Clash already has an event type at /${slug}.`);
  await expect(admin.getByRole("checkbox", { name: `Take over /${slug}` })).toBeVisible();
  await expect(change).toHaveText("Saving gives 2 members a copy.");
  await expectAccessible(admin);
  await save.click();
  await expect(admin.getByText("Assignments saved.")).toBeVisible();
  await expect(admin.locator("[data-clash]")).toContainText(`Cy Clash already has an event type at /${slug}.`);
  await expect(change).toHaveCount(0);
  expect(await copies()).toBe(2);

  // The take-over, agreed after that save, is a change of its own: Save sends it.
  await admin.getByRole("checkbox", { name: `Take over /${slug}` }).check();
  await expect(change).toHaveText("Saving gives 1 member a copy.");
  await save.click();
  await expect.poll(copies).toBe(3);
  await expect(admin.locator("[data-clash]")).toHaveCount(0);
  await expect(change).toHaveCount(0);

  // A filter: only EMEA. Cy (no region) and Eve lose theirs, and the screen says so before saving.
  await admin.getByRole("button", { name: "Add condition" }).click();
  await admin.getByRole("checkbox", { name: "EMEA", exact: true }).check();
  await expect(admin.getByText("Every team member who matches the filter gets a copy, including people who join later.")).toBeVisible();
  await expect(change).toHaveText("Saving removes 2 members’ copies. A copy with upcoming bookings is kept as a personal event type instead.");
  await expect(admin.getByRole("checkbox", { name: "Eve Apac", exact: true })).not.toBeChecked();
  await expectAccessible(admin);
  await save.click();
  // The answer of the save before still shows "Assignments saved.": wait for this one's result.
  await expect.poll(copies).toBe(1);
  await expect(change).toHaveCount(0);

  // Off: today's member stays ticked, nobody loses a copy, and the boxes can be changed again.
  await everyone.click();
  const deeBox = admin.getByRole("checkbox", { name: "Dee Emea", exact: true });
  await expect(deeBox).toBeChecked();
  await expect(deeBox).toBeEnabled();
  await expect(change).toHaveCount(0);
  await save.click();
  await expect.poll(() => queryValue<boolean>(`SELECT assign_all_team_members FROM event_type WHERE id = $1`, [template])).toBe(false);
  expect(await copies()).toBe(1);
  await admin.reload();
  await waitForHydration(admin);
  await expect(everyone).not.toBeChecked();
  await expect(deeBox).toBeChecked();
});
