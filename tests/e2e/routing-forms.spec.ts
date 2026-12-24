import { expect, test } from "./fixtures";
import {
  addMemberAsAdmin,
  configureProfile,
  createEventType,
  createTeamAsAdmin,
  execSql,
  expectAccessible,
  firstSlotButton,
  guardBrowserErrors,
  pickFirstAvailableDay,
  queryValue,
  pickOption,
  signUpAs,
  signUpVerified,
  waitForHydration,
} from "./helpers";
import { uniqueEmail } from "./mailpit";

/**
 * Routing forms end to end (RTE-001…006): build a form with a rule and a fallback, route a
 * visitor to a prefilled booking page and book (the response is linked to the booking), show the
 * fallback message, route headlessly from URL parameters, and export responses as CSV.
 */

guardBrowserErrors();

test("routing form: rule to a prefilled booking page, fallback message, headless and CSV", async ({ page, browser }) => {
  test.setTimeout(90_000);
  await signUpVerified(page, "Rita Router", "router");
  const username = `rita${Date.now().toString(36)}`;
  await configureProfile(page, username, "UTC");
  await createEventType(page, "Sales demo", { minNotice: "0" });
  await page.getByRole("link", { name: "Sales demo", exact: true }).click();
  await page.getByRole("navigation", { name: "Event type settings" }).getByRole("link", { name: "Booking form" }).click();
  await page.getByRole("button", { name: "Add question" }).click();
  await page.getByLabel("Question", { exact: true }).fill("Company");
  await page.getByLabel("Identifier").fill("company");
  await page.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Event type saved.")).toBeVisible();

  // Builder (RTE-001/002/003)
  await page.goto("/routing-forms/new");
  await page.getByLabel("Name", { exact: true }).fill("Qualify");
  await pickOption(page, page.locator("#newFieldType"), "Text");
  await page.getByRole("button", { name: "Add question" }).click();
  // Each question's fields carry visible labels, not placeholders alone.
  await expect(page.locator("label[for=f-label-0]")).toHaveText("Question 1");
  await expect(page.locator("label[for=f-key-0]")).toHaveText("Identifier");
  await page.locator("#f-label-0").fill("Company");
  await page.locator("#f-key-0").fill("company");
  await page.getByRole("button", { name: "Add rule" }).click();
  await pickOption(page, page.locator("#rule-0-c0-field"), "Company");
  await pickOption(page, page.locator("#rule-0-c0-op"), "contains");
  await page.locator("#rule-0-c0-value").fill("acme");
  await pickOption(page, page.locator("#rule-0-action-event"), "Sales demo (/sales-demo)");
  await pickOption(page, page.locator("#fallback-kind"), "A custom message");
  await page.locator("#fallback-message").fill("Thanks! We will email you.");
  await page.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/routing-forms\/(?!new$)[^/]+$/);
  const formId = new URL(page.url()).pathname.split("/").at(-1)!;
  await expectAccessible(page);

  // A matching visitor lands on the prefilled booking page and books (RTE-004).
  const visitor = await (await browser.newContext({ timezoneId: "UTC" })).newPage();
  await visitor.goto(`/forms/${formId}`);
  await expectAccessible(visitor);
  await visitor.getByLabel("Company").fill("ACME Corp");
  await visitor.getByRole("button", { name: "Continue" }).click();
  await expect(visitor).toHaveURL(new RegExp(`/${username}/sales-demo\\?.*routing=`));
  await pickFirstAvailableDay(visitor);
  await (await firstSlotButton(visitor)).click();
  await expect(visitor.getByLabel("Company")).toHaveValue("ACME Corp");
  const email = uniqueEmail("routed");
  await visitor.getByLabel("Your name").fill("Routed Visitor");
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByRole("button", { name: "Confirm booking" }).click();
  await expect(visitor.getByRole("heading", { name: "You are scheduled" })).toBeVisible();
  const linked = await queryValue<string>(
    `SELECT b.routing_form_response_id FROM booking b JOIN attendee a ON a.booking_id = b.id WHERE a.email = $1`,
    [email],
  );
  expect(linked).toBeTruthy();

  // Fallback (RTE-003)
  await visitor.goto(`/forms/${formId}`);
  await visitor.getByLabel("Company").fill("Globex");
  await visitor.getByRole("button", { name: "Continue" }).click();
  await expect(visitor.getByText("Thanks! We will email you.")).toBeVisible();

  // The page and its embed send the submitter's zone and language with the answers (RTE-005), for
  // the texts a workflow sends them; nobody is asked for them.
  const abroad = await (await browser.newContext({ timezoneId: "Asia/Tokyo", locale: "en-GB" })).newPage();
  for (const [path, company] of [[`/forms/${formId}`, "Zone page"], [`/forms/${formId}?embed=1`, "Zone embed"]]) {
    await abroad.goto(path);
    await waitForHydration(abroad);
    await abroad.getByLabel("Company").fill(company);
    await abroad.getByRole("button", { name: "Continue" }).click();
    await expect(abroad.getByText("Thanks! We will email you.")).toBeVisible();
    expect(await queryValue<string>(`SELECT time_zone || ' ' || locale FROM routing_form_response WHERE answers->>'company' = $1`, [company])).toBe("Asia/Tokyo en-GB");
  }
  await abroad.context().close();

  // Headless routing (RTE-006)
  await visitor.goto(`/forms/${formId}/route?company=acme%20inc`);
  await expect(visitor).toHaveURL(new RegExp(`/${username}/sales-demo\\?`));

  // Responses tab and CSV (RTE-005): the old responses address lands on the tab.
  await page.goto(`/routing-forms/${formId}/responses`);
  await expect(page).toHaveURL(new RegExp(`/routing-forms/${formId}\\?tab=responses`));
  await expect(page.getByText("ACME Corp")).toBeVisible();
  await expect(page.getByText("Globex")).toBeVisible();
  await expect(page.getByText("Rule 1").first()).toBeVisible();
  // Times are written in the reader's zone and clock, like the app's other lists (not UTC).
  await execSql(`UPDATE "user" SET time_zone = 'Asia/Tokyo', time_format = 24 WHERE username = $1`, [username]);
  await page.reload();
  const acmeAt = new Date((await queryValue<Date>(`SELECT created_at FROM routing_form_response WHERE answers->>'company' = 'ACME Corp'`, []))!);
  const tokyo = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tokyo", hour12: false }).format(acmeAt);
  await expect(page.locator(`time[datetime="${acmeAt.toISOString()}"]`)).toHaveText(tokyo);
  await expect(page.getByText(/ UTC$/)).toHaveCount(0);
  await execSql(`UPDATE "user" SET time_zone = 'UTC' WHERE username = $1`, [username]);
  await expectAccessible(page);
  const csv = await page.request.get(`/api/routing-forms/${formId}/responses`);
  expect(csv.headers()["content-type"]).toContain("text/csv");
  const body = await csv.text();
  expect(body).toContain("ACME Corp");
  expect(body).toContain("fallback");

  // The form page: the top bar names Routing forms with the form in its path, tabs carry counts, Share offers the three ways to use it.
  const bar = page.locator("[data-shell=top-bar]");
  await expect(bar.locator("h1")).toHaveText("Routing forms");
  await expect(bar.locator('[data-icon="routing-forms"]')).toBeVisible();
  await expect(bar).toContainText("Qualify");
  await expect(page.getByRole("link", { name: /^Questions 1$/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Rules 1$/ })).toBeVisible();
  await page.getByRole("link", { name: /^Rules/ }).click();
  await expect(page.locator("#rule-0-c0-value")).toHaveValue("acme");
  await page.getByRole("link", { name: "Share" }).click();
  await expect(page.getByText(`/forms/${formId}/route?company=value`)).toBeVisible();
  await page.getByRole("link", { name: "Get code" }).click();
  await expect(page).toHaveURL(/embed=form/);
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/embed=/);
  await expectAccessible(page);

  // The ⋮: Download CSV, Accepting responses (closes the public form), Delete form.
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Download CSV" })).toBeVisible();
  await page.getByRole("menuitemcheckbox", { name: "Accepting responses" }).click();
  await expect(page.locator("[data-shell=top-bar]")).toContainText("Not accepting");
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete form" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete form" }).click();
  await expect(page).toHaveURL(/\/routing-forms$/);
  await visitor.context().close();
});

test("a team's routing form opens under its team, for its manager", async ({ browser }) => {
  test.setTimeout(90_000);
  const stamp = Date.now().toString(36);
  const manager = await (await browser.newContext()).newPage();
  const managerEmail = await signUpAs(manager, "user", "Mara Manager", "teamforms");
  const admin = await (await browser.newContext()).newPage();
  await signUpAs(admin, "admin", "Adam Admin", "teamformsadmin");
  const teamId = await createTeamAsAdmin(admin, `Forms ${stamp}`);
  await addMemberAsAdmin(admin, teamId, managerEmail, { manager: true });

  // The team page's Routing forms tab: "+ Form" opens a new form under the team.
  await manager.goto(`/teams/${teamId}?tab=routing-forms`);
  await manager.locator("[data-shell=top-bar]").getByRole("link", { name: "Form", exact: true }).click();
  await expect(manager).toHaveURL(`/teams/${teamId}/routing-forms/new`);
  await waitForHydration(manager);
  await manager.getByLabel("Name", { exact: true }).fill("Team intake");
  await pickOption(manager, manager.locator("#newFieldType"), "Text");
  await manager.getByRole("button", { name: "Add question" }).click();
  await manager.locator("#f-label-0").fill("Topic");
  await manager.locator("#f-key-0").fill("topic");
  await pickOption(manager, manager.locator("#fallback-kind"), "A custom message");
  await manager.locator("#fallback-message").fill("The team will reply.");
  await manager.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" }).click();
  await expect(manager).toHaveURL(new RegExp(`/teams/${teamId}/routing-forms/(?!new$)[^/]+$`));
  const formId = new URL(manager.url()).pathname.split("/").at(-1)!;
  expect(await queryValue<string>("SELECT team_id FROM routing_form WHERE id = $1", [formId])).toBe(teamId);
  // The path leads back to the team's Routing forms tab.
  await expect(manager.getByRole("main").getByRole("link", { name: `Forms ${stamp}` })).toHaveAttribute("href", `/teams/${teamId}?tab=routing-forms`);

  // Its tabs stay under the team; the personal address does not show it.
  await manager.getByRole("link", { name: /^Responses/ }).first().click();
  await expect(manager).toHaveURL(new RegExp(`/teams/${teamId}/routing-forms/${formId}\\?tab=responses`));
  expect((await manager.goto(`/routing-forms/${formId}`))?.status()).toBe(404);
  await manager.goto(`/teams/${teamId}?tab=routing-forms`);
  await expect(manager.getByRole("link", { name: "Team intake" })).toHaveAttribute("href", `/teams/${teamId}/routing-forms/${formId}`);

  // The public form works like a personal one.
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(`/forms/${formId}`);
  await visitor.getByLabel("Topic").fill("Pricing");
  await visitor.getByRole("button", { name: "Continue" }).click();
  await expect(visitor.getByText("The team will reply.")).toBeVisible();
});
