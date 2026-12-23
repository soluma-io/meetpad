import { type Browser, expect, type Page, type Request, test } from "./fixtures";
import { expectAccessible, expectTopBar, guardBrowserErrors, pickOption, queryValue, signUpAs, waitForHydration } from "./helpers";

/**
 * Impersonation (ADM-016, ADR-0022): a member opts in under Settings > Security, an admin signs in
 * as them from the member's page (view only), sees the banner, finds every setting off with its
 * reason, a change sent anyway is refused, and Stop returns the admin to their own session. With
 * changes allowed only how the member signs in stays off. Runs in order.
 */
test.describe.configure({ mode: "serial" });
guardBrowserErrors();

let admin: Page;
let member: Page;
let memberEmail: string;
let memberId: string;
/** The member's own change of their consent, as their browser sent it. */
let consentRequest: Request;
const MEMBER = `Member Mo ${Date.now() % 100000}`;

async function freshPage(browser: Browser): Promise<Page> {
  return (await browser.newContext()).newPage();
}

const consentOf = () => queryValue<string>(`SELECT impersonation_consent FROM "user" WHERE id = $1`, [memberId]);

test("a member lets admins view their account", async ({ browser }) => {
  member = await freshPage(browser);
  memberEmail = await signUpAs(member, "user", MEMBER, "imp-member");
  memberId = (await queryValue<string>(`SELECT id FROM "user" WHERE email = $1`, [memberEmail])) ?? "";
  await member.goto("/settings/security");
  await expect(member.getByRole("heading", { name: "Let admins sign in as you to help" })).toBeVisible();
  await expect(member.getByText("No administrator has signed in as you.")).toBeVisible();
  const sent = member.waitForRequest((request) => request.method() === "POST" && Boolean(request.headers()["next-action"]));
  await pickOption(member, member.getByRole("combobox", { name: "Admin access" }), "View only");
  consentRequest = await sent;
  await expect.poll(consentOf).toBe("read");
});

test("an admin signs in as the member, view only, and sees the banner", async ({ browser }) => {
  admin = await freshPage(browser);
  await signUpAs(admin, "admin", "Admin Ada", "imp-admin");
  await admin.goto(`/settings/users/${memberId}`);
  await waitForHydration(admin);
  await admin.locator("[data-shell=top-bar]").getByRole("button", { name: "More actions" }).click();
  await admin.getByRole("menuitem", { name: `Sign in as ${MEMBER}` }).click();
  const dialog = admin.getByRole("dialog");
  await expect(dialog.getByRole("radio", { name: "View only" })).toBeChecked();
  // The member allowed viewing only: no choice to allow changes.
  await expect(dialog.getByRole("radio", { name: "Allow changes" })).toHaveCount(0);
  await dialog.getByLabel("Reason").fill("Checking why bookings fail");
  await dialog.getByRole("button", { name: `Sign in as ${MEMBER}` }).click();
  await expect(admin).toHaveURL(/\/home$/);
  await expect(admin.getByText(new RegExp(`You’re signed in as ${MEMBER} \\(View only\\)\\. Ends at`))).toBeVisible();
});

test("while viewing only, every setting is off and says why", async () => {
  const look = `${MEMBER} allowed administrators to look, not to change.`;
  await admin.goto("/settings");
  await waitForHydration(admin);
  await expect(admin.getByText(look)).toHaveCount(1);
  for (const field of [
    admin.getByLabel("Name", { exact: true }),
    admin.getByLabel("Username"),
    admin.getByRole("switch", { name: "Allow group bookings with you" }),
  ]) {
    await expect(field).toBeDisabled();
    await expect(field).toHaveAccessibleDescription(new RegExp(look));
  }
  const remove = admin.getByRole("button", { name: "Delete account" });
  await expect(remove).toBeDisabled();
  await expect(remove).toHaveAccessibleDescription(`Only ${MEMBER} can change this.`);
  await expectAccessible(admin);
  await admin.evaluate(() => document.documentElement.classList.add("dark"));
  await expectAccessible(admin);

  await admin.goto("/settings/preferences");
  for (const field of [admin.getByRole("combobox", { name: "Language" }), admin.getByLabel("Time zone"), admin.getByRole("radio", { name: "Dark", exact: true })]) {
    await expect(field).toBeDisabled();
    await expect(field).toHaveAccessibleDescription(new RegExp(look));
  }
  await admin.goto("/settings/security");
  for (const control of [admin.getByRole("button", { name: "Set up two-factor" }), admin.getByRole("combobox", { name: "Admin access" })]) {
    await expect(control).toBeDisabled();
    await expect(control).toHaveAccessibleDescription(`Only ${MEMBER} can change this.`);
  }

  // Availability's two forms that save as they change.
  for (const { href, field } of [
    { href: "/availability/time-off", field: admin.getByLabel("Country") },
    { href: "/availability/limits", field: admin.getByRole("group", { name: "Bookings", exact: true }).getByLabel("Per day") },
  ]) {
    await admin.goto(href);
    await waitForHydration(admin);
    await expect(admin.getByText(look), href).toHaveCount(1);
    await expect(field, href).toBeDisabled();
    await expect(field, href).toHaveAccessibleDescription(look);
    await expectAccessible(admin);
  }
});

test("a change sent anyway is refused by the server while viewing only", async () => {
  await admin.goto("/settings");
  await waitForHydration(admin);
  // The field as a page from before would have it: working. The server is what says no.
  const name = admin.getByLabel("Name", { exact: true });
  await name.evaluate((el) => el.removeAttribute("disabled"));
  await name.fill("Changed by admin");
  await expect(admin).toHaveURL(/impersonation=read-only/);
  await expect(admin.getByRole("alert").filter({ hasText: `You’re viewing as ${MEMBER}; changes are off.` })).toBeVisible();
  expect(await queryValue<string>(`SELECT name FROM "user" WHERE id = $1`, [memberId])).toBe(MEMBER);

  // Account security is off limits too: the member's own request to change the consent, sent from here.
  const headers = consentRequest.headers();
  const answer = await admin.request.post(new URL("/settings/security", admin.url()).href, {
    headers: {
      ...Object.fromEntries(["accept", "content-type", "next-action", "next-router-state-tree"].map((h) => [h, headers[h]])),
      // As a page of the app sends it: without it the cross-site check answers before the action does.
      origin: new URL(admin.url()).origin,
    },
    data: consentRequest.postData()!.replace('"read"', '"write"'),
    maxRedirects: 0,
  });
  expect(answer.headers()["x-action-redirect"]).toContain("impersonation=account");
  expect(await consentOf()).toBe("read");
});

test("Stop returns the admin to their own session, and the member sees who signed in", async () => {
  await admin.getByRole("button", { name: "Stop" }).click();
  await expect(admin).toHaveURL(new RegExp(`/settings/users/${memberId}$`));
  await expect(admin.getByText(/You’re signed in as/)).toHaveCount(0);
  await expectTopBar(admin, "Users", [MEMBER]);
  await member.goto("/settings/security");
  await expect(member.getByText(/Admin Ada .*view only/)).toBeVisible();
  await expect(member.getByText("Reason: Checking why bookings fail")).toBeVisible();
});

test("with changes allowed, only how the member signs in stays off", async () => {
  await pickOption(member, member.getByRole("combobox", { name: "Admin access" }), "View and make changes");
  await expect.poll(consentOf).toBe("write");
  await admin.goto(`/settings/users/${memberId}`);
  await waitForHydration(admin);
  await admin.locator("[data-shell=top-bar]").getByRole("button", { name: "More actions" }).click();
  await admin.getByRole("menuitem", { name: `Sign in as ${MEMBER}` }).click();
  const dialog = admin.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Allow changes" }).check();
  await dialog.getByLabel("Reason").fill("Fixing the time zone");
  await dialog.getByRole("button", { name: `Sign in as ${MEMBER}` }).click();
  await expect(admin).toHaveURL(/\/home$/);
  await admin.goto("/settings");
  await waitForHydration(admin);
  await expect(admin.getByLabel("Name", { exact: true })).toBeEnabled();
  await expect(admin.getByText("allowed administrators to look")).toHaveCount(0);
  await expect(admin.getByRole("button", { name: "Delete account" })).toBeDisabled();
  await admin.goto("/settings/security");
  await expect(admin.getByRole("button", { name: "Set up two-factor" })).toBeDisabled();
  await expect(admin.getByRole("combobox", { name: "Admin access" })).toBeDisabled();
  await admin.getByRole("button", { name: "Stop" }).click();
  await expect(admin).toHaveURL(new RegExp(`/settings/users/${memberId}$`));
});
