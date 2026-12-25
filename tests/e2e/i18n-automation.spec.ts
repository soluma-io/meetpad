import { expect, test } from "./fixtures";
import { configureProfile, createEventType, createTeamAsAdmin, pickOption, queryValue, signUpAs, signUpVerified, waitForHydration } from "./helpers";
import { de, expectNoEnglish, makeGerman } from "./i18n";

test.describe.configure({ timeout: 150_000 });

const URL_ONE = "https://1.1.1.1/hooks/meetpad";

test("a German admin sees routing forms, webhooks and workflows in German", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const email = await signUpAs(page, "admin", "Gerda Gastgeber", "i18nauto");
  const username = `aut${Date.now().toString(36)}`;
  await configureProfile(page, username, "Europe/Berlin");
  // Made in English: the data (names, titles, the address) stays as the host wrote it.
  await createEventType(page, "Erstgespräch", { minNotice: "0" });

  await page.goto("/routing-forms/new");
  await waitForHydration(page);
  await page.getByLabel("Name", { exact: true }).fill("Anfragen");
  await pickOption(page, page.locator("#newFieldType"), "Text");
  await page.getByRole("button", { name: "Add question" }).click();
  await page.locator("#f-label-0").fill("Firma");
  await page.locator("#f-key-0").fill("firma");
  await pickOption(page, page.locator("#fallback-kind"), "A custom message");
  await page.locator("#fallback-message").fill("Wir melden uns.");
  await page.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/routing-forms\/(?!new$)[^/]+$/);
  const formId = new URL(page.url()).pathname.split("/").at(-1)!;

  // A webhook for every booking on the server, made in Settings > Integrations.
  await page.goto("/settings/integrations/webhooks/new");
  await waitForHydration(page);
  await page.getByLabel("Endpoint URL").fill(URL_ONE);
  await pickOption(page, page.getByLabel("Covers"), "Every booking on this server");
  await page.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("Signing secret")).toHaveValue(/^whsec_/, { timeout: 15_000 });
  await page.locator("[data-shell=save-footer]").getByRole("link", { name: "Done" }).click();
  await expect(page).toHaveURL(/\/settings\/integrations\/webhooks\/(?!new$)[^/]+$/);
  const hookPath = new URL(page.url()).pathname;
  // A test ping puts one row in the delivery log, so the German log renders a row, not just its empty state.
  await waitForHydration(page);
  await page.getByRole("button", { name: "Send test" }).click();
  const pings = "select count(*)::text from webhook_delivery where webhook_id = $1 and trigger = $2";
  await expect.poll(() => queryValue<string>(pings, [hookPath.split("/").at(-1)!, "PING"]), { timeout: 15_000 }).toBe("1");

  await makeGerman(email);
  const fixtures = ["Anfragen", "Firma", "firma", "Wir melden uns.", "Erstgespräch", "erstgespraech", "Gerda Gastgeber", email, username, "localhost", "1.1.1.1/hooks/meetpad", URL_ONE, "24-hour reminder", "whsec_"];
  const namespaces = ["routingForms", "automation", "integrations", "shell", "ui", "common"] as const;
  const main = page.locator('[data-shell="main"]');
  const bar = page.locator('[data-shell="top-bar"]');

  // The list.
  await page.goto("/routing-forms");
  await expect(page).toHaveTitle(new RegExp(de("routingForms", "index.title")));
  await expect(bar.getByRole("heading", { name: de("routingForms", "index.title"), level: 1 })).toBeVisible();
  await expect(bar.getByRole("link", { name: de("routingForms", "index.new") })).toBeVisible();
  await expect(main.getByRole("link", { name: "Anfragen" })).toBeVisible();
  await expect(main.getByText("1 Frage")).toBeVisible();
  await expect(main.getByRole("switch", { name: "Anfragen nimmt Antworten an" })).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);

  // The questions, rules, responses and share tabs.
  await page.goto(`/routing-forms/${formId}`);
  await waitForHydration(page);
  await expect(page.locator("[data-shell=save-footer]").getByRole("button", { name: de("routingForms", "form.save") })).toBeVisible();
  await expect(page.locator('[data-shell="view-row"]').getByRole("link", { name: new RegExp(`^${de("routingForms", "form.tabQuestions")}`) })).toBeVisible();
  await expect(main.getByText(de("routingForms", "fields.heading"), { exact: true })).toBeVisible();
  await expect(main.getByRole("button", { name: de("routingForms", "fields.add") })).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);

  await page.goto(`/routing-forms/${formId}?tab=rules`);
  await waitForHydration(page);
  await expect(main.getByRole("heading", { name: de("routingForms", "rules.heading"), exact: true })).toBeVisible();
  await expect(main.getByRole("button", { name: de("routingForms", "rules.add") })).toBeVisible();
  await main.getByRole("button", { name: de("routingForms", "rules.add") }).click();
  await expect(main.getByRole("combobox", { name: de("routingForms", "rules.when") })).toContainText(de("routingForms", "rules.matchAll"));
  await expect(main.getByText(de("routingForms", "rules.rule").replace("{n}", "1"), { exact: true })).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);

  await page.goto(`/routing-forms/${formId}?tab=responses`);
  await expect(main.getByText(de("routingForms", "responses.empty"))).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);

  await page.goto(`/routing-forms/${formId}?tab=share`);
  await expect(main.getByText(de("routingForms", "share.publicLink"), { exact: true })).toBeVisible();
  await expect(main.getByText(de("routingForms", "share.headlessHint"))).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);

  // Settings > Integrations: the webhook list, then the webhook's page and its delivery log.
  await page.goto("/settings/integrations");
  await expect(bar.getByRole("heading", { name: de("integrations", "title"), level: 1 })).toBeVisible();
  await expect(main.getByText(de("integrations", "webhooks.description"))).toBeVisible();
  await expect(main.locator(`a[href="${hookPath}"]`)).toHaveAccessibleName(de("integrations", "webhooks.open").replace("{url}", "1.1.1.1/hooks/meetpad"));
  await expect(main.getByText(de("integrations", "webhooks.scope.organization"), { exact: true }).first()).toBeVisible();
  await expect(main.getByRole("link", { name: de("integrations", "webhooks.create") })).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);

  await page.goto(hookPath);
  await expect(page.getByLabel(de("integrations", "webhook.endpointLabel"))).toHaveValue(URL_ONE);
  await expect(page.getByLabel(de("integrations", "webhook.eventLabel").replace("{number}", "1"))).toHaveText(de("automation", "webhooks.triggerShort.BOOKING_CREATED"));
  await expect(page.getByRole("button", { name: de("integrations", "webhook.roll") })).toBeVisible();
  await expect(page.getByRole("button", { name: de("integrations", "webhook.sendTest") })).toBeVisible();
  await expect(page.locator("[data-shell=save-footer]").getByRole("button", { name: de("integrations", "webhook.save") })).toBeVisible();
  await expect(main.getByText(de("automation", "webhooks.log.testEvent"), { exact: true })).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);
  const sheet = page.locator('[data-shell="sheet"]');

  // The workflow panel and its sheet (an event type brings the 24-hour reminder).
  const eventTypeId = await queryValue<string>('select e.id from event_type e join "user" u on u.id = e.owner_user_id where u.email = $1 and e.title = $2', [email, "Erstgespräch"]);
  await page.goto(`/event-types/${eventTypeId}/workflows`);
  await expect(main.getByRole("heading", { name: de("automation", "workflows.panel.title") })).toBeVisible();
  await expect(main.getByText(de("automation", "workflows.panel.introEventType"))).toBeVisible();
  await expect(main.getByText("E-Mail an die Teilnehmer: 24 Std. vor dem Beginn")).toBeVisible();
  await expect(main.getByRole("switch", { name: "24-hour reminder ist aktiv" })).toBeVisible();
  await expectNoEnglish(page, [...namespaces], fixtures);

  await main.getByRole("link", { name: de("automation", "workflows.panel.newWorkflow") }).click();
  await expect(sheet.getByRole("heading", { name: de("automation", "workflows.sheet.newTitle") })).toBeVisible();
  await expect(sheet.getByLabel(de("automation", "workflows.sheet.name"))).toHaveValue(de("automation", "workflows.sheet.newTitle"));
  await expect(sheet.getByLabel(de("automation", "workflows.sheet.subject"))).toHaveValue("Erinnerung: {event_name} am {date}");
  await pickOption(page, sheet.locator("#wf-trigger-new"), de("automation", "server.triggerBookingCreated"));
  await expect(sheet.getByLabel(de("automation", "workflows.sheet.subject"))).toHaveValue(de("automation", "server.confirmedSubject"));
  await expect(sheet.getByLabel(de("automation", "workflows.sheet.message"))).toHaveValue(de("automation", "server.confirmedBody"));
  await expect(sheet.locator("[data-sheet-action]")).toContainText(de("automation", "workflows.sheet.save"));
  await expectNoEnglish(page, [...namespaces], [...fixtures, "{event_name}", "{host_name}", "{attendee_name}", "{attendee_email}", "{attendee_first_name}", "{attendee_last_name}", "{event_slug}", "{answer:<key>}", "{date}", "{time}", "{end_time}", "{timezone}", "{location}", "{booking_url}", "{cancel_url}", "{reschedule_url}", "{answers}"]);
});

test("?lang=en shows the automation pages in English for a German account", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const email = await signUpVerified(page, "Greta Gast", "i18nautolang");
  await makeGerman(email);
  await page.goto("/routing-forms?lang=en");
  await expect(page.getByRole("heading", { name: "Routing forms", level: 1 })).toBeVisible();
  await page.goto("/settings/webhooks?lang=en");
  await expect(page).toHaveURL(/\/settings\/integrations\?lang=en$/);
});

test("a team's new workflow takes a form's own first text when When is a form trigger, until the text is edited", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpAs(page, "admin", "Fiona Form", "formtext");
  const teamId = await createTeamAsAdmin(page, `Leads ${Date.now().toString(36)}`);
  await page.goto(`/teams/${teamId}?tab=workflows&workflow=new`);
  await waitForHydration(page);
  const sheet = page.locator('[data-shell="sheet"]');
  const subject = sheet.getByLabel("Subject");
  const message = sheet.getByLabel("Message");
  const reminder = /^Hi \{attendee_name\},/;
  await expect(subject).toHaveValue("Reminder: {event_name} on {date}");
  await expect(message).toHaveValue(reminder);

  // Each booking trigger has a text that is true for it; only "Before the event starts" is a reminder.
  await pickOption(page, sheet.locator("#wf-trigger-new"), "When a booking is confirmed");
  await expect(subject).toHaveValue("Confirmed: {event_name} on {date}");
  await expect(message).toHaveValue(/is confirmed\.\n\nHost: \{host_name\}\nLocation: \{location\}\nDetails: \{booking_url\}$/);
  await pickOption(page, sheet.locator("#wf-trigger-new"), "When a booking is cancelled");
  await expect(subject).toHaveValue("Cancelled: {event_name} on {date}");
  await expect(message).toHaveValue("Hi {attendee_name},\n\n{event_name} on {date} at {time} ({timezone}) was cancelled.");
  await pickOption(page, sheet.locator("#wf-trigger-new"), "Before the event starts");
  await expect(subject).toHaveValue("Reminder: {event_name} on {date}");
  await expect(message).toHaveValue(reminder);

  // Untouched, the text follows When, and uses only what a submission fills in.
  await pickOption(page, sheet.locator("#wf-trigger-new"), "Routing form submitted");
  await expect(subject).toHaveValue("Response to {event_name} on {date}");
  await expect(message).toHaveValue("Hello,\n\nThese answers to {event_name} were sent on {date} at {time} ({timezone}):\n\n{answers}");
  await pickOption(page, sheet.locator("#wf-trigger-new"), "Before the event starts");
  await expect(subject).toHaveValue("Reminder: {event_name} on {date}");
  await expect(message).toHaveValue(reminder);

  // An edited text is never touched; the subject nobody edited still follows.
  await message.fill("Thanks, {attendee_name}!");
  await pickOption(page, sheet.locator("#wf-trigger-new"), "Routing form submitted, no booking");
  await expect(subject).toHaveValue("Response to {event_name} on {date}");
  await expect(message).toHaveValue("Thanks, {attendee_name}!");

  await sheet.getByLabel("Name").fill("Lead follow-up");
  await sheet.locator("[data-sheet-action]").click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("link", { name: "Lead follow-up" })).toBeVisible();
  const saved = await queryValue<string>("select subject from workflow where name = $1", ["Lead follow-up"]);
  expect(saved).toBe("Response to {event_name} on {date}");

  // Saved without minutes (a form trigger has none): moved to a timed trigger, it starts at a day, never 0. Its words stay.
  await page.getByRole("link", { name: "Lead follow-up" }).click();
  await expect(sheet.getByLabel("Name")).toHaveValue("Lead follow-up");
  await pickOption(page, sheet.locator('[id^="wf-trigger-"]'), "Before the event starts");
  await expect(sheet.getByLabel("Minutes before")).toHaveValue("1440");
  await expect(subject).toHaveValue("Response to {event_name} on {date}");
  await expect(message).toHaveValue("Thanks, {attendee_name}!");
});
