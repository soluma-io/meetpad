import AxeBuilder from "@axe-core/playwright";
import { randomInt, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { expect, type Page, test } from "./fixtures";
import { expectAccessible, waitForHydration } from "./helpers";
import { uniqueEmail, waitForEmail, waitForEmailLink } from "./mailpit";

/**
 * Signing an organization up (ADR-0024) as a person does it: the front door, the code, the name, the
 * first steps, Home. Needs a server with MULTI_TENANT=true, SELF_SERVE_URL=http://meet.localhost:3000/start
 * and `meet.localhost` as its base domain, as CI starts it.
 */

const base = new URL(process.env.E2E_BASE_URL ?? "http://localhost:3000");
const at = (host: string, path = "/") => `${base.protocol}//${host}${base.port ? `:${base.port}` : ""}${path}`;
const FRONT = "meet.localhost";

test.skip(!process.env.E2E_SELF_SERVE, "needs a server with SELF_SERVE_URL (CI's E2E job)");
test.skip(({ browserName }) => browserName !== "chromium", "*.localhost resolves to this machine in Chromium");

let pool: Pool;
test.beforeAll(() => {
  pool = new Pool({ connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL, max: 2 });
});
test.afterAll(async () => {
  await pool.end();
});

const codeOf = async (email: string) => (await waitForEmail(email, /code|Code/)).subject.match(/\d{6}/)?.[0] ?? "";
const newSlug = () => `e2e-${Date.now().toString(36)}${randomInt(1000)}`;

/** A confirmed booking tomorrow on the organization's one event type, hosted by its owner; returns its uid. */
async function bookingIn(slug: string): Promise<string> {
  const [bookingId, uid] = [randomUUID(), randomUUID()];
  await pool.query(
    `INSERT INTO booking (id, organization_id, uid, manage_token_hash, manage_token_sealed, ical_uid, event_type_id, organizer_id, status, title, start_at, end_at, time_zone, location_kind)
     SELECT $1, organization_id, $2, $1, 'sealed', $1, id, owner_user_id, 'accepted', 'Intro with Bob Booker', now() + interval '1 day', now() + interval '1 day 30 minutes', 'Europe/Berlin', 'jitsi'
     FROM event_type WHERE organization_id = $3`,
    [bookingId, uid, slug],
  );
  await pool.query(
    `INSERT INTO booking_host (organization_id, booking_id, user_id, blocked_start, blocked_end, active) SELECT organization_id, id, organizer_id, start_at, end_at, true FROM booking WHERE id = $1`,
    [bookingId],
  );
  await pool.query(
    `INSERT INTO attendee (id, organization_id, booking_id, name, email, time_zone) SELECT $2, organization_id, id, 'Bob Booker', 'bob.booker@example.com', 'Europe/Berlin' FROM booking WHERE id = $1`,
    [bookingId, randomUUID()],
  );
  return uid;
}

async function prove(page: Page, email: string, query = "") {
  await page.goto(at(FRONT, `/start${query}`));
  await waitForHydration(page);
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await page.getByLabel("Code").fill(await codeOf(email));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Name your organization" })).toBeVisible();
}

async function signInByLink(page: Page, login: string, email: string) {
  await page.goto(login);
  await waitForHydration(page);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("status")).toContainText(/check your inbox/i);
  await page.goto(await waitForEmailLink(email, /your sign in link/i, /https?:\/\/\S+magic-link\S+/));
  await page.waitForURL(/\/home/);
}

test("from Start free trial to a page people can book", async ({ page }) => {
  test.setTimeout(180_000);
  const email = uniqueEmail("maya");
  const slug = newSlug();
  await prove(page, email, "?plan=organization&billing=yearly");
  await expectAccessible(page);

  await page.getByLabel("Your name").fill("Maya Chen");
  await page.getByLabel("Organization name").fill("Acme & Co");
  await expect(page.getByLabel("Address", { exact: true })).toHaveValue("acme-and-co");
  await page.getByLabel("Address", { exact: true }).fill("login");
  await expect(page.getByText("This address can’t be used")).toBeVisible();
  await page.getByLabel("Address", { exact: true }).fill(slug);
  await expect(page.getByText(`${slug}.meet.localhost is free.`)).toBeVisible();
  await page.getByRole("button", { name: "Create organization" }).click();

  // On the organization's own host, signed in, without another email to open.
  await page.waitForURL(at(`${slug}.meet.localhost`, "/settings/welcome"));
  await expect(page.getByRole("heading", { name: "Connect your calendar" })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("link", { name: "Skip for now" }).click();

  await expect(page.getByRole("heading", { name: "Create your first event type" })).toBeVisible();
  await waitForHydration(page);
  await expectAccessible(page);
  await expect(page.getByLabel("Your booking page")).toHaveValue("maya-chen");
  await page.getByText("Product demo").click();
  await page.getByRole("button", { name: "Create event type" }).click();

  await expect(page.getByRole("heading", { name: "Invite your team" })).toBeVisible();
  await waitForHydration(page);
  const teammate = uniqueEmail("mo");
  await page.getByLabel("Email addresses").fill(teammate);
  await page.getByRole("button", { name: "Send invitations" }).click();

  await page.waitForURL(at(`${slug}.meet.localhost`, "/home"));
  await waitForEmail(teammate, /invit/i);
  // As the invitation says: the sign-in page, their address, a link by email.
  const mate = await (await page.context().browser()!.newContext()).newPage();
  await signInByLink(mate, at(`${slug}.meet.localhost`, "/login"), teammate);
  await expect(mate.locator("[data-trial-banner]")).toHaveCount(0);
  await mate.context().close();
  const needs = page.locator("[data-needs]");
  await expect(needs.filter({ hasText: "Set your hours" })).toBeVisible();
  await expect(needs.filter({ hasText: "Share your booking link" })).toBeVisible();
  await expect(needs.filter({ hasText: "Invite your team" })).toHaveCount(0);
  await page.getByRole("button", { name: "Mark as done: Set up single sign-on" }).click();
  await expect(needs.filter({ hasText: "single sign-on" })).toHaveCount(0);

  const { rows } = await pool.query("SELECT plan, interval FROM hosted_account WHERE organization_id = $1", [slug]);
  expect(rows).toEqual([{ plan: "organization", interval: "yearly" }]);

  // Anyone can open the page that was made.
  const visitor = await page.context().browser()!.newContext();
  const booking = await visitor.newPage();
  await booking.goto(at(`${slug}.meet.localhost`, "/maya-chen/product-demo"));
  await expect(booking.getByText("Product demo").first()).toBeVisible();
  await visitor.close();

  // Back at the front door later: the way to sign in comes by email, or by typing the address.
  await page.goto(at(FRONT, "/start/login"));
  await waitForHydration(page);
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Email me my sign-in page" }).click();
  await expect(page.getByText("Check your inbox")).toBeVisible();
  expect((await waitForEmail(email, /sign in/i)).text).toContain(at(`${slug}.meet.localhost`, "/login"));
  await page.getByLabel("Your organization’s address").fill(slug);
  await page.getByRole("button", { name: "Go to sign in" }).click();
  await page.waitForURL((url) => url.host === new URL(at(`${slug}.meet.localhost`)).host);

  // On another device, the administrator gets in without the password they never chose.
  const device = await (await page.context().browser()!.newContext()).newPage();
  await signInByLink(device, at(`${slug}.meet.localhost`, "/login"), email);
  await expect(device.locator("[data-needs]").first()).toBeVisible();
  await device.context().close();
});

test("a trial becomes a plan, and a plan that ends pauses the booking pages", async ({ page }) => {
  test.setTimeout(180_000);
  const slug = newSlug();
  const own = (path: string) => at(`${slug}.meet.localhost`, path);
  await prove(page, uniqueEmail("pay"));
  await page.getByLabel("Your name").fill("Maya Chen");
  await page.getByLabel("Organization name").fill(slug);
  await page.getByRole("button", { name: "Create organization" }).click();
  await page.waitForURL(own("/settings/welcome"));
  await page.goto(own("/settings/welcome?step=event"));
  await waitForHydration(page);
  await page.getByRole("button", { name: "Create event type" }).click();
  await page.waitForURL(own("/settings/welcome?step=invite"));

  await page.goto(own("/home"));
  const banner = page.locator("[data-trial-banner]");
  await expect(banner).toContainText("7 days left in your trial");
  await banner.getByRole("link", { name: "Add billing" }).click();
  await expect(page.getByTestId("billing-state")).toContainText("Trial");
  // Billing's place: in the Settings nav between Payments and Integrations, and in the command menu.
  const nav = await page.locator("[data-shell=panel]:visible [data-shell=nav] [data-shell=nav-item]").evaluateAll((els) => els.map((el) => el.getAttribute("href")));
  expect(nav.slice(nav.indexOf("/settings/payments"), nav.indexOf("/settings/integrations") + 1)).toEqual(["/settings/payments", "/settings/billing", "/settings/integrations"]);
  await page.locator("[data-shell=command-button]:visible").click();
  await page.getByRole("combobox").fill("billing");
  await expect(page.getByRole("option", { name: "Billing" })).toBeVisible();
  await page.keyboard.press("Escape");
  await waitForHydration(page);
  await expectAccessible(page);

  // The trial runs out: nobody can book, visitors get a neutral page, the administrator can still pay.
  await pool.query("UPDATE hosted_account SET trial_ends_at = now() - interval '1 hour' WHERE organization_id = $1", [slug]);
  const context = await page.context().browser()!.newContext();
  const visitor = await context.newPage();
  const { rows } = await pool.query("SELECT u.username, e.slug FROM event_type e JOIN \"user\" u ON u.id = e.owner_user_id WHERE e.organization_id = $1", [slug]);
  const booking = own(`/${rows[0].username}/${rows[0].slug}`);
  // The trial's end is cached for a moment.
  await expect(async () => {
    await visitor.goto(booking);
    await expect(visitor.getByRole("heading", { name: "Not taking bookings" })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 60_000 });
  // Asking a booker for a new time would send them to that page: the action is off and says why. Cancelling still works.
  const uid = await bookingIn(slug);
  const menu = page.getByRole("menu");
  const openMenu = async () => {
    await page.goto(own(`/bookings?booking=${uid}`));
    await page.locator("[data-shell=sheet-foot]").getByRole("button", { name: "More actions" }).click();
    await expect(menu).toBeVisible();
  };
  await openMenu();
  const reschedule = menu.getByRole("menuitem", { name: "Reschedule" });
  await expect(reschedule).toBeDisabled();
  await expect(reschedule).toHaveAccessibleDescription("Bookings are paused for this organization.");
  await expect(menu.locator("[data-locked-reason]")).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Cancel booking" })).toBeEnabled();
  // The reason is no menu item: a menu may hold it only without a role of its own.
  await expect(menu.locator("[data-locked-reason]")).toHaveAttribute("role", "none");
  // Contrast and the ARIA rules of the open menu, once it has faded in. The menu alone, as an open one hides the page behind it.
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity));
  const inMenu = await new AxeBuilder({ page }).include("[role=menu]").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(inMenu.passes.map((p) => p.id)).toContain("aria-required-children");
  expect(inMenu.violations.map((v) => v.id)).toEqual([]);
  await menu.getByRole("menuitem", { name: "Add billing" }).click();
  await page.waitForURL(own("/settings/billing"));
  await expect(page.getByTestId("billing-state")).toContainText("Paused");
  await waitForHydration(page);
  await page.getByText("Yearly", { exact: true }).click();
  await page.getByRole("button", { name: "Add billing" }).click();
  await page.getByRole("button", { name: "Pay", exact: true }).click();
  await page.waitForURL(own("/settings/billing?checkout=done"));
  await expect(page.getByTestId("billing-state")).toContainText("Active");
  await expect(banner).toHaveCount(0);
  await visitor.goto(booking);
  await expect(visitor.getByRole("heading", { name: "Not taking bookings" })).toHaveCount(0);
  // And a host can ask for a new time again.
  await openMenu();
  await expect(menu.locator("[data-locked-reason]")).toHaveCount(0);
  await reschedule.click();
  await expect(page.getByRole("alertdialog")).toContainText("pick a new time");
  await page.goto(own("/settings/billing"));

  // Cancelled in Stripe's portal: it runs to the end of what was paid for.
  await waitForHydration(page);
  await page.getByRole("button", { name: "Manage billing" }).click();
  await page.getByRole("button", { name: "Cancel plan" }).click();
  await page.getByRole("button", { name: "Return" }).click();
  await expect(page.getByTestId("billing-state")).toContainText("Ending");
  await context.close();
});

// Another site has the rest of the host, its own /_next included: a page that asks for anything there is broken or half loaded.
test("asks for nothing outside /start", async ({ page }) => {
  const outside: string[] = [];
  const loaded: string[] = [];
  await page.route(
    (url) => url.host === new URL(at(FRONT)).host,
    (route) => {
      const { pathname } = new URL(route.request().url());
      const own = pathname === "/start" || pathname.startsWith("/start/");
      (own ? loaded : outside).push(pathname);
      return own ? route.continue() : route.fulfill({ status: 404, contentType: "text/html", body: "Another site" });
    },
  );
  const failed: string[] = [];
  page.on("response", (res) => void (res.status() >= 400 && failed.push(`${res.status()} ${res.url()}`)));
  await prove(page, uniqueEmail("route"));
  await page.goto(at(FRONT, "/start/login"));
  await waitForHydration(page);
  await page.evaluate(() => document.fonts.ready);
  const icon = await page.locator('link[rel="icon"]').first().getAttribute("href");
  expect((await page.request.get(new URL(icon!, page.url()).href)).status(), icon!).toBe(200);
  expect(new URL(icon!, page.url()).pathname).toMatch(/^\/start\//);
  expect(loaded.some((path) => path.startsWith("/start/_next/static/"))).toBe(true);
  expect(outside).toEqual([]);
  expect(failed).toEqual([]);
});

test("works before the page's script has loaded", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  const email = uniqueEmail("nojs");
  const slug = newSlug();
  await page.goto(at(FRONT, "/start"));
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Code").fill("12");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("Enter the six digits")).toBeVisible();
  await page.getByLabel("Code").fill(await codeOf(email));
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Your name").fill("Noa Script");
  await page.getByLabel("Organization name").fill(slug);
  await page.getByRole("button", { name: "Create organization" }).click();
  await page.waitForURL(at(`${slug}.meet.localhost`, "/settings/welcome"));
  await context.close();
});

test("the sign-up host has its own pages and no others", async ({ request }) => {
  const get = async (path: string) => {
    const res = await request.get(at(FRONT, path), { maxRedirects: 0 });
    return [res.status(), res.headers().location ?? null];
  };
  expect(await get("/start")).toEqual([200, null]);
  expect(await get("/start/login")).toEqual([200, null]);
  expect((await get("/start/organization"))[0]).toBe(307);
  for (const path of ["/", "/signup"]) expect(await get(`${path}?billing=yearly`)).toEqual([307, at(FRONT, "/start?billing=yearly")]);
  for (const path of ["/home", "/login", "/settings/welcome", "/front_door/signup", "/start/front_door/signup", "/someone"]) expect((await get(path))[0], path).toBe(404);
  // And an organization's own host doesn't have them.
  expect((await request.get(at(base.hostname, "/front_door/signup"))).status()).toBe(404);
});

test("every screen that adds an account says what it does to the bill, only where it raises it", async ({ page }) => {
  test.setTimeout(240_000);
  const email = uniqueEmail("bea");
  const slug = newSlug();
  const host = `${slug}.meet.localhost`;
  await prove(page, email);
  await page.getByLabel("Your name").fill("Bea Billing");
  await page.getByLabel("Organization name").fill("Seat Co");
  await page.getByLabel("Address", { exact: true }).fill(slug);
  await expect(page.getByText(`${slug}.meet.localhost is free.`)).toBeVisible();
  await page.getByRole("button", { name: "Create organization" }).click();
  await page.waitForURL(at(host, "/settings/welcome"));

  const note = page.getByTestId("seat-bill-note");
  const sql = (text: string, values: unknown[] = []) => pool.query(text, values);
  const account = (set: string) => sql(`UPDATE hosted_account SET ${set} WHERE organization_id = $1`, [slug]);
  // Two more accounts in use: three, the plan's least, so one more goes past the seats billed.
  for (const name of ["Cy", "Di"]) {
    await sql(`INSERT INTO "user" (id, organization_id, name, email, email_verified) VALUES ($1, $2, $3, $4, true)`, [`${slug}-${name.toLowerCase()}`, slug, name, `${name.toLowerCase()}@${slug}.example.com`]);
  }
  await sql(`INSERT INTO "user" (id, organization_id, name, email, email_verified, disabled_at) VALUES ($1, $2, 'Ed Off', $3, true, now())`, [`${slug}-ed`, slug, `ed@${slug}.example.com`]);
  await sql(`INSERT INTO team (id, organization_id, name, slug) VALUES ($1, $2, 'Seat team', $1)`, [`${slug}-team`, slug]);
  const screens = [
    { href: "/settings/users?sheet=invite", text: /Someone without an account takes a seat when they accept/ },
    { href: `/teams/${slug}-team?tab=members&sheet=invite`, text: /Someone without an account takes a seat when they accept/ },
    { href: "/settings/welcome?step=invite", text: /Someone without an account takes a seat when they accept/ },
    { href: `/settings/users/${slug}-ed`, text: /Enabling the account takes a seat/ },
  ];
  const visit = async (href: string) => {
    await page.goto(at(host, href));
    await waitForHydration(page);
  };

  // A trial that has not chosen to pay yet: nothing to say.
  for (const s of screens) {
    await visit(s.href);
    await expect(note, s.href).toHaveCount(0);
  }
  // Paying at a price Stripe hasn't told yet: the line goes without an amount.
  await account(`subscription_status = 'active', current_period_end = now() + interval '20 days'`);
  await visit(screens[0].href);
  await expect(note).toHaveText("Someone without an account takes a seat when they accept, and your organization’s bill goes up.");
  await visit(screens[3].href);
  await expect(note).toHaveText("Enabling the account takes a seat, and your organization’s bill goes up.");
  // Paying at the subscription's own price: each screen says so, with that price and the proration.
  await account(`seat_amount = 1234, seat_currency = 'USD', seat_interval = interval`);
  for (const s of screens) {
    await visit(s.href);
    await expect(note, s.href).toHaveText(s.text);
    await expect(note, s.href).toContainText(/\$12\.34 a month.+pro rata on your next invoice/);
  }
  // A trial that leads to paying: from its end.
  await account(`subscription_status = 'trialing'`);
  await visit(screens[0].href);
  await expect(note).toContainText(/from the end of your trial on/);
  // Set to end, or within the seats billed: nothing.
  await account(`subscription_status = 'active', cancel_at_period_end = true`);
  await visit(screens[0].href);
  await expect(note).toHaveCount(0);
  await account(`cancel_at_period_end = false`);
  await sql(`UPDATE "user" SET disabled_at = now() WHERE id = $1`, [`${slug}-di`]);
  await visit(screens[0].href);
  await expect(note).toHaveCount(0);
});
