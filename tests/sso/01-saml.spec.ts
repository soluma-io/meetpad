import { type Browser, expect, type Page, type Request, test } from "@playwright/test";
import { accountsOf, acsUrl, closePool, keycloakAdmin, lab, PROVIDERS, resetRateLimits, signInAtKeycloak, signOut, skewMeetpadClock, sql, startSamlSignIn, userByEmail } from "./lab";

/**
 * SAML 2.0 sign-in through a real identity provider (Keycloak 26, realm from
 * dev/keycloak/meetpad-realm.json): SP- and IdP-initiated sign-in, signed Response or Assertion,
 * the attributes MeetPad maps, just-in-time accounts, sign-out, and the responses MeetPad must
 * refuse (unsigned, another certificate, tampered, replayed, expired, outside the provider's
 * domains, too far off in time).
 */
test.describe.configure({ mode: "serial" });
test.beforeEach(resetRateLimits);

test.afterEach(async () => {
  await skewMeetpadClock(0);
});
test.afterAll(closePool);

const freshPage = async (browser: Browser): Promise<Page> => (await browser.newContext()).newPage();

/** The SAMLResponse the browser posts to MeetPad's ACS, changed on its way when `rewrite` is given. */
async function captureAcsPost(page: Page, providerId: string, options: { rewrite?: (xml: string) => string } = {}) {
  let posted: URLSearchParams | null = null;
  await page.route(acsUrl(providerId), async (route) => {
    const request: Request = route.request();
    const form = new URLSearchParams(request.postData() ?? "");
    posted = new URLSearchParams(form);
    if (options.rewrite) {
      const xml = Buffer.from(form.get("SAMLResponse") ?? "", "base64").toString("utf8");
      form.set("SAMLResponse", Buffer.from(options.rewrite(xml), "utf8").toString("base64"));
      return route.continue({ postData: form.toString() });
    }
    return route.continue();
  });
  return {
    get form(): URLSearchParams {
      if (!posted) throw new Error("Nothing was posted to the ACS");
      return posted;
    },
  };
}

/** Posts a captured response again from another browser, as an attacker holding it would. */
async function postAgain(browser: Browser, providerId: string, form: URLSearchParams) {
  const context = await browser.newContext();
  const res = await context.request.post(acsUrl(providerId), { form: Object.fromEntries(form), maxRedirects: 0 });
  const location = res.headers().location ?? "";
  const cookies = await context.cookies(lab.appUrl);
  await context.close();
  return { status: res.status(), location: new URL(location, lab.appUrl), signedIn: cookies.some((c) => /session_token$/.test(c.name)) };
}

/** The plugin's own refusal (signature, timestamps): MeetPad's general SSO notice. */
const expectSsoFailed = async (page: Page) => {
  await expect(page).toHaveURL(/\/login\?error=(saml_error|invalid_saml_response)\b/);
  await expect(page.locator("[data-slot=alert]")).toContainText("Single sign-on didn't complete");
};

const expectRefused = async (page: Page, email: string) => {
  await expect(page).toHaveURL(/\/login\?error=/);
  await expect(page.locator("[data-slot=alert]")).toContainText(/Single sign-on didn't complete|can't sign in this email address/);
  expect(await userByEmail(email)).toBeUndefined();
};

test("SP-initiated: the first person signs in through Keycloak, gets an account and is the instance's admin", async ({ browser }) => {
  const page = await freshPage(browser);
  const posted = await captureAcsPost(page, PROVIDERS.acme.providerId);
  await startSamlSignIn(page, "ada@acme.test");
  await signInAtKeycloak(page, "ada");
  await expect(page).toHaveURL(/\/home$/);

  const ada = await userByEmail("ada@acme.test");
  // Just in time: givenName + surname from the assertion, the address proven by the provider's domain.
  expect(ada).toMatchObject({ name: "Ada Quill", email_verified: true, role: "admin" });
  // Keyed by the provider and the NameID (Keycloak sends the email, as configured), never by email alone.
  expect(await accountsOf(ada.id)).toEqual([{ provider_id: PROVIDERS.acme.providerId, account_id: "ada@acme.test" }]);
  // Keycloak signs the Response, not the Assertion, by default.
  const xml = Buffer.from(posted.form.get("SAMLResponse") ?? "", "base64").toString("utf8");
  expect(xml).toMatch(/<(\w+:)?Response[^>]*>[\s\S]*?<(\w+:)?Signature/);
  expect(xml).toContain('Name="groups"');
  expect(await sql(`SELECT action, data->>'method' AS method FROM audit_event WHERE action = 'auth.sign_in' AND actor_id = $1`, [ada.id])).toEqual([
    { action: "auth.sign_in", method: "sso" },
  ]);
});

test("the admin adds Keycloak through Settings > Access by pasting its metadata, and its people sign in", async ({ browser }) => {
  const admin = await freshPage(browser);
  await startSamlSignIn(admin, "ada@acme.test");
  await signInAtKeycloak(admin, "ada");
  await expect(admin).toHaveURL(/\/home$/);
  await admin.goto("/settings/access");
  await admin.getByRole("link", { name: "Add provider" }).click();
  const sheet = admin.locator("[data-shell=sheet]");
  await expect(sheet.getByRole("heading", { name: "New identity provider" })).toBeVisible();
  const sp = { entityId: (await sheet.getByTestId("sso-sp-entity-id").textContent()) ?? "", acsUrl: (await sheet.getByTestId("sso-sp-acs-url").textContent()) ?? "" };

  // Keycloak's realm metadata says WantAuthnRequestsSigned="true" for every client; MeetPad takes it.
  const metadataXml = await (await fetch(`${lab.realmUrl}/protocol/saml/descriptor`)).text();
  expect(metadataXml).toContain('WantAuthnRequestsSigned="true"');
  await sheet.getByLabel("Name", { exact: true }).fill("Hooli (Keycloak)");
  await sheet.getByLabel("Email domains").fill("hooli.test");
  await sheet.getByLabel("Metadata XML", { exact: true }).fill(metadataXml);
  await sheet.getByRole("button", { name: /^Save/ }).click();
  await expect(sheet).toHaveCount(0);
  await expect(admin.getByRole("row").filter({ hasText: "Hooli (Keycloak)" })).toContainText("hooli.test");

  // Keycloak's admin enters MeetPad's values, as the admin guide says.
  const keycloak = await keycloakAdmin();
  await keycloak.addSamlClient(sp);
  await keycloak.addUser({ username: "hal", email: "hal@hooli.test", firstName: "Hal", lastName: "Hooli" });

  const page = await freshPage(browser);
  await startSamlSignIn(page, "hal@hooli.test");
  await signInAtKeycloak(page, "hal");
  await expect(page).toHaveURL(/\/home$/);
  expect(await userByEmail("hal@hooli.test")).toMatchObject({ name: "Hal Hooli", email_verified: true, role: "user" });
});

test("signing out ends MeetPad's session only; the next SSO sign-in goes through Keycloak's open session", async ({ browser }) => {
  const page = await freshPage(browser);
  await startSamlSignIn(page, "ada@acme.test");
  await signInAtKeycloak(page, "ada");
  await expect(page).toHaveURL(/\/home$/);

  await signOut(page);
  await page.goto("/home");
  await expect(page).toHaveURL(/\/login/);

  // No single logout: Keycloak still knows Ada, so it answers at once, without its form.
  await startSamlSignIn(page, "ada@acme.test");
  await expect(page).toHaveURL(/\/home$/);
});

test("IdP-initiated: a provider that allows it signs people in from Keycloak's own link", async ({ browser }) => {
  const page = await freshPage(browser);
  await page.goto(`${lab.realmUrl}/protocol/saml/clients/${PROVIDERS.acme.idpInitiated}`);
  await signInAtKeycloak(page, "bea");
  await expect(page).toHaveURL(/\/home$/);
  expect(await userByEmail("bea@acme.test")).toMatchObject({ name: "Bea Marlow", role: "user", email_verified: true });
});

test("IdP-initiated: a provider that doesn't allow it refuses Keycloak's unsolicited response", async ({ browser }) => {
  const page = await freshPage(browser);
  await page.goto(`${lab.realmUrl}/protocol/saml/clients/${PROVIDERS.globex.idpInitiated}`);
  await signInAtKeycloak(page, "carl");
  await expect(page).toHaveURL(/\/login\?error=unsolicited_response/);
  await expect(page.locator("[data-slot=alert]")).toContainText("Start from MeetPad's sign-in page");
  expect(await userByEmail("carl@globex.test")).toBeUndefined();
});

test("a signed Assertion inside an unsigned Response is accepted", async ({ browser }) => {
  const page = await freshPage(browser);
  const posted = await captureAcsPost(page, PROVIDERS.globex.providerId);
  await startSamlSignIn(page, "carl@globex.test");
  await signInAtKeycloak(page, "carl");
  await expect(page).toHaveURL(/\/home$/);
  const xml = Buffer.from(posted.form.get("SAMLResponse") ?? "", "base64").toString("utf8");
  expect(xml).toMatch(/<(\w+:)?Assertion[^>]*>[\s\S]*?<(\w+:)?Signature/);
  expect(await userByEmail("carl@globex.test")).toMatchObject({ name: "Carl Fenwick" });
});

test("an unsigned response is refused", async ({ browser }) => {
  const page = await freshPage(browser);
  await startSamlSignIn(page, "ian@initech.test");
  await signInAtKeycloak(page, "ian");
  await expectRefused(page, "ian@initech.test");
});

test("a response signed with a key MeetPad doesn't hold for the provider is refused", async ({ browser }) => {
  const page = await freshPage(browser);
  await startSamlSignIn(page, "uma@umbrella.test");
  await signInAtKeycloak(page, "uma");
  await expectRefused(page, "uma@umbrella.test");
});

test("a person Keycloak asserts outside the provider's domains is refused", async ({ browser }) => {
  const page = await freshPage(browser);
  // Routed to Acme by the address typed, then signed in at Keycloak as someone else.
  await startSamlSignIn(page, "mallory@acme.test");
  await signInAtKeycloak(page, "mallory");
  await expect(page).toHaveURL(/\/login\?error=SSO_DOMAIN_MISMATCH/);
  await expect(page.locator("[data-slot=alert]")).toContainText("can't sign in this email address");
  expect(await userByEmail("mallory@elsewhere.test")).toBeUndefined();
});

test("a tampered response is refused: the signature no longer matches", async ({ browser }) => {
  const page = await freshPage(browser);
  await captureAcsPost(page, PROVIDERS.acme.providerId, { rewrite: (xml) => xml.replaceAll("Bea", "Eve") });
  await startSamlSignIn(page, "bea@acme.test");
  await signInAtKeycloak(page, "bea");
  await expect(page).toHaveURL(/\/login\?error=/);
  expect(await userByEmail("bea@acme.test")).toMatchObject({ name: "Bea Marlow" });
});

test("a response used once is refused when posted again", async ({ browser }) => {
  const page = await freshPage(browser);
  const posted = await captureAcsPost(page, PROVIDERS.acme.providerId);
  await startSamlSignIn(page, "bea@acme.test");
  await signInAtKeycloak(page, "bea");
  await expect(page).toHaveURL(/\/home$/);

  const replay = await postAgain(browser, PROVIDERS.acme.providerId, posted.form);
  expect(replay.status).toBe(302);
  expect(replay.location.pathname).toBe("/login");
  expect(replay.location.searchParams.get("error")).toBeTruthy();
  expect(replay.signedIn).toBe(false);
});

for (const [label, ms] of [
  ["Keycloak's clock 2 minutes ahead", -2 * 60_000],
  ["Keycloak's clock 2 minutes behind", 2 * 60_000],
] as const) {
  test(`clock skew within 5 minutes is tolerated: ${label}`, async ({ browser }) => {
    await skewMeetpadClock(ms);
    const page = await freshPage(browser);
    await startSamlSignIn(page, "bea@acme.test");
    await signInAtKeycloak(page, "bea");
    await expect(page).toHaveURL(/\/home$/);
  });
}

test("an expired assertion is refused: MeetPad's clock 10 minutes ahead of Keycloak's", async ({ browser }) => {
  // The skew is set before the sign-in starts, so MeetPad's own request and state are fresh: only
  // the assertion's NotOnOrAfter (Keycloak's time plus a minute) is past, by more than 5 minutes.
  await skewMeetpadClock(10 * 60_000);
  const page = await freshPage(browser);
  await startSamlSignIn(page, "bea@acme.test");
  await signInAtKeycloak(page, "bea");
  await expectSsoFailed(page);
});

test("an assertion not yet valid is refused: MeetPad's clock 10 minutes behind Keycloak's", async ({ browser }) => {
  await skewMeetpadClock(-10 * 60_000);
  const page = await freshPage(browser);
  await startSamlSignIn(page, "bea@acme.test");
  await signInAtKeycloak(page, "bea");
  await expectSsoFailed(page);
});
