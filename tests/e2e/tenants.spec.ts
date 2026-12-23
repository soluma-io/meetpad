import { randomUUID } from "node:crypto";
import { type Browser, expect, type Page, test } from "./fixtures";
import { Pool } from "pg";
import { PASSWORD, resetRateLimits } from "./helpers";
import { uniqueEmail, waitForEmailLink } from "./mailpit";

/**
 * Many organizations on one server (ADR-0023, Stage 2). Two organizations, each on its own host
 * (`acme.localhost`, `beta.localhost`; Chromium sends every `*.localhost` to this machine), on a
 * server started with MULTI_TENANT=true and an app role under row-level security, as CI does. The
 * hosts and organizations are made here, through the owner's connection (E2E_DATABASE_URL).
 */

test.skip(!process.env.E2E_MULTI_TENANT, "needs a server with MULTI_TENANT=true (CI's E2E job)");
test.skip(({ browserName }) => browserName !== "chromium", "*.localhost resolves to this machine in Chromium");

const base = new URL(process.env.E2E_BASE_URL ?? "http://localhost:3000");
const at = (host: string, path = "/") => `${base.protocol}//${host}${base.port ? `:${base.port}` : ""}${path}`;

const ACME = { id: "e2e-acme", slug: "e2e-acme", name: "Acme", host: "acme.localhost" };
const BETA = { id: "e2e-beta", slug: "e2e-beta", name: "Beta", host: "beta.localhost" };
/** Sign-up closed: its root page has only Sign in. */
const GAMMA = { id: "e2e-gamma", slug: "e2e-gamma", name: "Gamma", host: "gamma.localhost" };

let pool: Pool;
const sql = async <T = Record<string, unknown>>(text: string, values: unknown[] = []) => (await pool.query(text, values)).rows as T[];

test.beforeAll(async () => {
  pool = new Pool({ connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL, max: 2 });
  for (const org of [ACME, BETA, GAMMA]) {
    await sql(`INSERT INTO organization (id, name, slug) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`, [org.id, org.name, org.slug]);
    await sql(`INSERT INTO organization_domain (host, organization_id, is_primary) VALUES ($1, $2, true) ON CONFLICT (host) DO NOTHING`, [org.host, org.id]);
  }
});

test.afterAll(async () => {
  await pool.end();
});

/** A person with a booking page, written straight into one organization. */
async function seedHost(organizationId: string, name: string, username: string) {
  const userId = randomUUID();
  await sql(`INSERT INTO "user" (id, organization_id, name, email, email_verified, username) VALUES ($1, $2, $3, $4, true, $5)`, [
    userId,
    organizationId,
    name,
    `${username}@example.com`,
    username,
  ]);
  await sql(`INSERT INTO event_type (id, organization_id, owner_user_id, title, slug, duration_minutes) VALUES ($1, $2, $3, 'Intro call', 'intro', 30)`, [
    randomUUID(),
    organizationId,
    userId,
  ]);
  return userId;
}

test.describe("a server with several organizations", () => {
  test("renders each host's own booking page from the same path", async ({ page }) => {
    const username = `maya${Date.now().toString(36)}`;
    await seedHost(ACME.id, "Maya at Acme", username);
    await seedHost(BETA.id, "Maya at Beta", username);

    await page.goto(at(ACME.host, `/${username}`));
    await expect(page.getByText("Maya at Acme").first()).toBeVisible();
    await expect(page.getByText("Maya at Beta")).toHaveCount(0);

    await page.goto(at(BETA.host, `/${username}`));
    await expect(page.getByText("Maya at Beta").first()).toBeVisible();
    await expect(page.getByText("Maya at Acme")).toHaveCount(0);

    // The default organization's host has no such person.
    const onDefault = await page.goto(at(base.hostname, `/${username}`));
    expect(onDefault?.status()).toBe(404);
  });

  test("offers Get started on the root page only where sign-up makes an account", async ({ page }) => {
    // Acme takes sign-ups (the server's SIGNUP_MODE): /signup is its own form.
    await page.goto(at(ACME.host));
    await expect(page.getByRole("link", { name: "Get started" })).toHaveAttribute("href", "/signup");
    await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");

    // Gamma takes none: one Sign in, and nothing that leads to /signup. (Set here, not in beforeAll:
    // admin.spec clears every organization's settings.)
    await sql(
      `INSERT INTO organization_settings (organization_id, signup_mode) VALUES ($1, 'invite_only')
       ON CONFLICT (organization_id) DO UPDATE SET signup_mode = 'invite_only'`,
      [GAMMA.id],
    );
    await page.goto(at(GAMMA.host));
    await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    await expect(page.getByRole("link", { name: "Get started" })).toHaveCount(0);
    await expect(page.locator('main a[href="/signup"]')).toHaveCount(0);
  });

  test("answers 404 on a host no organization has", async ({ request }) => {
    const response = await request.get(at("nobody.localhost", "/login"));
    expect(response.status()).toBe(404);
    // Health probes answer on any host.
    expect((await request.get(at("nobody.localhost", "/api/health/live"))).status()).toBe(200);
    // So does Stripe's webhook per organization (the path names it). Acme has no payments, which
    // the route answers itself (JSON, not the proxy's page).
    const hook = await request.post(at("nobody.localhost", `/api/payments/stripe/webhook/${ACME.id}`), { data: "{}" });
    expect(hook.status()).toBe(404);
    expect(await hook.json()).toEqual({ error: "Payments are not configured" });
  });

  test("names the organization, not the server, on its administrator's Teams", async ({ browser }) => {
    const email = uniqueEmail("tara");
    const page = await signUpAt(browser, ACME.host, "Tara Acme", email, PASSWORD);
    await sql(`UPDATE "user" SET role = 'admin' WHERE email = $1 AND organization_id = $2`, [email, ACME.id]);
    await page.goto(at(ACME.host, "/teams"));
    await expect(page.getByText("Every team in Acme.", { exact: false })).toBeVisible();
    await expect(page.getByText("on this server", { exact: false })).toHaveCount(0);
  });

  test("ignores an organization header sent by the client", async ({ request }) => {
    const username = `ines${Date.now().toString(36)}`;
    await seedHost(BETA.id, "Ines at Beta", username);
    const response = await request.get(at(ACME.host, `/${username}`), { headers: { "x-meetpad-organization": BETA.id } });
    expect(response.status()).toBe(404);
    expect(await response.text()).not.toContain("Ines at Beta");
  });

  test("gives the same email two accounts whose sessions never cross", async ({ browser }) => {
    const email = uniqueEmail("maya");
    const acme = await signUpAt(browser, ACME.host, "Maya Acme", email, PASSWORD);
    const beta = await signUpAt(browser, BETA.host, "Maya Beta", email, `${PASSWORD} beta`);

    const accounts = await sql<{ organization_id: string; name: string }>(`SELECT organization_id, name FROM "user" WHERE email = $1 ORDER BY organization_id`, [email]);
    expect(accounts).toEqual([
      { organization_id: ACME.id, name: "Maya Acme" },
      { organization_id: BETA.id, name: "Maya Beta" },
    ]);

    // Acme's session stays on Acme's host: Beta's dashboard asks to sign in.
    await acme.goto(at(BETA.host, "/home"));
    await expect(acme).toHaveURL(new RegExp(`^${escape(at(BETA.host, "/login"))}`));
    // Each host shows its own account.
    await acme.goto(at(ACME.host, "/settings"));
    await expect(acme.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Maya Acme");
    await beta.goto(at(BETA.host, "/settings"));
    await expect(beta.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Maya Beta");

    // Acme's password does not open Beta's account.
    await resetRateLimits();
    const page = await (await browser.newContext()).newPage();
    await page.goto(at(BETA.host, "/login"));
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.locator("[data-slot=alert]")).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });
});

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Signs up on `host` and opens the emailed link, which must point back at that host. */
async function signUpAt(browser: Browser, host: string, name: string, email: string, password: string): Promise<Page> {
  await resetRateLimits();
  const page = await (await browser.newContext()).newPage();
  await page.goto(at(host, "/signup"));
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/check-email/);
  const link = await waitForEmailLink(email, /verify/i, new RegExp(`${escape(at(host))}\\S+`));
  await page.goto(link);
  await expect(page).toHaveURL(new RegExp(`^${escape(at(host, "/home"))}`));
  return page;
}
