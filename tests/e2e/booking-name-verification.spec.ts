import { expect, test } from "./fixtures";
import { configureProfile, createEventType, firstSlotButton, guardBrowserErrors, pickFirstAvailableDay, queryValue, signUpVerified, waitForHydration } from "./helpers";
import { uniqueEmail, waitForEmail, waitForEmailLink } from "./mailpit";

/**
 * The booking form for an event type that splits the name field (EVT-009) and verifies the
 * booker's email with an emailed code (EVT-022): first and last name, the code from the email
 * (a wrong one is refused inline), and a reschedule that needs no new code.
 */

guardBrowserErrors();

const MANAGE_LINK = /https?:\/\/[^\s)]+\/booking\/[A-Za-z0-9_-]+\?token=[A-Za-z0-9_%-]+/;

/** The six digits of the newest code email to `email` (the subject carries them). */
async function codeFor(email: string): Promise<string> {
  const mail = await waitForEmail(email, /^Your booking code: \d{6}$/);
  return /(\d{6})$/.exec(mail.subject)![1];
}

test("split name and email code: book with the code, reschedule without one", async ({ page, browser }) => {
  const hostEmail = await signUpVerified(page, "Nina Names", "names");
  const username = `nina${Date.now().toString(36)}`;
  await configureProfile(page, username, "Europe/Istanbul");
  await createEventType(page, "Intro call", { minNotice: "0" });
  // Both switches in the editor: Booking form, then Privacy & security; one Save keeps both.
  await page.getByRole("link", { name: "Intro call", exact: true }).click();
  await expect(page).toHaveURL(/\/basics$/);
  await waitForHydration(page);
  const sections = page.getByRole("navigation", { name: "Event type settings" });
  await sections.getByRole("link", { name: "Booking form", exact: true }).click();
  await page.getByLabel("Ask for first and last name").check();
  await sections.getByRole("link", { name: "Privacy & security", exact: true }).click();
  await page.getByLabel("Confirm the email with a code").check();
  await page.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Event type saved." })).toBeVisible();
  expect(
    await queryValue<string>(
      `SELECT split_name::text || '|' || requires_booker_email_verification::text FROM event_type
         WHERE slug = 'intro-call' AND owner_user_id = (SELECT id FROM "user" WHERE email = $1)`,
      [hostEmail],
    ),
  ).toBe("true|true");

  const context = await browser.newContext({ timezoneId: "Europe/Istanbul", locale: "en-GB" });
  const guest = await context.newPage();
  const email = uniqueEmail("verify");
  // `?name=` still prefills: split into first and last name on the first space.
  await guest.goto(`/${username}/intro-call?name=${encodeURIComponent("Ada King")}`);
  await pickFirstAvailableDay(guest);
  await (await firstSlotButton(guest)).click();
  await expect(guest.getByLabel("Your name")).toHaveCount(0);
  await expect(guest.getByLabel("First name")).toHaveValue("Ada");
  await expect(guest.getByLabel("Last name")).toHaveValue("King");
  await guest.getByLabel("Last name").fill("Lovelace");
  await guest.getByLabel("Email", { exact: true }).fill(email);
  await expect(guest.getByText("We email you a code to check your address before the booking is made.")).toBeVisible();

  // First press sends the code and asks for it.
  await guest.getByRole("button", { name: "Confirm booking" }).click();
  const codeField = guest.getByLabel("Code from the email");
  await expect(codeField).toBeVisible();
  await expect(guest.getByText(`We sent a six-digit code to ${email}.`, { exact: false })).toBeVisible();
  const code = await codeFor(email);

  // A wrong code is refused next to the field, and the form keeps what was typed.
  const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
  await codeField.fill(wrong);
  await guest.getByRole("button", { name: "Confirm booking" }).click();
  await expect(guest.getByText("That code is not right or has expired.")).toBeVisible();
  await expect(guest.getByLabel("Last name")).toHaveValue("Lovelace");

  await codeField.fill(code);
  await guest.getByRole("button", { name: "Confirm booking" }).click();
  await expect(guest.getByRole("heading", { name: "You are scheduled" })).toBeVisible();

  const stored = await queryValue<string>(
    `SELECT a.name || '|' || a.first_name || '|' || a.last_name FROM attendee a JOIN booking b ON b.id = a.booking_id
       WHERE a.email = $1 AND NOT a.is_guest AND b.status = 'accepted'`,
    [email],
  );
  expect(stored).toBe("Ada Lovelace|Ada|Lovelace");

  // A reschedule carries the manage token: the name parts come from the booking and no code is asked for.
  const manageLink = await waitForEmailLink(email, /^Confirmed: Intro call/, MANAGE_LINK);
  await guest.goto(manageLink);
  await guest.getByRole("link", { name: "Reschedule" }).click();
  await expect(guest.getByText(/Rescheduling your booking from/)).toBeVisible();
  // Next month: whole working days. Late in the host's day, today has one time left and it takes the second.
  await guest.getByRole("button", { name: "Next month" }).click();
  await pickFirstAvailableDay(guest);
  await guest.locator('section[aria-label="Choose a time"] li button').nth(1).click();
  await expect(guest.getByLabel("First name")).toHaveValue("Ada");
  await expect(guest.getByLabel("Last name")).toHaveValue("Lovelace");
  await expect(guest.getByLabel("Code from the email")).toHaveCount(0);
  // The token stands in for a code only for the booking's own address.
  await guest.getByLabel("Email", { exact: true }).fill(uniqueEmail("other"));
  await expect(guest.getByText("We email you a code to check your address before the booking is made.")).toBeVisible();
  await guest.getByLabel("Email", { exact: true }).fill(email);
  await expect(guest.getByText("We email you a code to check your address before the booking is made.")).toHaveCount(0);
  await guest.getByRole("button", { name: "Confirm new time" }).click();
  await expect(guest.getByRole("heading", { name: "You are scheduled" })).toBeVisible();
  await waitForEmail(email, /^Rescheduled: Intro call/);
  await context.close();

  await page.goto("/bookings");
  await expect(page.getByText("Intro call with Ada Lovelace").first()).toBeVisible();
});
