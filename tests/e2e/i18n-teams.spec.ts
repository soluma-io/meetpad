import { expect, test } from "./fixtures";
import { signUpAs, waitForHydration } from "./helpers";
import { de, expectNoEnglish, makeGerman } from "./i18n";
import { uniqueEmail } from "./mailpit";

test.describe.configure({ timeout: 150_000 });

test("a German admin sees Administration > Teams, a team's page and its tabs in German", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const email = await signUpAs(page, "admin", "Erika Mustermann", "i18nteams");
  await makeGerman(email);
  const stamp = Date.now().toString(36);
  const teamName = `Muster ${stamp}`;
  const teamSlug = `muster-${stamp}`;
  const invitee = uniqueEmail("einladung");
  const fixtures = [teamName, teamSlug, "Erika Mustermann", email, invitee, "localhost", "Europe Berlin", "Europe/Berlin", "/team/"];
  const namespaces = ["teams", "teamMembers", "adminTeams", "shell", "ui", "common"] as const;
  const bar = page.locator('[data-shell="top-bar"]');

  // Administration > Teams, and its New team sheet.
  await page.goto("/admin/teams");
  await expect(bar.getByRole("heading", { level: 1 })).toHaveText(de("adminTeams", "title"));
  await expect(page.getByText(de("adminTeams", "list.description"))).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);
  await page.goto("/admin/teams?sheet=new");
  await waitForHydration(page);
  const sheet = page.locator("[data-shell=sheet]");
  await expect(sheet.getByText(de("adminTeams", "sheet.intro"))).toBeVisible();
  await expect(sheet.getByRole("button", { name: new RegExp(`^${de("adminTeams", "sheet.create")}`) })).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);
  await sheet.getByLabel(de("adminTeams", "sheet.name"), { exact: true }).fill(teamName);
  await sheet.getByRole("button", { name: new RegExp(`^${de("adminTeams", "sheet.create")}`) }).click();
  await expect(page).toHaveURL(/\/teams\/[^/?]+$/, { timeout: 30_000 });
  const teamPath = new URL(page.url()).pathname;

  // The team page: path, tabs and the line for an admin who is not in the team.
  await expect(bar).toContainText(de("shell", "nav.teams"));
  await expect(page.getByText(de("teams", "types.empty"))).toBeVisible();
  await expect(page.getByText(de("teams", "page.notInTeam"))).toBeVisible();
  const tabs = page.getByRole("navigation", { name: teamName });
  await expect(tabs.getByRole("link", { name: new RegExp(`^${de("teams", "page.tabs.eventTypes")}`) })).toHaveAttribute("aria-current", "page");
  await expect(tabs.getByRole("link", { name: new RegExp(`^${de("teams", "page.tabs.members")}`) })).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);
  await page.getByRole("button", { name: de("teams", "page.addMe") }).click();
  await expect(page.getByText(de("teams", "page.notInTeam"))).toHaveCount(0);

  // Members, and an invitation by email.
  await page.goto(`${teamPath}?tab=members`);
  await expect(page.getByRole("table", { name: de("teamMembers", "tab.tableLabel") })).toContainText("Erika Mustermann");
  await expect(page.getByText(de("teamMembers", "tab.you"))).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);
  // "+ Member" is the top bar's one action; Invite is in its ⋮.
  await expect(bar.locator("[data-primary-action]")).toHaveText(de("teamMembers", "tab.add"));
  await bar.getByRole("button", { name: de("common", "moreActions"), exact: true }).click();
  await page.getByRole("menuitem", { name: de("teamMembers", "tab.invite") }).click();
  await waitForHydration(page);
  await expect(sheet.getByText(de("teamMembers", "invite.asMember"))).toBeVisible();
  await sheet.getByLabel(de("teamMembers", "invite.emailField")).fill(invitee);
  await sheet.getByRole("button", { name: new RegExp(`^${de("teamMembers", "invite.send")}`) }).click();
  await expect(sheet.getByText(de("teams", "server.invitationSent").replace("{email}", invitee))).toBeVisible({ timeout: 30_000 });
  await page.goto(`${teamPath}?tab=members`);
  await expect(page.getByRole("table", { name: de("teamMembers", "pending.tableLabel") })).toContainText(invitee);
  await expectNoEnglish(page, [...namespaces], fixtures);

  // Availability, on request: the team's schedules, then the members' availability.
  await page.goto(`${teamPath}?tab=availability`);
  await expect(page.getByRole("heading", { name: "Zeitpläne", exact: true })).toBeVisible();
  await expect(page.getByText(de("teamSchedules", "list.empty"))).toBeVisible();
  await expect(page.getByRole("heading", { name: "Verfügbarkeit der Mitglieder", exact: true })).toBeVisible();
  await expect(page.getByRole("table", { name: de("teams", "availability.aria") })).toBeVisible();
  await expect(page.getByRole("rowheader", { name: /Erika Mustermann/ })).toBeVisible();
  await expect(page.getByText(de("teams", "availability.workingHours"), { exact: true })).toBeVisible();
  await expectNoEnglish(page, [...namespaces, "teamSchedules"], fixtures);

  // Settings, with the member attributes, and the Danger zone's confirm.
  await page.goto(`${teamPath}?tab=settings`);
  await expect(page.getByLabel(de("teams", "settings.teamName"), { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Attribute der Mitglieder", exact: true })).toBeVisible();
  await expect(page.getByText(de("attributes", "tab.empty"))).toBeVisible();
  await expect(page.getByRole("link", { name: de("teams", "settings.webhooksLink") })).toBeVisible();
  await expectNoEnglish(page, [...namespaces, "attributes"], fixtures);
  await page.getByRole("button", { name: de("teams", "settings.delete") }).click();
  const remove = page.getByRole("alertdialog");
  await expect(remove.getByRole("heading", { name: de("teams", "settings.deleteTitle").replace("{name}", teamName) })).toBeVisible();
  await expect(remove.getByText(de("teams", "settings.deleteBody"))).toBeVisible();
  await page.keyboard.press("Escape");

  // A new round-robin team event type opens on its hosts.
  await page.goto(`${teamPath}/event-types/new?type=round_robin`);
  await expect(bar).toContainText(de("teams", "meta.newEventType"));
  await page.getByLabel(de("eventTypes", "basics.title"), { exact: true }).fill("Erstgespräch");
  await page.locator("[data-shell=save-footer]").getByRole("button", { name: de("eventTypes", "editor.save") }).click();
  const hosts = page.locator('[data-shell="main"]');
  await expect(hosts.getByRole("heading", { name: de("teams", "hosts.title"), exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(hosts.getByText(de("teams", "hosts.none"))).toBeVisible();
  await hosts.getByLabel("Erika Mustermann").check();
  await expect(hosts.getByLabel(de("teams", "hosts.priorityFor").replace("{name}", "Erika Mustermann"))).toBeVisible();
  await page.locator("[data-shell=save-footer]").getByRole("button", { name: de("eventTypes", "editor.save") }).click();
  await expect(page.getByText(de("teams", "server.hostsSaved"))).toBeVisible({ timeout: 30_000 });
  await expectNoEnglish(page, [...namespaces, "eventTypes"], [...fixtures, "Erstgespräch", "erstgespraech"]);
  await page.goto(teamPath);
  const types = page.getByRole("region", { name: de("teams", "types.aria") });
  await expect(types.getByRole("link", { name: "Erstgespräch" })).toBeVisible();
  await expect(types.getByText("1 Gastgeber")).toBeVisible();
  await expectNoEnglish(page, [...namespaces], [...fixtures, "Erstgespräch", "/erstgespraech"]);
});

test("?lang=en shows Administration > Teams in English for a German admin", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const email = await signUpAs(page, "admin", "Greta Gast", "i18nteamlang");
  await makeGerman(email);
  await page.goto("/admin/teams?lang=en");
  await expect(page.getByText("Every team on this server.", { exact: false })).toBeVisible();
});
