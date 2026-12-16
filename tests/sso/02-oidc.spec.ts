import { type Browser, expect, type Page, test } from "@playwright/test";
import { accountsOf, closePool, lab, resetRateLimits, signInAtKeycloak, signOut, skewMeetpadClock, sql, userByEmail } from "./lab";

/**
 * OpenID Connect sign-in through a real identity provider (Keycloak 26, client "meetpad" in
 * dev/keycloak/meetpad-realm.json; MeetPad's OIDC_* variables set by tests/sso/lab.sh): the code
 * flow with PKCE, the claims MeetPad maps, just-in-time accounts, sign-out, and ID tokens MeetPad
 * must refuse because of the clocks. Better Auth allows 30 seconds of skew on an ID token's expiry.
 */
test.describe.configure({ mode: "serial" });
test.beforeEach(resetRateLimits);

test.afterEach(async () => {
  await skewMeetpadClock(0);
});
test.afterAll(closePool);

const freshPage = async (browser: Browser): Promise<Page> => (await browser.newContext()).newPage();

async function startOidcSignIn(page: Page) {
  await page.goto("/login");
  await page.getByRole("button", { name: "Sign in with Keycloak" }).click();
}

test("signs in through Keycloak with the code flow and PKCE, and creates the account just in time", async ({ browser }) => {
  const page = await freshPage(browser);
  const authorize = page.waitForRequest((request) => request.url().startsWith(`${lab.realmUrl}/protocol/openid-connect/auth`));
  await startOidcSignIn(page);
  const params = new URL((await authorize).url()).searchParams;
  expect(params.get("response_type")).toBe("code");
  expect(params.get("code_challenge_method")).toBe("S256");
  expect(params.get("scope")?.split(" ")).toEqual(expect.arrayContaining(["openid", "email", "profile"]));

  await signInAtKeycloak(page, "olga");
  await expect(page).toHaveURL(/\/home$/);
  const olga = await userByEmail("olga@oidc.test");
  // `name` from the ID token; Keycloak's email_verified: true counts.
  expect(olga).toMatchObject({ name: "Olga Brandt", email_verified: true });
  const [account] = await accountsOf(olga.id);
  // Keyed by Keycloak's `sub` (a UUID), never by the address.
  expect(account.provider_id).toBe("oidc");
  expect(account.account_id).toMatch(/^[0-9a-f-]{36}$/);
});

test("signing out ends MeetPad's session only; the next sign-in goes through Keycloak's open session", async ({ browser }) => {
  const page = await freshPage(browser);
  await startOidcSignIn(page);
  await signInAtKeycloak(page, "olga");
  await expect(page).toHaveURL(/\/home$/);

  await signOut(page);
  await page.goto("/home");
  await expect(page).toHaveURL(/\/login/);
  await startOidcSignIn(page);
  await expect(page).toHaveURL(/\/home$/);
  expect(await sql(`SELECT count(*)::int AS n FROM "user" WHERE email = $1`, ["olga@oidc.test"])).toEqual([{ n: 1 }]);
});

test("the same person through SAML and OIDC stays two sign-ins: nothing is joined by email", async ({ browser }) => {
  // Ada's account came from SAML (01-saml.spec.ts). OIDC's first sign-in for her address is
  // refused, not joined to it: an identity provider's email claim is no proof of the account.
  const ada = await userByEmail("ada@acme.test");
  expect(ada).toBeTruthy();
  const page = await freshPage(browser);
  await startOidcSignIn(page);
  await signInAtKeycloak(page, "ada");
  await expect(page).toHaveURL(/\/login\?error=account_not_linked/);
  await expect(page.locator("[data-slot=alert]")).toContainText("isn't joined to this sign-in");
  expect((await accountsOf(ada.id)).map((a) => a.provider_id)).not.toContain("oidc");
});

test("a code replayed after the sign-in is refused", async ({ browser }) => {
  const page = await freshPage(browser);
  let callback = "";
  page.on("request", (request) => {
    if (request.url().startsWith(`${lab.appUrl}/api/auth/callback/oidc`)) callback = request.url();
  });
  await startOidcSignIn(page);
  await signInAtKeycloak(page, "olga");
  await expect(page).toHaveURL(/\/home$/);
  expect(callback).toContain("code=");

  // The same callback in another browser: no state cookie, and the code is spent.
  const other = await freshPage(browser);
  await other.goto(callback);
  await expect(other).toHaveURL(/\/login\?error=/);
  await expect(other.locator("[data-slot=alert]")).toContainText("Sign-in didn't complete");
  await other.goto("/home");
  await expect(other).toHaveURL(/\/login/);
});

test("clock skew within 30 seconds is tolerated, both ways", async ({ browser }) => {
  for (const ms of [-20_000, 20_000]) {
    await skewMeetpadClock(ms);
    const page = await freshPage(browser);
    await startOidcSignIn(page);
    await signInAtKeycloak(page, "olga");
    await expect(page).toHaveURL(/\/home$/);
  }
});

test("Keycloak's clock 2 minutes ahead is accepted: an ID token is refused by its expiry, not its issue time", async ({ browser }) => {
  // Better Auth (jose) checks exp, and nbf when sent (Keycloak doesn't); an iat in MeetPad's
  // future is accepted (OpenID Connect Core 3.1.3.7: the iat check is the client's choice).
  await skewMeetpadClock(-2 * 60_000);
  const page = await freshPage(browser);
  await startOidcSignIn(page);
  await signInAtKeycloak(page, "olga");
  await expect(page).toHaveURL(/\/home$/);
});

test("an expired ID token is refused: MeetPad's clock 10 minutes ahead (Keycloak's tokens last 5)", async ({ browser }) => {
  await skewMeetpadClock(10 * 60_000);
  const page = await freshPage(browser);
  await startOidcSignIn(page);
  await signInAtKeycloak(page, "olga");
  await expect(page).toHaveURL(/\/login\?error=/);
});
