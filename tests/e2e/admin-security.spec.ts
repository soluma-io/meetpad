import { expect, test } from "./fixtures";
import { expectAccessible, expectTopBar, guardBrowserErrors, pickOption, queryValue, saveFromFooter, signUpAs, waitForHydration } from "./helpers";

/**
 * Settings > Audit log (ADM-010): an admin finds their own sign-in and filters the log by action,
 * and an app they rename shows as changed; a member never reaches the page, and the old
 * Administration > Security address leads here.
 */
guardBrowserErrors();

test("an admin sees their own sign-in in the audit log and filters it by action", async ({ page }) => {
  const email = await signUpAs(page, "admin", "Audit Ada", "audit-admin");
  await page.goto("/settings");
  await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Audit log" }).click();
  await expect(page).toHaveURL(/\/settings\/audit-log$/);
  await expectTopBar(page, "Audit log");

  const log = page.getByRole("table", { name: "Audit log" });
  const mine = log.getByRole("row").filter({ hasText: email });
  // The sign-in after the email check, recorded with the person who signed in.
  await expect(mine.filter({ hasText: "Signed in" }).first()).toBeVisible();
  await expectAccessible(page);

  await pickOption(page, page.getByRole("combobox", { name: "Action" }), "Signed in");
  await expect(page).toHaveURL(/action=auth\.sign_in(&|$)/);
  const rows = log.getByRole("row");
  await expect(rows.filter({ hasText: email }).first()).toBeVisible();
  // Only sign-ins are left (the first row is the header).
  const actions = await log.locator("[role=row] [role=cell]:nth-child(2)").allTextContents();
  expect(actions.length).toBeGreaterThan(0);
  expect(new Set(actions)).toEqual(new Set(["Signed in"]));

  // A group with nothing in it yet for this filter: the empty state.
  await pickOption(page, page.getByRole("combobox", { name: "Action" }), "All delegation events");
  await expect(page).toHaveURL(/action=delegation\.\*/);
  // Other specs on this server may have recorded delegation events; this admin has none.
  await page.goto(`/settings/audit-log?action=delegation.*&q=${encodeURIComponent(email)}`);
  await expect(page.getByText("No events match these filters.")).toBeVisible();
  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect(page).toHaveURL(/\/settings\/audit-log$/);

  // The address it had before it moved into Settings.
  await page.goto("/admin/security");
  await expect(page).toHaveURL(/\/settings\/audit-log$/);
});

test("an admin renames an app and changes its scopes on its page, and the log shows the change", async ({ page, browser }) => {
  await signUpAs(page, "admin", "Apps Ada", "audit-apps");
  const stamp = Date.now().toString(36);
  const before = `Relay ${stamp}`;
  const after = `Mail Relay ${stamp}`;

  await page.goto("/settings/integrations/apps/new");
  await waitForHydration(page);
  await page.getByLabel("App name").fill(before);
  await page.getByRole("checkbox", { name: /profile:read/ }).check();
  await page.getByRole("button", { name: "Install", exact: true }).click();
  await page.getByRole("link", { name: "Done" }).click();
  await expect(page).toHaveURL(/\/settings\/integrations\/apps\/[^/]+$/);
  await waitForHydration(page);

  // Saved from the footer like every item's page: nothing goes until Save; Cancel goes back to the apps.
  const footer = page.locator("[data-shell=save-footer]");
  await expect(footer.getByRole("button", { name: /^Save/ })).toBeDisabled();
  await expect(footer.getByRole("link", { name: "Cancel" })).toHaveAttribute("href", "/settings/integrations?tab=apps");
  await page.getByLabel("App name").fill(after);
  await expect(footer).toContainText("Unsaved changes");
  await saveFromFooter(page);
  await expectTopBar(page, "Integrations", [after]);
  await page.getByRole("checkbox", { name: /bookings:read/ }).check();
  await saveFromFooter(page);
  await page.getByRole("checkbox", { name: /profile:read/ }).uncheck();
  await saveFromFooter(page);
  // The last scope stays.
  await page.getByRole("checkbox", { name: /bookings:read/ }).click();
  await expect(page.getByText("Keep at least one scope ticked.")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /bookings:read/ })).toBeChecked();

  await page.reload();
  await expect(page.getByLabel("App name")).toHaveValue(after);
  await expect(page.getByRole("checkbox", { name: /bookings:read/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /profile:read/ })).not.toBeChecked();

  await page.goto(`/settings/audit-log?q=${encodeURIComponent(after)}`);
  const rows = page.getByRole("table", { name: "Audit log" }).getByRole("row").filter({ hasText: after });
  // The rename and the two scope changes; the refused untick is not one.
  await expect(rows.filter({ hasText: "App changed" })).toHaveCount(3);

  // The app's page names it in its title for the admin, and tells a member nothing, not even there.
  const appPath = `/settings/integrations/apps/${await queryValue<string>(`SELECT id FROM "app" WHERE name = $1`, [after])}`;
  await page.goto(appPath);
  await expect(page).toHaveTitle(new RegExp(after));
  const context = await browser.newContext();
  const member = await context.newPage();
  await signUpAs(member, "user", "Member Mona", "audit-app-member");
  const answer = await member.request.get(appPath, { maxRedirects: 0 });
  expect(answer.status()).toBeLessThan(400);
  expect(await answer.text()).not.toContain(after);
  await context.close();
});

test("members can't open Settings > Audit log", async ({ page }) => {
  await signUpAs(page, "user", "Member Max", "audit-member");
  await page.goto("/settings");
  await expect(page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Audit log" })).toHaveCount(0);
  await page.goto("/settings/audit-log");
  await expect(page).toHaveURL(/\/home$/);
  const res = await page.request.get("/api/admin/audit-log");
  expect(res.status()).toBe(403);
});
