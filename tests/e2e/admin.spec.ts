import { type Browser, expect, type Page, test } from "./fixtures";
import { configureProfile, createEventType, execSql, expectAccessible, expectSaved, expectTopBar, guardBrowserErrors, pickOption, signUpVerified, waitForHydration } from "./helpers";
import { uniqueEmail, waitForEmail, waitForEmailLink } from "./mailpit";

/**
 * Instance administration (ADM-009, ADM-011), as an admin and as everyone else: Settings' Organization
 * sections, Users (the accounts list and invitations; each account has its own page), Access
 * (sign-ups, sign-in options, required two-factor), General (defaults) and Branding (Identity, Theme,
 * Emails, Pages). They save each change by itself and show a refusal at its field. The old
 * /admin addresses redirect. Runs in order; the last test (and afterAll, as a backstop) puts the
 * instance back to its defaults for the other specs.
 */
test.describe.configure({ mode: "serial" });
guardBrowserErrors();

const APP_NAME = `Acme Meet ${Date.now()}`;
// 1×1 transparent PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const PICTURE = `data:image/png;base64,${PNG.toString("base64")}`;

let admin: Page;
let memberEmail: string;
let member: Page;
let adminEmail: string;

async function freshPage(browser: Browser): Promise<Page> {
  return (await browser.newContext()).newPage();
}

const save = expectSaved;

test.afterAll(async () => {
  await execSql("DELETE FROM organization_settings");
  await execSql("DELETE FROM instance_asset");
});

test("members can't reach the admin area", async ({ browser }) => {
  member = await freshPage(browser);
  memberEmail = await signUpVerified(member, "Member Mo", "member");
  // On an empty database the first account becomes the administrator: make sure this one is a member.
  await execSql(`UPDATE "user" SET role = 'user' WHERE email = $1`, [memberEmail]);
  await member.reload();
  await expect(member.getByRole("link", { name: "Branding" })).toHaveCount(0);
  for (const path of ["/settings/branding", "/settings/users", "/settings/users/anyone", "/settings/access", "/settings/general", "/admin/users"]) {
    await member.goto(path);
    await expect(member).toHaveURL(/\/home$/);
  }
});

test("Settings holds the Organization sections for an admin: Integrations, General, Users, Access, Branding", async ({ browser }) => {
  admin = await freshPage(browser);
  adminEmail = await signUpVerified(admin, "Admin Ada", "admin");
  await execSql(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [adminEmail]);
  await admin.reload();
  const panel = admin.locator("[data-shell=panel]");
  await expect(panel.getByRole("link", { name: "Users", exact: true })).toHaveCount(0);
  await panel.getByRole("link", { name: "Settings" }).click();
  const sections = admin.getByRole("navigation", { name: "Settings" });
  await sections.getByRole("link", { name: "Users" }).click();
  await expect(admin).toHaveURL(/\/settings\/users$/);
  const bar = admin.locator("[data-shell=top-bar]");
  await expectTopBar(admin, "Users");
  await expect(bar.getByRole("link", { name: /Invite/ })).toBeVisible();
  // The account counts sit on the list's quick filters.
  const chips = admin.getByRole("navigation", { name: "Quick filters" });
  await expect(chips.getByRole("link", { name: /^All \d+$/ })).toBeVisible();
  await expect(chips.getByRole("link", { name: /^Admins \d+$/ })).toBeVisible();
  await expect(chips.getByRole("link", { name: /^Disabled \d+$/ })).toBeVisible();
  await expectAccessible(admin);
  // Access: requiring two-factor is off until an administrator turns it on.
  await sections.getByRole("link", { name: "Access" }).click();
  await expect(admin).toHaveURL(/\/settings\/access$/);
  await expect(admin.getByRole("switch", { name: "Require two-factor" })).not.toBeChecked();
  await expectAccessible(admin);

  await sections.getByRole("link", { name: "Branding" }).click();
  await expect(bar.locator("h1")).toHaveText("Branding");
  await expect(admin.getByRole("navigation", { name: "Branding" }).getByRole("link")).toHaveText(["Identity", "Theme", "Emails", "Pages"]);
});

test("the old addresses go to the new homes of their parts", async () => {
  for (const [from, to] of [
    ["/admin", /\/settings\/users$/],
    ["/admin/users", /\/settings\/users$/],
    ["/admin/teams", /\/teams$/],
    ["/admin/theme", /\/settings\/branding\?tab=theme$/],
    ["/admin/emails", /\/settings\/branding\?tab=emails$/],
    ["/admin/users?tab=security", /\/settings\/access(\?tab=security)?$/],
    ["/admin/integrations?tab=apps", /\/settings\/integrations\?tab=apps$/],
    ["/admin/platform", /\/settings\/access$/],
  ] as const) {
    await admin.goto(from);
    await expect(admin, from).toHaveURL(to);
  }
  // Platform's sign-up settings are on Access, its defaults on General, and its home page text and
  // notice on Branding > Pages.
  await expect(admin.getByLabel("Who can create an account")).toBeVisible();
  await admin.getByRole("link", { name: "Branding, Pages" }).click();
  await expect(admin).toHaveURL(/\/settings\/branding\?tab=pages$/);
  await expect(admin.getByLabel("Landing page headline")).toBeVisible();
  await expect(admin.getByLabel("Sign-in notice")).toBeVisible();
  await admin.goto("/settings/general");
  await expect(admin.getByLabel("Default language")).toBeVisible();
  await expect(admin.getByLabel("Time zone")).toBeVisible();
});

test("branding renames the app and controls the footer (ADM-011)", async ({ browser }) => {
  await admin.goto("/settings/branding");
  await waitForHydration(admin);
  await expectAccessible(admin);
  // Branding on the left, no Save button.
  await expectTopBar(admin, "Branding");
  await expect(admin.getByRole("button", { name: /^Save/ })).toHaveCount(0);
  // A blank app name is refused at its field and the saved name stays.
  await admin.getByLabel("App name").fill("");
  await expect(admin.getByText("App name is required")).toBeVisible();
  await admin.getByLabel("App name").fill(APP_NAME);
  await save(admin);
  await admin.getByRole("switch", { name: /Hide “Powered by MeetPad”/ }).click();
  await save(admin);

  await admin.goto("/home");
  await expect(admin).toHaveTitle(new RegExp(`· ${APP_NAME}$`));
  await expect(admin.getByRole("link", { name: APP_NAME }).first()).toBeVisible();
  const footer = admin.locator("footer").last();
  await expect(footer).not.toContainText("Powered by");
  await expect(footer.getByRole("link", { name: "Source code (AGPL-3.0)" })).toBeVisible();

  // Hiding the source link moves it to /about, which always offers the code.
  await admin.goto("/settings/branding");
  await waitForHydration(admin);
  await admin.getByRole("switch", { name: "Hide the source code link" }).click();
  await expect(admin.getByText(/AGPL-3.0 \(section 13\)/)).toBeVisible();
  await save(admin);

  const visitor = await freshPage(browser);
  await visitor.goto("/login");
  await expect(visitor.locator("footer")).toHaveCount(0);
  await visitor.goto("/about");
  await expect(visitor.getByRole("heading", { name: APP_NAME })).toBeVisible();
  await expect(visitor.getByRole("link", { name: /^https?:\/\// })).toBeVisible();
  await visitor.context().close();
});

test("uploads a favicon served from the database (ADM-011)", async () => {
  await admin.goto("/settings/branding");
  await waitForHydration(admin);
  // Picking the file uploads it.
  await admin.locator("#asset-favicon").setInputFiles({ name: "icon.png", mimeType: "image/png", buffer: PNG });
  await expect(admin.getByRole("img", { name: "Current favicon" })).toBeVisible();

  const href = await admin.locator('link[rel="icon"]').first().getAttribute("href");
  expect(href).toMatch(/^\/api\/branding\/favicon\?v=[0-9a-f]{16}$/);
  const response = await admin.request.get(href!);
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe("image/png");
  expect(response.headers()["cache-control"]).toContain("immutable");
  expect(Buffer.from(await response.body())).toEqual(PNG);

  // A file that only claims to be an image is refused.
  await admin.locator("#asset-logo").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: Buffer.from("<html></html>") });
  await expect(admin.getByText(/Unsupported file type/)).toBeVisible();
});

test("image optimization is off: MeetPad serves its images as they are (ADM-011)", async ({ browser }) => {
  // MeetPad never uses next/image, so the framework's /_next/image endpoint has nothing to do. Asked
  // directly, signed out, it answers 404 whatever the parameters; the uploaded favicon is served as is.
  const visitor = await freshPage(browser);
  const favicon = (await admin.locator('link[rel="icon"]').first().getAttribute("href"))!;
  for (const query of [`url=${encodeURIComponent(favicon)}&w=64&q=75`, "url=%2Fapi%2Fbranding%2Ffavicon&w=64&q=75", "url=%2Fx&w=1&q=1"]) {
    const response = await visitor.request.get(`/_next/image?${query}`);
    expect(response.status(), query).toBe(404);
    expect(await response.text(), query).not.toContain("parameter");
  }
  const direct = await visitor.request.get(favicon);
  expect(direct.status()).toBe(200);
  expect(Buffer.from(await direct.body())).toEqual(PNG);
  await visitor.context().close();
});

test("an uploaded logo fits the header instead of filling it (ADM-011)", async () => {
  // A 6:1 wordmark, cropped tight like most logo files.
  const wide = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 100" width="600" height="100"><rect width="600" height="100"/></svg>');
  await admin.goto("/settings/branding");
  await waitForHydration(admin);
  await admin.locator("#asset-logo").setInputFiles({ name: "logo.svg", mimeType: "image/svg+xml", buffer: wide });
  await expect(admin.getByRole("img", { name: "Current logo" })).toBeVisible();

  await admin.goto("/home");
  const logo = admin.locator("aside a img").first();
  await expect(logo).toBeVisible();
  const box = await logo.boundingBox();
  expect(box?.width).toBeCloseTo(128, 0);
  expect(box?.height).toBeCloseTo(128 / 6, 0);

  await admin.goto("/settings/branding");
  await waitForHydration(admin);
  await admin.getByRole("button", { name: "Use the default logo", exact: true }).click();
  await expect(admin.getByRole("img", { name: "Current logo" })).toHaveCount(0);
});

test("theme colors apply everywhere and unreadable ones are refused (ADM-011)", async () => {
  await admin.goto("/settings/branding?tab=theme");
  await waitForHydration(admin);
  await expectAccessible(admin);
  await admin.getByLabel("Primary (light)", { exact: true }).fill("#f5f5f5");
  await expect(admin.getByText(/Too close to the light background/)).toBeVisible();
  await expect(admin.getByLabel("Primary (light)", { exact: true })).toHaveAttribute("aria-invalid", "true");

  await admin.getByLabel("Primary (light)", { exact: true }).fill("#1d4ed8");
  await save(admin);
  await admin.goto("/home");
  await admin.evaluate(() => {
    localStorage.setItem("theme", "light");
    document.documentElement.classList.remove("dark");
  });
  const primary = await admin.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--primary").trim());
  expect(primary).toBe("#1d4ed8");
});

test("a new default color mode leaves a person's own choice alone in the pages they have open (ADM-011)", async () => {
  await admin.goto("/settings/branding?tab=theme");
  await admin.evaluate(() => localStorage.setItem("theme", "light"));
  await admin.reload();
  await waitForHydration(admin);
  const ground = () => admin.locator("body").evaluate((body) => getComputedStyle(body).backgroundColor);
  const before = await ground();
  await pickOption(admin, admin.getByLabel("Default color mode", { exact: true }), "Dark");
  await save(admin);
  // The page has taken the new default from the server, and still has the look its reader chose.
  await expect(admin.locator("html")).toHaveAttribute("data-default-theme", "dark");
  await admin.waitForTimeout(300);
  expect(await ground()).toBe(before);
  await pickOption(admin, admin.getByLabel("Default color mode", { exact: true }), "Follow the device");
  await save(admin);
  await expect(admin.locator("html")).toHaveAttribute("data-default-theme", "system");
});

test("surfaces follow the neutral base, background and sidebar colors, embeds included (ADM-011)", async ({ browser }) => {
  const username = `ada${Date.now().toString(36)}`;
  await configureProfile(admin, username, "UTC");
  await createEventType(admin, "Theme check", { minNotice: "0" });

  await admin.goto("/settings/branding?tab=theme");
  await waitForHydration(admin);
  await admin.getByLabel("Background (dark)", { exact: true }).fill("#d4d4d8");
  await expect(admin.getByText(/Too close to the text colors/)).toBeVisible();

  await pickOption(admin, admin.getByLabel("Neutral base", { exact: true }), "Stone");
  await admin.getByLabel("Background (light)", { exact: true }).fill("#fffdf8");
  await admin.getByLabel("Background (dark)", { exact: true }).fill("#202125");
  await admin.getByLabel("Sidebar (light)", { exact: true }).fill("#f6f0e6");
  await save(admin);
  // Reloaded (and not hovering the save button): the saved surfaces, the previews and the form pass axe.
  await admin.goto("/settings/branding?tab=theme");
  await waitForHydration(admin);
  await expect(admin.getByLabel("Background (light)", { exact: true })).toHaveValue("#fffdf8");
  await expectAccessible(admin);
  // The dashboard's side panel takes the sidebar color; the page keeps the background.
  await admin.goto("/home");
  await expect(admin.locator("aside").first()).toHaveCSS("background-color", "rgb(246, 240, 230)");
  await expect(admin.locator("body")).toHaveCSS("background-color", "rgb(255, 253, 248)");
  await expectAccessible(admin);

  const PAPER = "rgb(255, 253, 248)";
  const GRAPHITE = "rgb(32, 33, 37)";
  const light = await browser.newContext({ colorScheme: "light" });
  const visitor = await light.newPage();
  await visitor.goto("/login");
  await expect(visitor.locator("body")).toHaveCSS("background-color", PAPER);
  // An embed that forces dark mode is dark inside a light page, on the instance's dark background.
  await visitor.goto(`/${username}/theme-check?embed=1&theme=dark`);
  await expect(visitor.locator("main")).toHaveCSS("background-color", GRAPHITE);
  await expect(visitor.locator("section[aria-label='Choose a date']")).toHaveAttribute("aria-busy", "false", { timeout: 15_000 });
  await expectAccessible(visitor);
  await light.close();

  const dark = await browser.newContext({ colorScheme: "dark" });
  const night = await dark.newPage();
  await night.goto(`/${username}/theme-check`);
  await expect(night.locator("body")).toHaveCSS("background-color", GRAPHITE);
  await expect(night.locator("section[aria-label='Choose a date']")).toHaveAttribute("aria-busy", "false", { timeout: 15_000 });
  await expectAccessible(night);
  await dark.close();

  // Without scripts, a dark device gets the instance's dark surfaces too, not its light ones.
  const unscripted = await browser.newContext({ colorScheme: "dark", javaScriptEnabled: false });
  const plain = await unscripted.newPage();
  await plain.goto("/login");
  await expect(plain.locator("body")).toHaveCSS("background-color", GRAPHITE);
  await unscripted.close();
});

test("emails carry the instance name and footer (ADM-011)", async ({ browser }) => {
  await admin.goto("/settings/branding");
  await waitForHydration(admin);
  // Tabs switch without a trip to the server, and each is its own address.
  await admin.getByRole("navigation", { name: "Branding" }).getByRole("link", { name: "Emails" }).click();
  await expect(admin).toHaveURL(/\/settings\/branding\?tab=emails$/);
  await expectAccessible(admin);
  // A button too light for a white email is refused at its field; the footer still saves.
  await admin.getByLabel("Button color", { exact: true }).fill("#fefefe");
  await expect(admin.getByText(/Too light for a button/)).toBeVisible();
  await admin.getByLabel("Footer text", { exact: true }).fill("Acme Inc., 1 Main Street");
  await expect(admin.locator("main form > [role=status]")).toHaveText("Not saved.");
  await admin.getByRole("button", { name: "Reset" }).click();
  await save(admin);
  await admin.reload();
  await expect(admin.getByLabel("Button color", { exact: true })).toHaveValue("");
  await expect(admin.getByLabel("Footer text", { exact: true })).toHaveValue("Acme Inc., 1 Main Street");

  const visitor = await freshPage(browser);
  const email = uniqueEmail("branded");
  await visitor.goto("/login");
  await visitor.getByRole("button", { name: /email link instead/i }).click();
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByRole("button", { name: "Email me a sign-in link" }).click();
  const message = await waitForEmail(email, /sign in/i);
  // Plain-text rendering upper-cases headings.
  expect(message.text.toLowerCase()).toContain(`sign in to ${APP_NAME}`.toLowerCase());
  expect(message.text).not.toMatch(/meetpad/i);
  expect(message.text).toContain("Acme Inc., 1 Main Street");
  await visitor.context().close();
});

test("a row opens the account's page, where an admin disables and promotes it (ADM-009)", async () => {
  // A picture and a username, which the row shows instead of initials and in a column of its own.
  const username = `mo-${Date.now().toString(36)}`;
  await execSql(`UPDATE "user" SET username = $2, image = $3 WHERE email = $1`, [memberEmail, username, PICTURE]);
  await admin.goto(`/settings/users?q=${encodeURIComponent(memberEmail)}`);
  await waitForHydration(admin);
  await expectAccessible(admin);
  const row = admin.getByTestId(`user-row-${memberEmail}`);
  await expect(row.locator(`img[src="${PICTURE}"]`)).toBeVisible();
  await expect(row.getByRole("cell").nth(1)).toHaveText(`/${username}`);
  await expect(row.getByRole("cell").nth(3)).toHaveText("Active");
  await row.getByRole("link", { name: "Open Member Mo" }).click();
  await expect(admin).toHaveURL(/\/settings\/users\/[^/?]+$/);
  await waitForHydration(admin);
  // Users / Member Mo, everything on one page: no tabs.
  const bar = admin.locator("[data-shell=top-bar]");
  await expectTopBar(admin, "Users", ["Member Mo"]);
  await expect(bar.locator("h1").getByRole("link", { name: "Users" })).toHaveAttribute("href", "/settings/users");
  await expect(admin.getByRole("navigation", { name: "Member Mo" })).toHaveCount(0);
  await expect(admin.locator("[data-shell=main]").getByText(memberEmail).first()).toBeVisible();
  await expect(admin.getByText("Member Mo hasn't set up two-factor sign-in.")).toBeVisible();
  await expect(admin.getByText(/Last active /)).toBeVisible();
  await expectAccessible(admin);

  // Disable asks first, signs them out, and turns into Enable.
  await admin.getByRole("button", { name: "Disable account" }).click();
  await admin.getByRole("alertdialog").getByRole("button", { name: "Disable account" }).click();
  await expect(admin.getByRole("button", { name: "Enable account" })).toBeVisible();
  await member.goto("/home");
  await expect(member).toHaveURL(/\/login/);
  await admin.getByRole("button", { name: "Enable account" }).click();
  await expect(admin.getByRole("button", { name: "Disable account" })).toBeVisible();

  // The role saves as it changes.
  await pickOption(admin, admin.getByLabel("Role", { exact: true }), "Admin");
  await save(admin);
  await admin.goto(`/settings/users?q=${encodeURIComponent(memberEmail)}`);
  await expect(row.getByRole("cell").nth(2)).toHaveText("Admin");


  // Your own row opens nothing, and your own page offers no role control or actions.
  await admin.goto("/settings/users?role=admin&status=active");
  // "/" puts the cursor in the list's search (layout standard, Keyboard).
  await admin.locator("body").press("/");
  await expect(admin.getByRole("search").getByRole("textbox")).toBeFocused();
  const own = admin.getByTestId(`user-row-${adminEmail}`);
  await expect(own).toContainText("(you)");
  await expect(own.getByRole("link")).toHaveCount(0);
  await admin.getByRole("navigation", { name: "Quick filters" }).getByRole("link", { name: /^Disabled/ }).click();
  await expect(admin).toHaveURL(/status=disabled/);
  await expect(admin.getByText("No accounts match your search.")).toBeVisible();
});

test("+ Invite emails people a way in with a role; pending invitations resend and revoke (Settings > Users)", async ({ browser }) => {
  const invitee = uniqueEmail("invitee");
  const other = uniqueEmail("other");
  await admin.goto("/settings/users");
  await waitForHydration(admin);
  await admin.locator("[data-shell=top-bar]").getByRole("link", { name: "Invite" }).click();
  await expect(admin).toHaveURL(/[?&]sheet=invite/);
  const sheet = admin.locator("[data-shell=sheet]");
  await expect(sheet.getByRole("heading", { name: "Invite people" })).toBeVisible();
  await expectAccessible(admin);

  // An address with an account is refused at the field, and nobody is invited.
  await sheet.getByLabel("Email addresses").fill(`${invitee}\n${memberEmail}`);
  await sheet.getByRole("button", { name: /Send invite/ }).click();
  await expect(sheet.getByText(`Already has an account: ${memberEmail}`)).toBeVisible();

  await sheet.getByLabel("Email addresses").fill(`${invitee}, ${other}`);
  await sheet.getByTestId("invite-role-admin").click();
  await sheet.getByRole("button", { name: /Send invite/ }).click();
  await expect(admin).toHaveURL(/\/settings\/users$/);
  const pending = admin.getByRole("table", { name: "Pending invitations" });
  const row = pending.getByTestId(`invitation-row-${invitee}`);
  await expect(row.getByRole("cell").nth(1)).toHaveText("Admin");
  await expect(pending.getByTestId(`invitation-row-${other}`)).toBeVisible();
  const message = await waitForEmail(invitee, /invited you to/);
  expect(message.text).toContain("as an admin");

  // ⋮ > Resend sends it again; ⋮ > Revoke takes the row away.
  await row.getByRole("button", { name: `More actions for ${invitee}` }).click();
  await admin.getByRole("menuitem", { name: "Resend" }).click();
  await expect(admin.getByText(`Invitation sent again to ${invitee}.`)).toBeVisible();
  const otherRow = pending.getByTestId(`invitation-row-${other}`);
  await otherRow.getByRole("button", { name: `More actions for ${other}` }).click();
  await admin.getByRole("menuitem", { name: "Revoke" }).click();
  await expect(otherRow).toHaveCount(0);

  // The invitee creates the account with an email link and gets the invitation's role.
  const visitor = await freshPage(browser);
  await visitor.goto("/login");
  await visitor.getByRole("button", { name: /email link instead/i }).click();
  await visitor.getByLabel("Email").fill(invitee);
  await visitor.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(visitor.getByRole("status")).toContainText(/check your inbox/i);
  await visitor.goto(await waitForEmailLink(invitee, /sign in/i));
  await expect(visitor).not.toHaveURL(/\/login/);
  await visitor.context().close();
  await admin.goto(`/settings/users?q=${encodeURIComponent(invitee)}`);
  await expect(admin.getByTestId(`user-row-${invitee}`).getByRole("cell").nth(2)).toHaveText("Admin");
  await expect(admin.getByTestId(`invitation-row-${invitee}`)).toHaveCount(0);
});

test("Delete account, last and red, asks for the email and goes back to the list (ADM-009)", async ({ browser }) => {
  const doomed = await freshPage(browser);
  const doomedEmail = await signUpVerified(doomed, "Doomed Dan", "doomed");
  await doomed.context().close();
  await admin.goto(`/settings/users?q=${encodeURIComponent(doomedEmail)}`);
  await admin.getByRole("link", { name: "Open Doomed Dan" }).click();
  await waitForHydration(admin);
  const actions = admin.locator("section", { has: admin.getByRole("heading", { name: "Admin actions" }) }).getByRole("button");
  await expect(actions.last()).toHaveText("Delete account");
  await expect(actions.last()).toHaveCSS("color", await admin.locator("body").evaluate((b) => {
    const probe = document.createElement("span");
    probe.className = "text-destructive";
    b.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }));
  await actions.last().click();
  const dialog = admin.getByRole("alertdialog");
  await dialog.getByLabel(`Type ${doomedEmail} to confirm`).fill("wrong@example.com");
  await dialog.getByRole("button", { name: "Delete account" }).click();
  await expect(dialog.getByText("Doesn't match")).toBeVisible();
  await dialog.getByLabel(`Type ${doomedEmail} to confirm`).fill(doomedEmail);
  await dialog.getByRole("button", { name: "Delete account" }).click();
  await expect(admin).toHaveURL(/\/settings\/users$/);
  await admin.goto(`/settings/users?q=${encodeURIComponent(doomedEmail)}`);
  await expect(admin.getByText("No accounts match your search.")).toBeVisible();
});

test("Access and Pages control sign-ups and the sign-in notice (ADM-009)", async ({ browser }) => {
  await admin.goto("/settings/access");
  await waitForHydration(admin);
  await expectAccessible(admin);
  await expect(admin.getByText(/Sign-ups this month: \d+\./)).toBeVisible();
  // The hint says what the picked choice does.
  await expect(admin.locator("#signupMode-hint")).toHaveText(/^(Anyone can sign up|Only people a team invited|No new accounts)/);
  await admin.getByLabel("Who can create an account").click();
  await admin.getByRole("option", { name: "Closed" }).click();
  await expect(admin.locator("#signupMode-hint")).toHaveText("No new accounts, except through single sign-on.");
  await save(admin);
  await admin.goto("/settings/branding?tab=pages");
  await waitForHydration(admin);
  await expectAccessible(admin);
  await admin.getByLabel("Sign-in notice").fill("Ask IT for an account.");
  await save(admin);
  // Saving the notice left the sign-up mode alone.
  await admin.goto("/settings/access");
  await expect(admin.getByLabel("Who can create an account")).toHaveText("Closed");

  const visitor = await freshPage(browser);
  await visitor.goto("/signup");
  await expect(visitor.getByRole("heading", { name: "Sign-ups are closed" })).toBeVisible();
  await expect(visitor.getByTestId("login-message")).toHaveText("Ask IT for an account.");
  await visitor.context().close();
});

test("Access saves the booking check and the embed allow-list for this organization (EMB-005)", async () => {
  await admin.goto("/settings/access");
  await waitForHydration(admin);
  // Unset, each follows the server, and says so.
  await expect(admin.getByLabel("Check before a booking")).toHaveText(/^Server default \(/);
  await expect(admin.locator("#embedAllowedOrigins-hint")).toContainText("Leave it empty for the server's default");
  await pickOption(admin, admin.getByLabel("Check before a booking"), "Off");
  await expect(admin.locator("#captcha-hint")).toHaveText("Bookings are sent without a check.");
  await save(admin);
  await admin.getByLabel("Websites allowed to embed").fill("https://partner.example");
  await admin.getByLabel("Websites allowed to embed").blur();
  await save(admin);
  await admin.reload();
  await expect(admin.getByLabel("Check before a booking")).toHaveText("Off");
  await expect(admin.getByLabel("Websites allowed to embed")).toHaveValue("https://partner.example");
  // A booking page in embed mode may now be framed by that site (and the server itself) only.
  const response = await admin.request.get("/anyone/intro?embed=1");
  expect(response.headers()["content-security-policy"]).toContain("frame-ancestors https://partner.example 'self'");
  // A list the proxy could not use is refused.
  await admin.getByLabel("Websites allowed to embed").fill("https://partner.example; script-src *");
  await admin.getByLabel("Websites allowed to embed").blur();
  await expect(admin.locator("#embedAllowedOrigins-error")).toHaveText("Use origins like https://example.com, separated by spaces");
});

test("restores the default branding", async () => {
  for (const [path, fill] of [
    ["/settings/branding", async () => {
      await admin.getByLabel("App name").fill("MeetPad");
      await admin.getByRole("switch", { name: /Hide “Powered by MeetPad”/ }).click();
      await admin.getByRole("switch", { name: "Hide the source code link" }).click();
    }],
    ["/settings/branding?tab=theme", async () => {
      await pickOption(admin, admin.getByLabel("Neutral base", { exact: true }), "Slate (default)");
      for (const label of ["Primary (light)", "Background (light)", "Background (dark)", "Sidebar (light)"]) {
        await admin.getByLabel(label, { exact: true }).fill("");
      }
    }],
    ["/settings/branding?tab=emails", async () => admin.getByLabel("Footer text", { exact: true }).fill("")],
    ["/settings/access", async () => {
      await admin.getByLabel("Who can create an account").click();
      await admin.getByRole("option", { name: /^Server default/ }).click();
      await pickOption(admin, admin.getByLabel("Check before a booking"), /^Server default/);
      await admin.getByLabel("Websites allowed to embed").fill("");
      await admin.getByLabel("Websites allowed to embed").blur();
    }],
    ["/settings/branding?tab=pages", async () => admin.getByLabel("Sign-in notice").fill("")],
  ] as const) {
    await admin.goto(path);
    await waitForHydration(admin);
    await fill();
    await save(admin);
  }
  await admin.goto("/settings/branding");
  await admin.getByRole("button", { name: "Use the default favicon" }).click();
  await expect(admin.getByRole("img", { name: "Current favicon" })).toHaveCount(0);
  await admin.goto("/home");
  await expect(admin.locator("footer").last()).toContainText("Powered by MeetPad");
});
