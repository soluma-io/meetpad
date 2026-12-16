import { type Browser, expect, type Page, test } from "./fixtures";
import { createTestIdp } from "../integration/fakes/saml-idp";
import { execSql, expectAccessible, queryValue, sectionAdd, signUpAs, waitForHydration } from "./helpers";

/**
 * SAML single sign-on (AUTH-007, ADR-0020): an admin adds an identity provider under
 * Settings > Access, section Single sign-on, someone signs in with "Sign in with SSO" through a
 * test identity provider (the browser's trip to it is answered in the test, with a signed
 * response), and the admin removes the provider again. Members can't reach the page.
 */
test.describe.configure({ mode: "serial" });

const DOMAIN = `sso-${Date.now()}.test`;
const idp = createTestIdp(`https://idp.${DOMAIN}/metadata`, `https://idp.${DOMAIN}/sso`);
const SSO_PAGE = "/settings/access";

let admin: Page;

const freshPage = async (browser: Browser): Promise<Page> => (await browser.newContext()).newPage();

test.afterAll(async () => {
  await execSql(`DELETE FROM sso_provider WHERE domain LIKE $1`, [`%${DOMAIN}%`]);
});

test("members can't reach single sign-on", async ({ browser }) => {
  const member = await freshPage(browser);
  await signUpAs(member, "user", "Member Mo", "sso-member");
  await member.goto(SSO_PAGE);
  await expect(member).toHaveURL(/\/home$/);
});

test("an admin adds an identity provider and copies MeetPad's values first", async ({ browser }) => {
  admin = await freshPage(browser);
  await signUpAs(admin, "admin", "Ada Admin", "sso-admin");
  await admin.goto(SSO_PAGE);
  await expect(admin.getByRole("heading", { name: "Single sign-on" })).toBeVisible();
  await sectionAdd(admin, "Single sign-on", "Add provider").click();
  const sheet = admin.locator("[data-shell=sheet]");
  await expect(sheet.getByRole("heading", { name: "New identity provider" })).toBeVisible();
  await waitForHydration(admin);

  // The entity ID and ACS URL are there before saving: the identity provider asks for them first.
  await expect(sheet.getByTestId("sso-sp-acs-url")).toContainText("/api/auth/sso/saml2/sp/acs/saml-");
  await expect(sheet.getByRole("button", { name: "Copy ACS URL (reply URL)" })).toBeVisible();
  await expectAccessible(admin);

  await sheet.getByLabel("Name", { exact: true }).fill("Test IdP");
  await sheet.getByLabel("Email domains").fill(DOMAIN);
  await sheet.getByLabel("Metadata XML", { exact: true }).fill("<not-metadata/>");
  await sheet.getByRole("button", { name: /^Save/ }).click();
  await expect(sheet.getByText("This is not SAML identity provider metadata")).toBeVisible();

  await sheet.getByLabel("Metadata XML", { exact: true }).fill(idp.metadataXml);
  await sheet.getByRole("button", { name: /^Save/ }).click();
  await expect(sheet).toHaveCount(0);
  const row = admin.getByRole("row").filter({ hasText: "Test IdP" });
  await expect(row).toContainText(DOMAIN);
  await expect(row).toContainText(idp.entityId);
});

test("someone signs in with SSO through the identity provider", async ({ browser }) => {
  const page = await freshPage(browser);
  const providerId = await queryValue<string>(`SELECT provider_id FROM sso_provider WHERE domain = $1`, [DOMAIN]);
  expect(providerId).toBeTruthy();

  // The identity provider's page: it signs the person in and posts the signed response back.
  await page.route(`https://idp.${DOMAIN}/**`, async (route) => {
    const request = idp.readRequest(route.request().url());
    const sp = { entityId: request.issuer ?? "", acsUrl: request.acsUrl ?? "" };
    const { samlResponse } = idp.respond({ nameId: `grace@${DOMAIN}`, email: `grace@${DOMAIN}`, name: "Grace Hopper" }, sp, { inResponseTo: request.id });
    const relayState = request.relayState ? `<input type="hidden" name="RelayState" value="${request.relayState}">` : "";
    await route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><form method="post" action="${sp.acsUrl}"><input type="hidden" name="SAMLResponse" value="${samlResponse}">${relayState}</form><script>document.forms[0].submit()</script>`,
    });
  });

  await page.goto("/login");
  await waitForHydration(page);
  await page.getByRole("button", { name: "Sign in with SSO" }).click();
  await page.getByLabel("Work email").fill(`someone@elsewhere-${DOMAIN}`);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("Single sign-on isn't set up for this email domain.", { exact: false })).toBeVisible();

  await page.getByLabel("Work email").fill(`grace@${DOMAIN}`);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/home$/);
  expect(await queryValue<string>(`SELECT name FROM "user" WHERE email = $1`, [`grace@${DOMAIN}`])).toBe("Grace Hopper");
});

test("the admin removes the provider, and the sign-in page stops offering SSO", async ({ browser }) => {
  await admin.goto(SSO_PAGE);
  await admin.getByRole("row").filter({ hasText: "Test IdP" }).getByRole("link").first().click();
  const sheet = admin.locator("[data-shell=sheet]");
  await expect(sheet.getByRole("heading", { name: "Test IdP" })).toBeVisible();
  await waitForHydration(admin);
  await sheet.getByRole("button", { name: "More actions for this provider" }).click();
  await admin.getByRole("menuitem", { name: "Remove provider" }).click();
  const dialog = admin.getByRole("alertdialog");
  await expect(dialog).toContainText("Remove Test IdP?");
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(admin.getByRole("row").filter({ hasText: "Test IdP" })).toHaveCount(0);

  const hasOthers = (await queryValue<string>(`SELECT count(*)::text FROM sso_provider`, [])) !== "0";
  const visitor = await freshPage(browser);
  await visitor.goto("/login");
  if (!hasOthers) await expect(visitor.getByRole("button", { name: "Sign in with SSO" })).toHaveCount(0);
});
