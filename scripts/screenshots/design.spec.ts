import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Page, test } from "@playwright/test";
import { signAction } from "../../lib/security/signed-links";
import { execSql, firstSlotButton, pickFirstAvailableDay } from "../../tests/e2e/helpers";
import { midMorningZone, ROOT, seed, signUp } from "./demo";

/**
 * Redesign screenshots (not committed): every screen at 390, 768 and 1440, light and dark, into
 * DESIGN_SHOTS_DIR (default test-results/design). DESIGN_SCREENS=a,b limits the screens. DEMO_TZ=<zone> overrides the demo host zone.
 * The demo user is made an admin so the admin screens and the Administration item are captured.
 * Needs DATABASE_URL (or E2E_DATABASE_URL) in the environment: run after `set -a && . ./.env && set +a`.
 */
const USER = process.env.DEMO_USER ?? "dana";
const EMAIL = `${USER}@demo.meetpad.test`;
const OUT = path.resolve(ROOT, process.env.DESIGN_SHOTS_DIR ?? "test-results/design");
const ONLY = process.env.DESIGN_SCREENS?.split(",").map((s) => s.trim()).filter(Boolean);
const TZ = process.env.DEMO_TZ ?? midMorningZone();
const VIEWPORTS = [{ width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }];
const SCHEMES = ["light", "dark"] as const;

const firstHref = async (page: Page, list: string, selector: string) => {
  await page.goto(list);
  return (await page.locator(selector).first().getAttribute("href")) ?? list;
};
type Screen = { name: string; guest?: boolean; path: (page: Page) => Promise<string>; open?: (page: Page) => Promise<void> };
const at = (p: string) => async () => p;
const rows = async <T,>(text: string, values: unknown[] = []): Promise<T[]> => {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL, max: 1 });
  try {
    return (await pool.query(text, values)).rows as T[];
  } finally {
    await pool.end();
  }
};
const bookingUid = async (status: "pending" | "accepted") => {
  const [row] = await rows<{ uid: string; id: string }>(
    `SELECT b.uid, b.id FROM booking b JOIN "user" u ON u.id = b.organizer_id WHERE u.email = $1 AND b.status = $2 ORDER BY (b.start_at > now()) DESC, b.start_at LIMIT 1`,
    [EMAIL, status],
  );
  if (!row) throw new Error(`No ${status} booking for ${EMAIL}`);
  return row;
};
/** Someone other than the demo user, for a user's page with its admin actions. */
const otherUser = async () => {
  const [row] = await rows<{ id: string }>(`SELECT id FROM "user" WHERE email <> $1 ORDER BY created_at LIMIT 1`, [EMAIL]);
  if (!row) throw new Error("No other account to show");
  return row.id;
};
const SCREENS: Screen[] = [
  { name: "home", path: at("/home") },
  { name: "bookings", path: at("/bookings") },
  { name: "event-types", path: at("/event-types") },
  { name: "embed-sheet", path: at("/event-types?embed=profile") },
  {
    name: "embed-email",
    path: async () => {
      const [row] = await rows<{ id: string }>(
        `SELECT e.id FROM event_type e JOIN "user" u ON u.id = e.owner_user_id WHERE u.email = $1 AND e.team_id IS NULL AND e.slug = 'demo'`,
        [EMAIL],
      );
      return `/event-types?embed=eventType:${row?.id ?? ""}&embedTab=email`;
    },
  },
  { name: "event-type-editor", path: (p) => firstHref(p, "/event-types", 'main a[href^="/event-types/"]:not([href$="/new"])') },
  { name: "event-type-new", path: at("/event-types/new") },
  { name: "availability", path: at("/availability") },
  { name: "troubleshoot", path: at("/availability/troubleshoot") },
  { name: "teams-index", path: at("/admin/teams") },
  { name: "teams", path: (p) => firstHref(p, "/admin/teams", 'main a[href^="/teams/"]') },
  { name: "team-members", path: async (p) => `${await firstHref(p, "/admin/teams", 'main a[href^="/teams/"]')}?tab=members` },
  { name: "team-availability", path: async (p) => `${await firstHref(p, "/admin/teams", 'main a[href^="/teams/"]')}?tab=availability` },
  { name: "routing-forms", path: at("/routing-forms") },
  { name: "routing-form", path: async (p) => `${await firstHref(p, "/routing-forms", 'main a[href^="/routing-forms/"]:not([href$="/new"])')}?tab=rules` },
  { name: "routing-form-questions", path: (p) => firstHref(p, "/routing-forms", 'main a[href^="/routing-forms/"]:not([href$="/new"])') },
  { name: "calendars", path: at("/availability/calendars") },
  { name: "calendar-connect", path: at("/availability/calendars?sheet=connect") },
  { name: "time-off", path: at("/availability/time-off") },
  { name: "limits", path: at("/availability/limits") },
  { name: "apps", path: at("/settings?tab=integrations") },
  { name: "webhooks", path: at("/admin/integrations") },
  {
    name: "webhook-deliveries",
    path: async () => {
      const [row] = await rows<{ id: string }>(`SELECT w.id FROM webhook w JOIN "user" u ON u.id = w.owner_user_id WHERE u.email = $1 ORDER BY w.created_at LIMIT 1`, [EMAIL]);
      return `/admin/integrations/webhooks/${row?.id ?? ""}`;
    },
  },
  { name: "settings", path: at("/settings") },
  { name: "account-menu", path: at("/home"), open: async (p) => { await p.getByRole("button", { name: /account menu/i }).first().click({ timeout: 5000 }).catch(() => undefined); } },
  // Configuration pages (rule 13), compared with designs/config-page.
  { name: "config-settings", path: at("/settings") },
  { name: "config-settings-region", path: at("/settings?tab=region") },
  { name: "config-settings-appearance", path: at("/settings?tab=appearance") },
  { name: "config-settings-booking", path: at("/settings?tab=booking") },
  { name: "config-settings-danger", path: at("/settings?tab=danger") },
  // Administration (rules 14 and 15): Users and Branding with their tabs, and one user's page.
  { name: "config-admin-users", path: at("/admin/users") },
  { name: "config-admin-users-signups", path: at("/admin/users?tab=signups") },
  { name: "config-admin-user", path: async () => `/admin/users/${await otherUser()}` },
  { name: "config-admin-user-security", path: async () => `/admin/users/${await otherUser()}?tab=security` },
  { name: "config-admin-branding", path: at("/admin/branding") },
  { name: "config-admin-branding-theme", path: at("/admin/branding?tab=theme") },
  { name: "config-admin-branding-emails", path: at("/admin/branding?tab=emails") },
  { name: "config-admin-branding-pages", path: at("/admin/branding?tab=pages") },
  { name: "config-team-settings", path: async (p) => `${await firstHref(p, "/admin/teams", 'main a[href^="/teams/"]')}?tab=settings` },
  { name: "booking", guest: true, path: at(`/${USER}/demo`) },
  {
    name: "booking-form",
    guest: true,
    path: at(`/${USER}/demo`),
    open: async (p) => {
      await pickFirstAvailableDay(p);
      await (await firstSlotButton(p)).click();
    },
  },
  { name: "user-page", guest: true, path: at(`/${USER}`) },
  { name: "manage-booking", guest: true, path: async () => `/booking/${(await bookingUid("accepted")).uid}` },
  {
    name: "decide",
    guest: true,
    path: async () => {
      const { uid, id } = await bookingUid("pending");
      const expiresAt = Date.now() + 24 * 3_600_000;
      const secret = process.env.AUTH_SECRET;
      if (!secret) throw new Error("AUTH_SECRET is required to sign the decide link");
      const sig = signAction(secret, { subject: id, action: "accept", expiresAt });
      return `/booking/${uid}/decide?action=accept&exp=${expiresAt}&sig=${sig}`;
    },
  },
  { name: "login", guest: true, path: at("/login") },
];

// DESIGN_LOCALE=de: the demo user's language is German and guests browse with a German browser.
const GERMAN = process.env.DESIGN_LOCALE === "de";
const BROWSER_LOCALE = GERMAN ? "de-DE" : "en-US";

test("design screenshots", async ({ browser }) => {
  test.setTimeout(900_000);
  mkdirSync(OUT, { recursive: true });
  seed("--reset", EMAIL, USER);
  const setup = await browser.newContext({ timezoneId: TZ, locale: BROWSER_LOCALE });
  await signUp(await setup.newPage(), "Dana Ortiz", EMAIL);
  await execSql(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [EMAIL]);
  if (GERMAN) await execSql(`UPDATE "user" SET locale = 'de' WHERE email = $1`, [EMAIL]);
  seed(EMAIL, USER, TZ);
  execFileSync("npx", ["tsx", "--env-file=.env", "scripts/screenshots/design-seed.ts", EMAIL], { cwd: ROOT, stdio: "inherit" });
  const storageState = await setup.storageState();
  await setup.close();
  for (const screen of SCREENS.filter((s) => !ONLY?.length || ONLY.includes(s.name))) {
    for (const viewport of VIEWPORTS) {
      for (const colorScheme of SCHEMES) {
        const context = await browser.newContext({
          viewport,
          deviceScaleFactor: 1,
          colorScheme,
          timezoneId: TZ,
          locale: BROWSER_LOCALE,
          storageState: screen.guest ? undefined : storageState,
        });
        const page = await context.newPage();
        await page.goto(await screen.path(page));
        await page.waitForLoadState("networkidle");
        await screen.open?.(page);
        await page.addStyleTag({ content: "nextjs-portal{display:none!important} *{caret-color:transparent!important}" });
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: path.join(OUT, `${screen.name}-${viewport.width}-${colorScheme}.png`), animations: "disabled" });
        await context.close();
      }
    }
  }
});
