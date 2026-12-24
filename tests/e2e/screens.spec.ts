import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Browser, expect, type Page, test } from "./fixtures";
import { APP_ROUTES } from "./routes";
import { closeWorldPool, type Persona, seed, sql, TZ, type World } from "./world";

/**
 * Design compare screenshots for the organization pages and the view tabs. Skipped unless
 * COMPARE_DIR is set; it writes `<screen>-<width>-<light|dark>.png` there and nothing else:
 *   COMPARE_DIR=/some/folder npx playwright test tests/e2e/screens.spec.ts --project=chromium
 * Every screen is taken at 390, 768 and 1440 px, light and dark, of the organization world.ts
 * seeds. COMPARE_SET picks another set: `ia` (every main screen per role), `admin`
 * (administration and security), `map` (the command menu, the Settings nav, settings that are off)
 * `five` (screens of features that had only the API), or `all` (every page of routes.ts, for the contact
 * sheets that scripts/screenshots/contact-sheet.ts builds).
 */

const OUT = process.env.COMPARE_DIR ? path.resolve(process.env.COMPARE_DIR) : "";
/** COMPARE_WIDTHS and COMPARE_SCHEMES (comma lists) narrow the set, e.g. "390,1440" and "light". */
const only = <T extends string | number>(all: readonly T[], env: string | undefined): readonly T[] =>
  env ? all.filter((v) => env.split(",").map((x) => x.trim()).includes(String(v))) : all;
const WIDTHS = [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
].filter((w) => only<number>([390, 768, 1440], process.env.COMPARE_WIDTHS).includes(w.width));
const SCHEMES = only(["light", "dark"] as const, process.env.COMPARE_SCHEMES);
/** Below this width the panel is a drawer (the shell's `wide` breakpoint). */
const WIDE = 1024;

test.skip(!OUT, "Set COMPARE_DIR to take the design compare screenshots");
test.describe.configure({ mode: "serial" });

let world: World;

test.afterAll(closeWorldPool);

type Screen = {
  name: string;
  as: Persona;
  path: (w: World) => string;
  /** Open the panel drawer where the panel is not shown beside the page. */
  menu?: boolean;
  /** Only at these widths. */
  widths?: readonly number[];
  open?: (page: Page, w: World) => Promise<void>;
  /** Makes what the screen shows, before it opens (idempotent: it runs at each width and scheme). */
  prepare?: (w: World) => Promise<void>;
};

const SCREENS: Screen[] = [
  // The fourteen screens of the compare.
  { name: "member-home", as: "member", path: () => "/home" },
  { name: "admin-menu", as: "admin", path: () => "/home", menu: true },
  { name: "bookings-upcoming", as: "manager", path: () => "/bookings" },
  { name: "bookings-unconfirmed-chip", as: "manager", path: (w) => `/bookings?tab=unconfirmed&eventType=${w.teamType}` },
  { name: "event-types", as: "manager", path: () => "/event-types" },
  { name: "admin-teams", as: "admin", path: () => "/teams" },
  { name: "team-members-admin", as: "admin", path: (w) => `/teams/${w.team}?tab=members` },
  { name: "team-settings-manager", as: "manager", path: (w) => `/teams/${w.team}?tab=settings` },
  { name: "integrations-webhooks", as: "admin", path: () => "/settings/integrations?tab=webhooks" },
  { name: "integrations-apps", as: "admin", path: () => "/settings/integrations?tab=apps" },
  { name: "webhook-new", as: "admin", path: () => "/settings/integrations/webhooks/new" },
  { name: "app-page", as: "admin", path: (w) => `/settings/integrations/apps/${w.app}` },
  { name: "settings-apps-member", as: "member", path: () => "/settings/integrations" },
  { name: "join", as: "member", path: (w) => w.joinPath },
  // The rest of the organization's places, for the information architecture check.
  { name: "member-menu", as: "member", path: () => "/home", menu: true, widths: [390, 768] },
  { name: "manager-menu", as: "manager", path: (w) => `/teams/${w.team}`, menu: true },
  { name: "event-types-member", as: "member", path: () => "/event-types" },
  { name: "team-event-types-admin", as: "admin", path: (w) => `/teams/${w.team}` },
  { name: "team-schedules-admin", as: "admin", path: (w) => `/teams/${w.team}?tab=availability` },
  { name: "team-forms-admin", as: "admin", path: (w) => `/teams/${w.team}?tab=routing-forms` },
  { name: "team-attributes-admin", as: "admin", path: (w) => `/teams/${w.team}?tab=settings#member-attributes` },
  { name: "team-settings-admin", as: "admin", path: (w) => `/teams/${w.team}?tab=settings` },
  { name: "attribute-page", as: "admin", path: (w) => `/teams/${w.team}/attributes/${w.attribute}` },
  { name: "team-form", as: "admin", path: (w) => `/teams/${w.team}/routing-forms/${w.form}` },
  { name: "team-schedule", as: "admin", path: (w) => `/teams/${w.team}/schedules/${w.teamSchedule}` },
  { name: "routing-forms-manager", as: "manager", path: () => "/routing-forms" },
  { name: "bookings-team", as: "admin", path: (w) => `/bookings?team=${w.team}` },
  { name: "admin-users", as: "admin", path: () => "/settings/users" },
  { name: "admin-user-teams", as: "admin", path: (w) => `/settings/users/${w.ids.manager}` },
];

/** Opens the top bar's ⋮. */
async function barMenu(page: Page) {
  await page.locator("[data-shell=top-bar]").getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
}

/**
 * The information architecture set (COMPARE_SET=ia): every main screen for each role it differs
 * for, signed-out booker included. Named `<role>-<screen>`.
 */
const IA_SCREENS: Screen[] = [
  // Signed out: the public pages a booker sees, and the way in.
  { name: "booker-landing", as: "booker", path: () => "/" },
  { name: "booker-login", as: "booker", path: () => "/login" },
  { name: "booker-signup", as: "booker", path: () => "/signup" },
  { name: "booker-profile", as: "booker", path: (w) => `/${w.usernames.manager}` },
  { name: "booker-event", as: "booker", path: (w) => `/${w.usernames.manager}/intro` },
  { name: "booker-team", as: "booker", path: (w) => `/team/${w.teamSlug}` },
  // Member.
  { name: "member-home", as: "member", path: () => "/home" },
  { name: "member-menu", as: "member", path: () => "/home", menu: true, widths: [390] },
  { name: "member-bookings", as: "member", path: () => "/bookings" },
  { name: "member-event-types", as: "member", path: () => "/event-types" },
  { name: "member-routing-forms", as: "member", path: () => "/routing-forms" },
  { name: "member-availability", as: "member", path: () => "/availability" },
  { name: "member-troubleshooter", as: "member", path: () => "/availability/troubleshoot" },
  { name: "member-calendars", as: "member", path: () => "/availability/calendars" },
  { name: "member-time-off", as: "member", path: () => "/availability/time-off" },
  { name: "member-limits", as: "member", path: () => "/availability/limits" },
  { name: "member-settings", as: "member", path: () => "/settings" },
  { name: "member-settings-preferences", as: "member", path: () => "/settings/preferences" },
  { name: "member-settings-security", as: "member", path: () => "/settings/security" },
  { name: "member-settings-integrations", as: "member", path: () => "/settings/integrations" },
  { name: "member-settings-help", as: "member", path: () => "/settings/help" },
  // Manager: a member who runs a team.
  { name: "manager-home", as: "manager", path: () => "/home" },
  { name: "manager-menu", as: "manager", path: () => "/home", menu: true, widths: [390] },
  { name: "manager-bookings", as: "manager", path: () => "/bookings" },
  { name: "manager-event-types", as: "manager", path: () => "/event-types" },
  { name: "manager-event-type", as: "manager", path: (w) => `/event-types/${w.intro}` },
  { name: "manager-teams", as: "manager", path: () => "/teams" },
  { name: "manager-team", as: "manager", path: (w) => `/teams/${w.team}` },
  { name: "manager-team-menu", as: "manager", path: (w) => `/teams/${w.team}`, open: barMenu },
  { name: "manager-team-members", as: "manager", path: (w) => `/teams/${w.team}?tab=members` },
  { name: "manager-team-settings", as: "manager", path: (w) => `/teams/${w.team}?tab=settings` },
  { name: "manager-team-schedule", as: "manager", path: (w) => `/teams/${w.team}/schedules/${w.teamSchedule}` },
  // Admin.
  { name: "admin-home", as: "admin", path: () => "/home" },
  { name: "admin-menu", as: "admin", path: () => "/home", menu: true, widths: [390] },
  { name: "admin-teams", as: "admin", path: () => "/teams" },
  { name: "admin-team", as: "admin", path: (w) => `/teams/${w.team}` },
  { name: "admin-team-members", as: "admin", path: (w) => `/teams/${w.team}?tab=members` },
  { name: "admin-team-settings", as: "admin", path: (w) => `/teams/${w.team}?tab=settings` },
  { name: "admin-users", as: "admin", path: () => "/settings/users" },
  { name: "admin-user", as: "admin", path: (w) => `/settings/users/${w.ids.manager}` },
  { name: "admin-general", as: "admin", path: () => "/settings/general" },
  { name: "admin-access", as: "admin", path: () => "/settings/access" },
  { name: "admin-branding", as: "admin", path: () => "/settings/branding" },
  { name: "admin-integrations", as: "admin", path: () => "/settings/integrations" },
  { name: "admin-calendars", as: "admin", path: () => "/availability/calendars" },
  { name: "admin-settings", as: "admin", path: () => "/settings" },
];

/** Signs the admin in as the member (who allowed changes), so the screen shows the banner. */
async function signInAsMember(page: Page, changes = false) {
  await barMenu(page);
  await page.getByRole("menuitem", { name: /^Sign in as / }).click();
  const dialog = page.getByRole("dialog");
  if (changes) await dialog.getByRole("radio", { name: "Allow changes" }).check();
  await dialog.getByLabel("Reason").fill("Checking a booking");
  await dialog.getByRole("button", { name: /^Sign in as / }).click();
  await expect(page.getByText(/You’re signed in as/)).toBeVisible();
  await page.waitForLoadState("networkidle");
}

/**
 * The administration and security set (COMPARE_SET=admin): the audit log, Access with single
 * sign-on and the blocklist, the member page's menu with Sign in as, the impersonation banner,
 * the member's consent and the organization's calendar delegations.
 */
const ADMIN_SCREENS: Screen[] = [
  { name: "admin-audit-log", as: "admin", path: () => "/settings/audit-log" },
  { name: "admin-access", as: "admin", path: () => "/settings/access" },
  { name: "admin-access-sso-new", as: "admin", path: () => "/settings/access?sheet=sso-new" },
  { name: "admin-user-menu", as: "admin", path: (w) => `/settings/users/${w.ids.member}`, open: barMenu },
  { name: "admin-impersonating", as: "admin", path: (w) => `/settings/users/${w.ids.member}`, open: (page) => signInAsMember(page), widths: [390, 1440] },
  { name: "member-security", as: "member", path: () => "/settings/security" },
  { name: "admin-delegation", as: "admin", path: () => "/settings/integrations?tab=calendars" },
];

/** Opens the command menu from the nav's "Go to…" (the drawer is open by then on a phone). */
async function commandMenu(page: Page) {
  await page.locator("[data-shell=command-button]:visible").first().click();
  await expect(page.getByRole("dialog").getByRole("combobox")).toBeVisible();
}

/** Signs the admin in as the member with what the member allows set first, then opens a page as them. */
const asMember = (consent: "read" | "write", to: string) => async (page: Page, w: World) => {
  await sql(`UPDATE "user" SET impersonation_consent = $2 WHERE id = $1`, [w.ids.member, consent]);
  await page.reload();
  await signInAsMember(page, consent === "write");
  await page.goto(to);
  await page.waitForLoadState("networkidle");
};

/** Gives the member a copy of the team's managed event type (once), whose durations the template locks, and opens its Basics. */
async function lockedCopy(page: Page, w: World) {
  await sql(
    `INSERT INTO event_type (id, owner_user_id, parent_id, title, slug, duration_minutes, description)
     VALUES ('screens-' || $1, $1, $2, 'Product demo', 'product-demo', 30, 'A walk through the product.') ON CONFLICT DO NOTHING`,
    [w.ids.member, w.managedType],
  );
  await page.goto(`/event-types/screens-${w.ids.member}/basics`);
  await expect(page.locator("[data-shell=main] [data-locked-reason]:visible")).toHaveCount(1);
  await page.waitForLoadState("networkidle");
}

/** Has a booking the member hosts paid at another amount than the price (once), and opens Home. */
async function paymentToCheck(page: Page, w: World) {
  await sql(
    `INSERT INTO payment (id, booking_id, provider, external_id, amount, currency, status, hold_until, paid_at, expected_amount, expected_currency)
     SELECT 'screens-' || $1, b.id, 'stripe', 'cs_screens_' || $1, 4500, 'EUR', 'paid', now(), now(), 5000, 'EUR'
     FROM booking b JOIN booking_host bh ON bh.booking_id = b.id WHERE bh.user_id = $1 AND b.status = 'accepted' ORDER BY b.start_at DESC LIMIT 1
     ON CONFLICT DO NOTHING`,
    [w.ids.member],
  );
  await page.goto("/home");
  await expect(page.locator("[data-needs=payment]")).toHaveCount(1);
  await page.waitForLoadState("networkidle");
}

/**
 * The app map's own pieces (COMPARE_SET=map; docs/04-development/app-map.md): the command menu and
 * the Settings nav for each role, a member's settings while an admin is signed in as them, a copy of
 * a managed event type with settings that are off, and Home with a payment to check.
 */
const MAP_SCREENS: Screen[] = [
  ...(["member", "manager", "admin"] as const).flatMap((as): Screen[] => [
    { name: `${as}-command-menu`, as, path: () => "/home", menu: true, open: commandMenu, widths: [390, 1440] },
    { name: `${as}-settings-nav`, as, path: () => "/settings", menu: true, widths: [390, 1440] },
  ]),
  { name: "admin-as-member-look-profile", as: "admin", path: (w) => `/settings/users/${w.ids.member}`, open: asMember("read", "/settings"), widths: [390, 1440] },
  { name: "admin-as-member-look-preferences", as: "admin", path: (w) => `/settings/users/${w.ids.member}`, open: asMember("read", "/settings/preferences"), widths: [390, 1440] },
  { name: "admin-as-member-change-security", as: "admin", path: (w) => `/settings/users/${w.ids.member}`, open: asMember("write", "/settings/security"), widths: [390, 1440] },
  { name: "member-managed-copy-locked", as: "member", path: () => "/event-types", open: lockedCopy, widths: [390, 1440] },
  { name: "member-home-payment-to-check", as: "member", path: () => "/home", open: paymentToCheck, widths: [390, 1440] },
];

/**
 * The screens for features the server had before they had a screen (COMPARE_SET=five): reports, booking
 * changes, booking for someone, time off cover and team schedules, for each role that sees them.
 */
const FIVE_SCREENS: Screen[] = [
  { name: "report-menu-member", as: "member", path: () => "/bookings", open: barMenu, widths: [390, 1440] },
  { name: "report-own-member", as: "member", path: () => "/bookings?report=1", widths: [390, 1440] },
  { name: "report-team-view-manager", as: "manager", path: (w) => `/bookings?team=${w.team}&report=1`, widths: [390, 1440] },
  { name: "report-team-menu-manager", as: "manager", path: (w) => `/teams/${w.team}`, open: barMenu, widths: [390, 1440] },
  { name: "report-team-manager", as: "manager", path: (w) => `/teams/${w.team}?report=1`, widths: [390, 1440] },
  { name: "report-team-admin", as: "admin", path: (w) => `/teams/${w.team}?report=1`, widths: [390, 1440] },
];

/** The booking's sheet at any width: beside the list at 1440, opened from its row on a phone. */
async function bookingSheetMenu(page: Page, item?: string) {
  const sheet = page.locator("[data-shell=sheet]");
  if (!(await sheet.isVisible())) await page.getByRole("link", { name: /Onboarding with Lena Fischer/ }).click();
  await expect(async () => {
    await sheet.locator("[data-shell=sheet-foot]").getByRole("button", { name: "More actions" }).click();
    await expect(page.getByRole("menu")).toBeVisible({ timeout: 1000 });
  }).toPass();
  if (item) await page.getByRole("menuitem", { name: item }).click();
}

async function selectTwo(page: Page, then?: string) {
  await expect(async () => {
    await page.getByRole("checkbox", { name: /Selin Aydin/ }).click({ timeout: 1000 });
    await expect(page.getByTestId("bulk-bar")).toBeVisible({ timeout: 1000 });
  }).toPass();
  await page.getByRole("checkbox", { name: /Lena Fischer/ }).click();
  if (then) await page.getByTestId("bulk-bar").getByRole("button", { name: then }).click();
}

/** Booking changes (COMPARE_SET=changes): the sheet's new ⋮ items and dialogs, and selecting in the list. */
const CHANGES_SCREENS: Screen[] = [
  { name: "changes-sheet-menu-member", as: "member", path: () => "/bookings", open: (page) => bookingSheetMenu(page), widths: [390, 1440] },
  { name: "changes-location-member", as: "member", path: () => "/bookings", open: (page) => bookingSheetMenu(page, "Change location"), widths: [390, 1440] },
  {
    name: "changes-guests-member",
    as: "member",
    path: () => "/bookings",
    open: async (page) => {
      await bookingSheetMenu(page, "Add guests");
      await page.getByRole("alertdialog").getByRole("textbox").fill("kai.brandt@example.com\nmia.roth@example.com");
    },
    widths: [390, 1440],
  },
  { name: "changes-select-manager", as: "manager", path: (w) => `/bookings?team=${w.team}&select=1`, open: (page) => selectTwo(page), widths: [390, 1440] },
  { name: "changes-cancel-manager", as: "manager", path: (w) => `/bookings?team=${w.team}&select=1`, open: (page) => selectTwo(page, "Cancel (2)"), widths: [390, 1440] },
];

async function shoot(browser: Browser, screen: Screen) {
  for (const size of WIDTHS) {
    if (screen.widths && !screen.widths.includes(size.width)) continue;
    const phone = size.width < 600;
    for (const colorScheme of SCHEMES) {
      const context = await browser.newContext({
        viewport: size,
        deviceScaleFactor: phone ? 2 : 1,
        isMobile: phone,
        hasTouch: phone,
        colorScheme,
        timezoneId: TZ,
        locale: "en-US",
        storageState: world.state[screen.as],
      });
      const page = await context.newPage();
      try {
        await screen.prepare?.(world);
        const response = await page.goto(screen.path(world));
        expect(response?.status(), `${screen.name} answers`).toBeLessThan(400);
        await page.waitForLoadState("networkidle");
        if (screen.menu && size.width < WIDE) {
          await page.getByRole("button", { name: "Open menu" }).click();
          await expect(page.getByRole("dialog")).toBeVisible();
        }
        await screen.open?.(page, world);
        // The development overlay and the text caret are not part of the design.
        await page.addStyleTag({ content: "nextjs-portal{display:none!important} *{caret-color:transparent!important}" });
        await page.evaluate(() => document.fonts.ready);
        // The editor's preview fills in after its shell: shoot it drawn, not empty.
        if (await page.locator("#editor-preview").isVisible()) await page.locator("#editor-preview [data-preview-scale]").waitFor();
        await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity));
        await page.screenshot({ path: path.join(OUT, `${screen.name}-${size.width}-${colorScheme}.png`), animations: "disabled" });
      } finally {
        await context.close();
      }
    }
  }
}

test("seed the organization", async ({ browser }) => {
  test.setTimeout(240_000);
  mkdirSync(OUT, { recursive: true });
  world = await seed(browser);
});

test("administration extras", async () => {
  test.skip(process.env.COMPARE_SET !== "admin");
  await sql(`UPDATE "user" SET impersonation_consent = 'write' WHERE id = $1`, [world.ids.member]);
  await sql(
    `INSERT INTO blocklist_entry (id, kind, value, reason, created_by) VALUES ($1, 'domain', 'spam.example', 'Repeated fake bookings', $3), ($2, 'email', 'no-show@example.net', NULL, $3) ON CONFLICT DO NOTHING`,
    [randomUUID(), randomUUID(), world.ids.admin],
  );
});

/** Every page (COMPARE_SET=all), for the contact sheets: a drawer screen only where the drawer is the sidebar. */
const ALL_SCREENS: Screen[] = APP_ROUTES.map(({ name, as, path, menu }) => ({ name, as, path, menu, ...(menu && { widths: [390, 768] }) }));

/** The host's "+ Booking" sheet (COMPARE_SET=more): free times, Any time, and a manager's list of types. */
const MORE_SCREENS: Screen[] = [
  { name: "new-booking-member", as: "member", path: () => "/bookings?sheet=new", widths: [390, 1440] },
  {
    name: "new-booking-any-time-member",
    as: "member",
    path: () => "/bookings?sheet=new",
    open: async (page) => {
      await page.locator("[data-shell=sheet]").getByRole("switch", { name: "Any time" }).click();
      await expect(page.locator("[data-shell=sheet]").getByLabel("Day", { exact: true })).toBeVisible();
    },
    widths: [390, 1440],
  },
  { name: "new-booking-manager", as: "manager", path: () => "/bookings?sheet=new", widths: [390, 1440] },
];

/** A team type with no hosts, and a member's day off on the team's grid (made once, on the first screen that needs it). */
const NO_HOSTS_TYPE = randomUUID();
const dayOff = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(Date.now() + 2 * 86_400_000);
const FIX_SCREENS: Screen[] = [
  {
    name: "team-no-hosts-manager",
    as: "manager",
    path: (w) => `/teams/${w.team}/event-types/${NO_HOSTS_TYPE}`,
    prepare: async (w) => {
      await sql(
        `INSERT INTO event_type (id, owner_user_id, team_id, scheduling_type, title, slug, duration_minutes) VALUES ($1, $2, $3, 'round_robin', 'Discovery call', 'discovery-call', 30) ON CONFLICT DO NOTHING`,
        [NO_HOSTS_TYPE, w.ids.admin, w.team],
      );
    },
    open: async (page) => {
      if ((page.viewportSize()?.width ?? 0) < 1376) await page.getByRole("tab", { name: "Preview" }).click();
      await expect(page.getByText("Add a host to see times here")).toBeVisible();
    },
    widths: [390, 1440],
  },
  {
    name: "team-grid-time-off-manager",
    as: "manager",
    path: (w) => `/teams/${w.team}?tab=availability&view=week&date=${dayOff()}`,
    prepare: async (w) => {
      const day = dayOff();
      await sql(
        `INSERT INTO out_of_office (id, user_id, start_at, end_at, created_by_id) SELECT $1, $2, ($3::date)::timestamp AT TIME ZONE $4, ($3::date + 1)::timestamp AT TIME ZONE $4, $2
           WHERE NOT EXISTS (SELECT 1 FROM out_of_office WHERE user_id = $2 AND start_at = ($3::date)::timestamp AT TIME ZONE $4)`,
        [randomUUID(), w.ids.member, day, TZ],
      );
    },
    open: async (page) => {
      await expect(page.locator("[data-time-off]").first()).toBeVisible();
    },
    widths: [390, 1440],
  },
];

/** A team event type's schedule (TEAM-016): the team's schedule picked, a managed template, a team with none. */
const NO_SCHEDULES_TYPE = randomUUID();
const SCHEDULE_SCREENS: Screen[] = [
  {
    name: "team-type-schedule-manager",
    as: "manager",
    path: (w) => `/teams/${w.team}/event-types/${w.teamType}/availability`,
    open: async (page) => {
      await page.getByLabel("Availability schedule").click();
      await page.getByRole("option", { name: "Support rota" }).click();
      await expect(page.getByTestId("schedule-week")).toBeVisible();
    },
    widths: [390, 1440],
  },
  { name: "team-type-schedule-managed-admin", as: "admin", path: (w) => `/teams/${w.team}/event-types/${w.managedType}/availability`, widths: [390, 1440] },
  {
    name: "team-type-no-schedules-admin",
    as: "admin",
    path: (w) => `/teams/${w.otherTeam}/event-types/${NO_SCHEDULES_TYPE}/availability`,
    prepare: async (w) => {
      await sql(
        `INSERT INTO event_type (id, owner_user_id, team_id, scheduling_type, title, slug, duration_minutes) VALUES ($1, $2, $3, 'round_robin', 'Discovery call', 'discovery-call', 30) ON CONFLICT DO NOTHING`,
        [NO_SCHEDULES_TYPE, w.ids.admin, w.otherTeam],
      );
    },
    open: async (page) => {
      await expect(page.getByTestId("no-team-schedules")).toBeVisible();
    },
    widths: [390, 1440],
  },
];

/** Time off's "Send people to" (AVL-009): the member's field, an administrator in no team (off), a manager for a member, and the booking page's notice. */
const COVER_SCREENS: Screen[] = [
  {
    name: "time-off-cover-member",
    as: "member",
    path: () => "/availability/time-off?sheet=new",
    open: async (page) => {
      await expect(page.locator("[data-shell=sheet]").getByLabel("Send people to")).toBeVisible();
    },
    widths: [390, 1440],
  },
  {
    name: "time-off-cover-locked-admin",
    as: "admin",
    path: () => "/availability/time-off?sheet=new",
    open: async (page) => {
      await expect(page.locator("[data-shell=sheet] #time-off-cover-locked")).toBeVisible();
    },
    widths: [390, 1440],
  },
  {
    name: "time-off-cover-for-member-manager",
    as: "manager",
    path: (w) => `/teams/${w.team}?tab=availability&timeOff=${w.ids.member}&entry=new`,
    open: async (page) => {
      await expect(page.locator("[data-shell=sheet]").getByLabel("Send people to")).toBeVisible();
    },
    widths: [390, 1440],
  },
  {
    name: "away-notice-booker",
    as: "booker",
    path: (w) => `/${w.usernames.member}/coffee`,
    // Today and tomorrow away, sending people to the manager; the reason and the note must not show.
    prepare: async (w) => {
      await sql(
        `INSERT INTO out_of_office (id, user_id, start_at, end_at, reason, notes, forward_to_user_id, created_by_id)
           SELECT $1, $2, date_trunc('day', now() AT TIME ZONE $4) AT TIME ZONE $4, (date_trunc('day', now() AT TIME ZONE $4) + interval '2 days') AT TIME ZONE $4, 'sick', 'Clinic appointment', $3, $2
           WHERE NOT EXISTS (SELECT 1 FROM out_of_office WHERE user_id = $2 AND forward_to_user_id = $3)`,
        [randomUUID(), w.ids.member, w.ids.manager, TZ],
      );
    },
    open: async (page) => {
      await expect(page.locator("[data-away-notice]")).toBeVisible();
      await expect(page.locator("body")).not.toContainText(/Clinic appointment|Sick/);
    },
    widths: [390, 1440],
  },
];

const SETS: Record<string, Screen[]> = { schedules: SCHEDULE_SCREENS, cover: COVER_SCREENS, fixes: FIX_SCREENS, ia: IA_SCREENS, admin: ADMIN_SCREENS, all: ALL_SCREENS, map: MAP_SCREENS, five: FIVE_SCREENS, changes: CHANGES_SCREENS, more: MORE_SCREENS };
for (const screen of SETS[process.env.COMPARE_SET ?? ""] ?? SCREENS) {
  test(`screen ${screen.name}`, async ({ browser }) => {
    test.setTimeout(240_000); // a development server compiles each page on first use
    await shoot(browser, screen);
  });
}
