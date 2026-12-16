import { type Browser, expect, type Page, test } from "@playwright/test";
import { accountsOf, AUTHENTIK, closePool, lab, resetRateLimits, signInAtAuthentik, signOut, startSamlSignIn, userByEmail } from "./lab";

/**
 * Single sign-on through authentik (2026.8, set up from dev/authentik/meetpad-blueprint.yaml as the
 * admin guide describes it): SAML started at MeetPad and at authentik, and OpenID Connect.
 * Run with `SSO_LAB_IDP=authentik tests/sso/lab.sh`. The refusals (signatures, replay, clocks) are
 * MeetPad's own checks and run against Keycloak in the numbered specs.
 */
test.describe.configure({ mode: "serial" });
test.beforeEach(resetRateLimits);
test.afterAll(closePool);

const freshPage = async (browser: Browser): Promise<Page> => (await browser.newContext()).newPage();

test("SAML started at MeetPad: authentik's signed response signs Dana in, with the name from displayName", async ({ browser }) => {
  const page = await freshPage(browser);
  await startSamlSignIn(page, "dana@fieldwork.test");
  await signInAtAuthentik(page, "dana");
  await expect(page).toHaveURL(/\/home$/);
  const dana = await userByEmail("dana@fieldwork.test");
  expect(dana).toMatchObject({ name: "Dana Reyes", email_verified: true, role: "admin" });
  expect(await accountsOf(dana.id)).toEqual([{ provider_id: AUTHENTIK.providerId, account_id: "dana@fieldwork.test" }]);

  // Signing out is MeetPad's only; authentik's session signs her straight back in.
  await signOut(page);
  await startSamlSignIn(page, "dana@fieldwork.test");
  await expect(page).toHaveURL(/\/home$/);
});

test("SAML started at authentik (IdP-initiated), on a provider that allows it", async ({ browser }) => {
  const page = await freshPage(browser);
  await page.goto(`${lab.idpUrl}/application/saml/${AUTHENTIK.samlApp}/sso/binding/init/`);
  await signInAtAuthentik(page, "dana");
  await expect(page).toHaveURL(/\/home$/);
});

test("OpenID Connect: Fox signs in with authentik and gets an account", async ({ browser }) => {
  const page = await freshPage(browser);
  await page.goto("/login");
  await page.getByRole("button", { name: "Sign in with authentik" }).click();
  await signInAtAuthentik(page, "fox");
  await expect(page).toHaveURL(/\/(home|onboarding)/);
  const fox = await userByEmail("fox@oidc.test");
  expect(fox).toMatchObject({ name: "Fox Linden" });
  const [account] = await accountsOf(fox.id);
  expect(account.provider_id).toBe("oidc");
  console.log(`authentik OIDC: email_verified=${fox.email_verified}, sub=${account.account_id}`);
});
