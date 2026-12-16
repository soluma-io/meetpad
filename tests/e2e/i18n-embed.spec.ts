import { expect, test } from "./fixtures";
import { configureProfile, createEventType, queryValue, signUpVerified } from "./helpers";
import { de, expectNoEnglish, makeGerman } from "./i18n";

test.describe.configure({ timeout: 120_000 });

test("a German host sees the embed sheet, each embed tab and the email embed in German", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const email = await signUpVerified(page, "Gerda Gastgeber", "i18nemb");
  const username = `dem${Date.now().toString(36)}`;
  await configureProfile(page, username, "Europe/Berlin");
  await createEventType(page, "Erstgespräch", { minNotice: "0" });
  const id = await queryValue<string>(
    'select e.id from event_type e join "user" u on u.id = e.owner_user_id where u.email = $1 and e.title = $2',
    [email, "Erstgespräch"],
  );
  expect(id).toBeTruthy();
  await makeGerman(email);
  const fixtures = ["Erstgespräch", "erstgespraech", "Gerda Gastgeber", email, username, "localhost", "meetpad", "MeetPad", "https://", "async", "embed.js"];
  const namespaces = ["embed", "eventTypes", "shell", "ui", "common"] as const;
  const sheet = page.locator('[data-shell="sheet"]');

  // The profile embed: the sheet's title, settings, preview and code.
  await page.goto("/event-types?embed=profile");
  await expect(sheet.getByRole("heading", { name: de("embed", "sheet.title") })).toBeVisible();
  await expect(sheet.getByLabel(de("embed", "code.embedCode"))).toBeVisible();
  await expect(sheet.getByText(de("embed", "settings.windowSize"))).toBeVisible();
  await expect(sheet.getByLabel(de("embed", "settings.width"))).toBeVisible();
  await expect(sheet.getByRole("radio", { name: de("embed", "code.format.link") })).toBeVisible();
  await expect(sheet.getByText(de("embed", "code.hint.html"))).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);

  // One event type: every tab, and the email embed.
  await page.goto(`/event-types?embed=eventType:${id}`);
  const tabs = sheet.getByRole("navigation", { name: de("embed", "sheet.embedType") });
  await expect(tabs.getByRole("link", { name: de("embed", "tabs.inline"), exact: true })).toBeVisible();
  await expect(sheet.getByLabel(de("embed", "settings.hideDetails"))).toBeVisible();
  await expect(sheet.getByText(de("embed", "settings.prefill"))).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);

  for (const tab of ["floating", "popup"] as const) {
    await tabs.getByRole("link", { name: de("embed", `tabs.${tab}`), exact: true }).click();
    await expect(sheet.getByText(de("embed", "settings.appearance"))).toBeVisible();
    await expect(sheet.getByLabel(de("embed", "settings.buttonText"))).toBeVisible();
    await expectNoEnglish(page, [...namespaces], fixtures);
  }

  await tabs.getByRole("link", { name: de("embed", "tabs.email"), exact: true }).click();
  await expect(tabs.getByRole("link", { name: de("embed", "tabs.email"), exact: true })).toHaveAttribute("aria-current", "page");
  await expect(sheet.getByLabel(de("embed", "panel.note"))).toBeVisible();
  await expect(sheet.getByRole("button", { name: de("embed", "copy.forEmail") })).toBeVisible();
  await expect(sheet.getByRole("button", { name: de("embed", "picker.previousWeek") })).toBeVisible();
  await expect(sheet.getByRole("group", { name: de("embed", "picker.days") })).toBeVisible();
  await expect(sheet.getByText(de("embed", "panel.preview"), { exact: true })).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);

  // The email's own words follow the host's language.
  const first = sheet.locator("[data-slot-start]").first();
  await expect(first).toBeVisible({ timeout: 30_000 });
  await first.click();
  await sheet.getByRole("button", { name: de("embed", "copy.html") }).click();
  const html = await page.evaluate(() => navigator.clipboard.readText().catch(() => ""));
  if (html) expect(html).toContain(de("embed", "email.seeAll"));
  await sheet.getByText(de("embed", "panel.showHtml")).click();
  await expect(sheet.getByLabel(de("embed", "panel.htmlLabel"))).toHaveValue(new RegExp(de("embed", "email.seeAll")));
});
