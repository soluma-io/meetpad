import { writeFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { Pool } from "pg";

/**
 * The SSO lab as tests/sso/lab.sh starts it: MeetPad at APP_URL, Keycloak at SSO_LAB_IDP_URL with
 * the realm in dev/keycloak/meetpad-realm.json, and MeetPad's clock offset in SSO_LAB_CLOCK_FILE.
 */

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: run the suite through tests/sso/lab.sh`);
  return value;
};

export const lab = {
  get appUrl() {
    return required("APP_URL").replace(/\/+$/, "");
  },
  get idpUrl() {
    return required("SSO_LAB_IDP_URL").replace(/\/+$/, "");
  },
  get realm() {
    return process.env.SSO_LAB_REALM ?? "meetpad";
  },
  get password() {
    return required("SSO_LAB_PASSWORD");
  },
  get realmUrl() {
    return `${this.idpUrl}/realms/${this.realm}`;
  },
};

/**
 * MeetPad's SAML providers in the lab, one per Keycloak client in the realm file (the client ID is
 * the provider's SP entity ID, so the provider IDs are fixed).
 */
export const PROVIDERS = {
  /** Keycloak's default: the Response is signed, the Assertion not. IdP-initiated sign-in allowed. */
  acme: { providerId: "saml-ac0000000001", name: "Acme (Keycloak)", domain: "acme.test", idpInitiated: "meetpad-acme" },
  /** Only the Assertion is signed. IdP-initiated sign-in not allowed in MeetPad (Keycloak offers it). */
  globex: { providerId: "saml-ac0000000002", name: "Globex (Keycloak)", domain: "globex.test", idpInitiated: "meetpad-globex" },
  /** Keycloak signs nothing. */
  initech: { providerId: "saml-ac0000000003", name: "Initech (Keycloak)", domain: "initech.test" },
  /** Keycloak signs the Response; MeetPad holds another certificate for it. */
  umbrella: { providerId: "saml-ac0000000004", name: "Umbrella (Keycloak)", domain: "umbrella.test" },
} as const;

export const acsUrl = (providerId: string) => `${lab.appUrl}/api/auth/sso/saml2/sp/acs/${providerId}`;

let pool: Pool | null = null;
const db = () => (pool ??= new Pool({ connectionString: required("E2E_DATABASE_URL"), max: 2 }));

export async function sql<T = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
  return (await db().query(text, values)).rows as T[];
}

export async function closePool(): Promise<void> {
  await pool?.end();
  pool = null;
}

/** Moves MeetPad's clock (tests/sso/clock.mjs) by `ms` against the identity provider's; 0 resets it. */
export async function skewMeetpadClock(ms: number): Promise<void> {
  writeFileSync(required("SSO_LAB_CLOCK_FILE"), String(ms));
  // The shim re-reads the file at most every 100 ms.
  await new Promise((resolve) => setTimeout(resolve, 250));
}

/** Keycloak's sign-in form: the username or email and the lab password. */
export async function signInAtKeycloak(page: Page, username: string): Promise<void> {
  await expect(page).toHaveURL(new RegExp(`^${lab.realmUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`));
  await page.locator("#username").fill(username);
  await page.locator("#password").fill(lab.password);
  await page.locator("#kc-login").click();
}

/**
 * Every lab sign-in comes from one address, faster than a person: MeetPad's sign-in rate limits
 * (10 SSO starts a minute) would refuse them. Each test starts with none counted.
 */
export const resetRateLimits = async (): Promise<void> => {
  await sql(`DELETE FROM rate_limit`);
};

/** authentik as dev/authentik/meetpad-blueprint.yaml sets it up (SSO_LAB_IDP=authentik). */
export const AUTHENTIK = {
  providerId: process.env.SSO_LAB_SAML_PROVIDER_ID ?? "saml-0a0000000001",
  samlApp: "meetpad-saml",
  domain: "fieldwork.test",
};

/**
 * authentik's default authentication flow: the username ("Log in"), then the password on the next
 * step ("Continue"). The first step also carries a password field for password managers; what's
 * typed there isn't sent, so the password goes into the second step's field.
 */
export async function signInAtAuthentik(page: Page, username: string): Promise<void> {
  await expect(page).toHaveURL(new RegExp(`^${lab.idpUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`));
  await page.locator('input[name="uidField"]').fill(username);
  await page.getByRole("button", { name: "Log in" }).click();
  const next = page.getByRole("button", { name: "Continue" });
  await next.waitFor();
  await page.getByPlaceholder("Please enter your password").fill(lab.password);
  await next.click();
  await expect(page).not.toHaveURL(/\/if\/flow\/default-authentication-flow\//, { timeout: 30_000 });
}

/** "Sign in with SSO" on MeetPad's sign-in page, up to the identity provider's page. */
export async function startSamlSignIn(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.getByRole("button", { name: "Sign in with SSO" }).click();
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Continue" }).click();
}

/** Signs out from Settings (MeetPad's own session only). */
export async function signOut(page: Page): Promise<void> {
  await page.goto("/settings");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
}

export const userByEmail = async (email: string) =>
  (await sql<{ id: string; name: string; email_verified: boolean; role: string }>(`SELECT id, name, email_verified, role FROM "user" WHERE email = $1`, [email]))[0];

export const accountsOf = async (userId: string) =>
  sql<{ provider_id: string; account_id: string }>(`SELECT provider_id, account_id FROM account WHERE user_id = $1 ORDER BY provider_id`, [userId]);

/** Keycloak's admin REST API with the lab's bootstrap admin: what an identity provider's admin clicks. */
export async function keycloakAdmin() {
  const tokenRes = await fetch(`${lab.idpUrl}/realms/master/protocol/openid-connect/token`, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "password", client_id: "admin-cli", username: "admin", password: required("SSO_LAB_IDP_ADMIN_PASSWORD") }),
  });
  if (!tokenRes.ok) throw new Error(`Keycloak admin token: ${tokenRes.status}`);
  const { access_token: token } = (await tokenRes.json()) as { access_token: string };
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${lab.idpUrl}/admin/realms/${lab.realm}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Keycloak ${method} ${path}: ${res.status} ${await res.text()}`);
    return res;
  };
  return {
    /** A SAML client as the admin guide describes it (docs/06-user-guide/single-sign-on.md). */
    async addSamlClient(sp: { entityId: string; acsUrl: string }) {
      const mapper = (name: string, userAttribute: string, attributeName: string) => ({
        name,
        protocol: "saml",
        protocolMapper: "saml-user-property-mapper",
        config: { "user.attribute": userAttribute, "attribute.name": attributeName, "attribute.nameformat": "Basic" },
      });
      await call("POST", "/clients", {
        clientId: sp.entityId,
        protocol: "saml",
        enabled: true,
        redirectUris: [sp.acsUrl],
        attributes: {
          "saml.client.signature": "false",
          "saml_name_id_format": "email",
          "saml_force_name_id_format": "true",
          "saml_assertion_consumer_url_post": sp.acsUrl,
        },
        protocolMappers: [mapper("email", "email", "email"), mapper("given name", "firstName", "givenName"), mapper("surname", "lastName", "surname")],
      });
    },
    async addUser(user: { username: string; email: string; firstName: string; lastName: string }) {
      await call("POST", "/users", { ...user, enabled: true, emailVerified: true, credentials: [{ type: "password", value: lab.password, temporary: false }] });
    },
  };
}
