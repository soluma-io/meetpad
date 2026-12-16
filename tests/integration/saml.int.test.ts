import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { account, ssoProvider, user } from "@/db/schema";
import { addSsoProvider, updateSsoProvider } from "@/features/sso/server/service";
import { providerInputSchema } from "@/features/sso/schemas";
import { serviceProviderValues } from "@/lib/auth/saml";
import { createTestIdp, type ResponseOptions, type SamlPerson, type TestIdp } from "./fakes/saml-idp";
import { selfSignedCertificate } from "./fakes/x509";
import { authRequest, resetDatabase, testAuth, testDatabase } from "./helpers";

const { db, close } = testDatabase();
afterAll(close);

const APP_URL = "http://localhost:3000";
const admin = { id: "admin-1", role: "admin", name: "Ada Admin", email: "ada@admin.test" };
type Auth = ReturnType<typeof testAuth>["auth"];

let idp: TestIdp;
let providerId: string;
let sp: ReturnType<typeof serviceProviderValues>;

beforeEach(async () => {
  await resetDatabase(db);
  await db.insert(user).values({ id: admin.id, name: admin.name, email: admin.email, role: "admin", emailVerified: true });
  idp = createTestIdp();
  providerId = await addSsoProvider(db, admin, providerInputSchema.parse({ name: "Example IdP", domains: "example.com", source: "metadata", metadataXml: idp.metadataXml }), {
    appUrl: APP_URL,
    now: new Date(),
  });
  sp = serviceProviderValues(APP_URL, providerId);
});

const setsSession = (res: Response) => res.headers.getSetCookie().some((c) => /session_token=[^;]+/.test(c));
/** Where the browser goes next, and the `error` code it carries. */
const outcome = (res: Response) => {
  const url = new URL(res.headers.get("location") ?? "", APP_URL);
  return { status: res.status, path: url.pathname, error: url.searchParams.get("error") };
};

const startSignIn = (auth: Auth, body: Record<string, unknown>) =>
  auth.handler(authRequest("/sign-in/sso", { providerType: "saml", callbackURL: "/dashboard", errorCallbackURL: "/login", ...body }));

/** What the identity provider's page makes the browser post: a cross-site form, without MeetPad's cookies. */
const postToAcs = (auth: Auth, samlResponse: string, relayState: string | null, id = providerId) =>
  auth.handler(
    new Request(`${APP_URL}/api/auth/sso/saml2/sp/acs/${id}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://idp.example.test", "x-forwarded-for": "203.0.113.10, 10.0.0.2" },
      body: new URLSearchParams({ SAMLResponse: samlResponse, ...(relayState && { RelayState: relayState }) }).toString(),
    }),
  );

/** "Sign in with SSO", the identity provider's login, and its response posted back. */
async function signIn(auth: Auth, person: SamlPerson, options: ResponseOptions & { email?: string } = {}) {
  const start = await startSignIn(auth, { email: options.email ?? person.email ?? person.nameId });
  expect(start.status).toBe(200);
  const { url } = (await start.json()) as { url: string };
  expect(url.startsWith(idp.ssoUrl)).toBe(true);
  const request = idp.readRequest(url);
  const { samlResponse } = idp.respond(person, sp, { inResponseTo: request.id, ...options });
  const res = await postToAcs(auth, samlResponse, request.relayState);
  return { res, request, samlResponse };
}

/** The admin's switch "Allow sign-in from the identity provider" on the test provider. */
async function allowIdpInitiated(allowed: boolean) {
  await updateSsoProvider(
    db,
    admin,
    providerId,
    providerInputSchema.parse({ name: "Example IdP", domains: "example.com", source: "metadata", metadataXml: idp.metadataXml, idpInitiated: allowed }),
    { appUrl: APP_URL },
  );
}

const grace: SamlPerson = { nameId: "grace-0001", email: "Grace@Example.com", name: "Grace Hopper" };
const users = () => db.select().from(user).where(eq(user.email, "grace@example.com"));

describe("SAML sign-in (AUTH-007, ADR-0020)", () => {
  it("sends a request for this provider's entity ID and ACS, then creates the person and a session", async () => {
    const { auth, sent } = testAuth(db, { signupMode: "disabled" });
    const { res, request } = await signIn(auth, grace);
    expect(request.issuer).toBe(sp.entityId);
    expect(request.acsUrl).toBe(sp.acsUrl);
    expect(outcome(res)).toMatchObject({ status: 302, path: "/dashboard", error: null });
    expect(setsSession(res)).toBe(true);
    const [created] = await users();
    // The identity provider decides who exists (sign-ups are disabled here); the address is proven
    // by the domain the admin assigned, so no verification email goes out.
    expect(created).toMatchObject({ name: "Grace Hopper", emailVerified: true, role: "user" });
    expect(sent).toEqual([]);
    expect(await db.select({ providerId: account.providerId, accountId: account.accountId }).from(account)).toEqual([{ providerId, accountId: "grace-0001" }]);

    // The second sign-in finds the account by the NameID.
    const again = await signIn(auth, grace);
    expect(outcome(again.res).path).toBe("/dashboard");
    expect(await users()).toHaveLength(1);
  });

  it("makes the first account of a new instance its admin", async () => {
    await db.delete(user).where(eq(user.id, admin.id));
    const { auth } = testAuth(db);
    expect(outcome((await signIn(auth, grace)).res).path).toBe("/dashboard");
    expect((await users())[0]?.role).toBe("admin");
  });

  it("accepts a signed Response around an unsigned assertion", async () => {
    const { auth } = testAuth(db);
    const { res } = await signIn(auth, grace, { sign: "response" });
    expect(outcome(res).path).toBe("/dashboard");
    expect(setsSession(res)).toBe(true);
  });

  it.each([
    ["an unsigned response", { sign: "none" }],
    ["a response signed with another key", { keys: selfSignedCertificate("Someone else") }],
    ["another audience", { audience: "https://other.example.test/metadata" }],
    ["another recipient", { recipient: "https://other.example.test/acs" }],
    ["another issuer", { issuer: "https://other-idp.example.test/metadata" }],
    ["an expired assertion", { notBeforeMs: -20 * 60_000, notOnOrAfterMs: -10 * 60_000 }],
  ] satisfies [string, ResponseOptions][])("refuses %s", async (_, options) => {
    const { auth } = testAuth(db);
    const { res } = await signIn(auth, grace, options);
    expect(outcome(res)).toMatchObject({ status: 302, path: "/login" });
    expect(outcome(res).error).toBeTruthy();
    expect(setsSession(res)).toBe(false);
    expect(await users()).toEqual([]);
  });

  it("refuses a response replayed after it was used", async () => {
    const { auth } = testAuth(db);
    const first = await signIn(auth, grace);
    expect(setsSession(first.res)).toBe(true);
    const replay = await postToAcs(auth, first.samlResponse, first.request.relayState);
    expect(outcome(replay)).toMatchObject({ path: "/login" });
    expect(outcome(replay).error).toBeTruthy();
    expect(setsSession(replay)).toBe(false);
  });

  it("refuses a response nobody asked for (IdP-initiated) unless the provider allows it", async () => {
    const { auth } = testAuth(db);
    const { samlResponse } = idp.respond(grace, sp, { inResponseTo: null });
    const res = await postToAcs(auth, samlResponse, null);
    expect(outcome(res)).toMatchObject({ path: "/login", error: "unsolicited_response" });
    expect(setsSession(res)).toBe(false);
    expect(await users()).toEqual([]);
  });

  it("signs in from the identity provider when the provider allows it, landing on Home", async () => {
    await allowIdpInitiated(true);
    const { auth } = testAuth(db);
    const res = await postToAcs(auth, idp.respond(grace, sp, { inResponseTo: null }).samlResponse, null);
    expect(outcome(res)).toMatchObject({ status: 302, path: "/home", error: null });
    expect(setsSession(res)).toBe(true);
    expect(await users()).toHaveLength(1);
  });

  it("still checks everything else on an IdP-initiated response: signature, replay, domain", async () => {
    await allowIdpInitiated(true);
    const { auth } = testAuth(db);
    const unsigned = await postToAcs(auth, idp.respond(grace, sp, { inResponseTo: null, sign: "none" }).samlResponse, null);
    expect(outcome(unsigned).path).toBe("/login");
    expect(setsSession(unsigned)).toBe(false);

    const { samlResponse } = idp.respond(grace, sp, { inResponseTo: null });
    expect(setsSession(await postToAcs(auth, samlResponse, null))).toBe(true);
    const replay = await postToAcs(auth, samlResponse, null);
    expect(outcome(replay).path).toBe("/login");
    expect(setsSession(replay)).toBe(false);

    const outsider = await postToAcs(auth, idp.respond({ nameId: "eve-1", email: "eve@elsewhere.test" }, sp, { inResponseTo: null }).samlResponse, null);
    expect(outcome(outsider)).toMatchObject({ path: "/login", error: "SSO_DOMAIN_MISMATCH" });
  });

  it("allowing IdP-initiated sign-in doesn't let a made-up InResponseTo through", async () => {
    await allowIdpInitiated(true);
    const { auth } = testAuth(db);
    const res = await postToAcs(auth, idp.respond(grace, sp, { inResponseTo: "_never-asked" }).samlResponse, null);
    expect(outcome(res).path).toBe("/login");
    expect(setsSession(res)).toBe(false);
  });

  it("a provider that doesn't allow it refuses an unsolicited response even when another provider does", async () => {
    const other = createTestIdp("https://other-idp.example.test/metadata", "https://other-idp.example.test/sso");
    const otherId = await addSsoProvider(
      db,
      admin,
      providerInputSchema.parse({ name: "Other", domains: "other.test", source: "metadata", metadataXml: other.metadataXml, idpInitiated: true }),
      { appUrl: APP_URL, now: new Date() },
    );
    const { auth } = testAuth(db);
    // Posted to the provider that doesn't allow it.
    const res = await postToAcs(auth, idp.respond(grace, sp, { inResponseTo: null }).samlResponse, null);
    expect(outcome(res)).toMatchObject({ path: "/login", error: "unsolicited_response" });
    // The other provider's own response is accepted.
    const otherSp = serviceProviderValues(APP_URL, otherId);
    const ok = await postToAcs(auth, other.respond({ nameId: "ola-1", email: "ola@other.test" }, otherSp, { inResponseTo: null }).samlResponse, null, otherId);
    expect(setsSession(ok)).toBe(true);
  });

  it("answers a domain without a provider, and asks only for an email", async () => {
    const { auth } = testAuth(db);
    const none = await startSignIn(auth, { email: "someone@elsewhere.test" });
    expect(none.status).toBe(404);
    expect(await none.json()).toMatchObject({ code: "SSO_PROVIDER_NOT_FOUND" });
    // The provider follows from the email, never from the client.
    for (const body of [{ providerId, email: "x@elsewhere.test" }, { domain: "example.com" }, { email: "grace@example.com", providerType: "oidc" }]) {
      expect((await startSignIn(auth, body)).status).toBe(400);
    }
    // Subdomains of a provider's domain belong to it.
    expect((await startSignIn(auth, { email: "ops@eu.example.com" })).status).toBe(200);
  });

  it("refuses a person the provider asserts outside its domains", async () => {
    const { auth } = testAuth(db);
    const { res } = await signIn(auth, { nameId: "mallory", email: "mallory@elsewhere.test" }, { email: "grace@example.com" });
    expect(outcome(res)).toMatchObject({ path: "/login", error: "SSO_DOMAIN_MISMATCH" });
    expect(await db.select().from(user).where(eq(user.email, "mallory@elsewhere.test"))).toEqual([]);
  });

  it("checks the domain on every sign-in: a domain taken from the provider takes its sign-ins away", async () => {
    const { auth } = testAuth(db);
    expect(outcome((await signIn(auth, grace)).res).path).toBe("/dashboard");
    await db.update(ssoProvider).set({ domain: "other.test" }).where(eq(ssoProvider.providerId, providerId));
    const { res } = await signIn(auth, grace, { email: "someone@other.test" });
    expect(outcome(res)).toMatchObject({ path: "/login", error: "SSO_DOMAIN_MISMATCH" });
    expect(setsSession(res)).toBe(false);
  });

  it("refuses a disabled account", async () => {
    const { auth } = testAuth(db);
    await signIn(auth, grace);
    await db.update(user).set({ disabledAt: new Date() }).where(eq(user.email, "grace@example.com"));
    const { res } = await signIn(auth, grace);
    expect(outcome(res)).toMatchObject({ path: "/login", error: "ACCOUNT_DISABLED" });
    expect(setsSession(res)).toBe(false);
  });

  it("never joins an existing account by email; an admin's link row does", async () => {
    const { auth } = testAuth(db);
    await db.insert(user).values({ id: "grace", name: "Grace", email: "grace@example.com", emailVerified: true });
    const refused = await signIn(auth, grace);
    expect(outcome(refused.res)).toMatchObject({ path: "/login", error: "account_not_linked" });
    expect(setsSession(refused.res)).toBe(false);

    await db.insert(account).values({ id: "link-grace", userId: "grace", providerId, accountId: "grace-0001", createdAt: new Date(), updatedAt: new Date() });
    const linked = await signIn(auth, grace);
    expect(outcome(linked.res).path).toBe("/dashboard");
    expect(await users()).toHaveLength(1);
  });

  it("refuses the plugin's own provider management and SAML under OIDC_ONLY", async () => {
    const { auth } = testAuth(db);
    for (const path of ["/sso/register", "/sso/update-provider", "/sso/delete-provider", "/sso/request-domain-verification", "/sso/verify-domain"]) {
      expect((await auth.handler(authRequest(path, { providerId }))).status, path).toBe(404);
    }
    expect((await auth.handler(new Request(`${APP_URL}/api/auth/sso/providers`))).status).toBe(404);

    const metadata = await auth.handler(new Request(`${APP_URL}/api/auth/sso/saml2/sp/metadata?providerId=${providerId}`));
    expect(metadata.status).toBe(200);
    const xml = await metadata.text();
    expect(xml).toContain(`entityID="${sp.entityId.replace(/&/g, "&amp;")}"`);
    expect(xml).toContain(sp.acsUrl);

    const oidcOnly = testAuth(db, { oidcOnly: true }).auth;
    const res = await startSignIn(oidcOnly, { email: "grace@example.com" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "OIDC_ONLY" });
  });
});
