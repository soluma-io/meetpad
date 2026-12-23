import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { expect, test } from "./fixtures";
import { configureProfile, execSql, pickOption, queryValue, signUpVerified, waitForHydration } from "./helpers";
import { de, expectNoEnglish } from "./i18n";

test.describe.configure({ timeout: 180_000 });

test("an English host picks Deutsch in Settings and finds settings, calendars and the apps acting for them in German", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const email = await signUpVerified(page, "Erika Mustermann", "i18nsettings");
  const username = `tse${Date.now().toString(36)}`;
  await configureProfile(page, username, "Europe/Berlin");
  const fixtures = [email, username, "Erika Mustermann", "localhost", "Europe Berlin", "Europe/Berlin", "Deutsch", "English", "CalDAV", "iCloud", ".ics"];
  const namespaces = ["settings", "shell", "ui", "common"] as const;
  const bar = page.locator('[data-shell="top-bar"]');

  // The release-notes path: Preferences > Language -> Deutsch, saved on change, and the page follows at once.
  await page.goto("/settings/preferences");
  await waitForHydration(page);
  await expect(bar.getByRole("heading", { level: 1 })).toHaveText("Preferences");
  await pickOption(page, page.getByRole("combobox", { name: "Language" }), "Deutsch");
  // Not expectSaved: the save re-renders the page in German, which can clear the English "Saved."
  // before it is read. The German heading below is the proof that the language was saved.
  await expect(page.locator("main form[data-saving]")).toHaveCount(0);
  await expect(bar.getByRole("heading", { level: 1 })).toHaveText(de("settings", "nav.sections.preferences"), { timeout: 30_000 });
  await expect(page).toHaveTitle(new RegExp(de("settings", "nav.sections.preferences")));
  await expect(page.getByText(de("settings", "profile.languageDescription"))).toBeVisible();
  await expect(page.getByText(de("settings", "profile.weekDescription"))).toBeVisible();
  await expect(page.getByText(/^GMT\+\d.* · jetzt \d/)).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);

  // The week-start names come from Intl, in German.
  await page.getByRole("combobox", { name: de("settings", "profile.weekLabel") }).click();
  await expect(page.getByRole("option", { name: "Sonntag" })).toBeVisible();
  await expect(page.getByRole("option", { name: "Montag" })).toBeVisible();
  await page.keyboard.press("Escape");

  // The other sections, then the account's deletion on Profile.
  const sections = page.locator("[data-shell=panel]").first();
  for (const section of ["help", "profile"] as const) {
    await sections.getByRole("link", { name: de("settings", `nav.sections.${section}`), exact: true }).click();
    await expect(bar.getByRole("heading", { level: 1 })).toHaveText(de("settings", `nav.sections.${section}`));
    await expectNoEnglish(page, [...namespaces], fixtures);
  }
  await expect(page.getByText(de("settings", "profile.groupDescription"))).toBeVisible();
  await expect(page.getByText(de("settings", "profile.dangerDescription"))).toBeVisible();
  await page.getByRole("button", { name: de("settings", "account.trigger") }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("heading", { name: de("settings", "account.title") })).toBeVisible();
  await expect(dialog.getByText(de("settings", "account.body"))).toBeVisible();
  await expect(dialog.getByLabel(de("settings", "account.confirmLabel").replace("{email}", email))).toBeVisible();
  await dialog.getByLabel(de("settings", "account.confirmLabel").replace("{email}", email)).fill("falsch@example.org");
  await dialog.getByRole("button", { name: de("settings", "account.confirm") }).click();
  await expect(dialog.getByText(de("settings", "server.doesntMatch"))).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole("button", { name: de("settings", "account.cancel") }).click();

  // Calendars: the empty page, then the connect sheet in each of its three ways.
  await page.goto("/availability/calendars");
  await expect(page).toHaveTitle(new RegExp(de("settings", "meta.calendars")));
  await expect(page.getByRole("heading", { name: de("settings", "calendars.emptyTitle") })).toBeVisible();
  await expect(page.getByText(de("settings", "calendars.empty"))).toBeVisible();
  await expect(bar.getByRole("link", { name: de("settings", "calendars.add") })).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);
  await page.goto("/availability/calendars?sheet=connect&how=caldav");
  const sheet = page.getByRole("complementary", { name: de("settings", "connect.title") });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText(de("settings", "connect.presets.icloud"))).toBeVisible();
  await expect(sheet.getByLabel(de("settings", "connect.serverUrl"))).toBeVisible();
  await expect(sheet.getByLabel(de("settings", "connect.password"))).toBeVisible();
  await expect(sheet.getByText(de("settings", "connect.passwordHint"))).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);
  await page.goto("/availability/calendars?sheet=connect&how=feed");
  await expect(page.getByText(de("settings", "connect.feedHint"))).toBeVisible();
  await expect(page.getByLabel(de("settings", "connect.feedLabel"))).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);
  await page.goto("/availability/calendars?sheet=connect&how=signin");
  await expect(page.getByText(de("settings", "connect.noProviders"))).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);

  // A completed connect: the success banner on the calendars page is German too.
  const feedServer = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/calendar" });
    res.end("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//e2e//EN\r\nEND:VCALENDAR");
  });
  await new Promise<void>((resolve) => feedServer.listen(5298, resolve));
  try {
    await page.goto("/availability/calendars?sheet=connect&how=feed");
    await page.getByLabel(de("settings", "connect.feedLabel")).fill(`http://${process.env.E2E_HOST_FROM_APP ?? "localhost"}:5298/feed.ics`);
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page.getByText(de("settings", "server.feedAdded"))).toBeVisible({ timeout: 30_000 });
    await expectNoEnglish(page, [...namespaces], [...fixtures, "5298", "feed.ics"]);
  } finally {
    await new Promise<void>((resolve) => feedServer.close(() => resolve()));
  }

  // Settings > Apps: an app an admin installed has acted for this person, and a webhook covers their bookings.
  const userId = await queryValue<string>('select id from "user" where email = $1', [email]);
  const appId = randomUUID();
  const secret = randomBytes(32).toString("base64url");
  const hookId = randomUUID();
  const appName = `Planer ${appId.slice(0, 6)}`;
  await execSql("insert into app (id, name, secret_hash, scopes) values ($1, $2, $3, $4)", [
    appId,
    appName,
    createHash("sha256").update(secret).digest("hex"),
    ["profile:read", "bookings:read"],
  ]);
  await execSql("insert into webhook (id, owner_user_id, url, encrypted_secret, triggers) values ($1, $2, $3, $4, $5)", [
    hookId,
    userId,
    "https://hooks.example.org/meetpad/secret-path?token=abc",
    "sealed",
    ["BOOKING_CREATED"],
  ]);
  try {
    const me = await request.get("/api/v1/me", { headers: { authorization: `Bearer mp_app_${appId}_${secret}`, "meetpad-act-as": email } });
    expect(me.status()).toBe(200);

    await page.goto("/settings/integrations");
    await expect(page).toHaveTitle(new RegExp(de("settings", "nav.sections.integrations")));
    await expect(page.getByRole("navigation", { name: de("settings", "nav.label") }).getByRole("link", { name: de("settings", "nav.sections.integrations"), exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { name: de("apps", "settings.appsTitle") })).toBeVisible();
    await expect(page.getByText(de("apps", "settings.appsDescription"))).toBeVisible();
    const app = page.getByRole("table", { name: de("apps", "settings.appsTable") }).getByRole("row").filter({ hasText: appName });
    // Last used: a date and time, not "Nie".
    await expect(app).not.toContainText(de("apps", "settings.never"));
    const hook = page.getByRole("table", { name: de("apps", "settings.webhooksTable") }).getByRole("row").filter({ hasText: "hooks.example.org" });
    await expect(hook).toContainText(de("apps", "settings.scope.person"));
    await expect(page.getByRole("main")).not.toContainText("secret-path");
    await expect(page.getByText(de("apps", "settings.readOnly"))).toBeVisible();
    await expectNoEnglish(page, [...namespaces, "apps"], [...fixtures, appName, "hooks.example.org"]);
  } finally {
    await execSql("update app set revoked_at = now() where id = $1", [appId]);
    await execSql("delete from webhook where id = $1", [hookId]);
  }
});
