import { createServer, type Server } from "node:http";
import { type Browser, expect, type Page, test } from "./fixtures";
import { configureProfile, createEventType, execSql, guardBrowserErrors, pickOption, signUpVerified } from "./helpers";
import { uniqueEmail, waitForEmail } from "./mailpit";

/**
 * M2 flows against a real CalDAV server (Radicale from docker-compose.dev.yml, or the URL in
 * E2E_CALDAV_URL) and a local ICS feed. Google/Microsoft/Zoom need real OAuth apps and are
 * covered by contract and integration tests instead.
 */

guardBrowserErrors();

const CALDAV = process.env.E2E_CALDAV_URL ?? "http://localhost:5232";
/** How the app reaches this machine (differs when the app runs in a container). */
const HOST_FROM_APP = process.env.E2E_HOST_FROM_APP ?? "localhost";
const CALDAV_FROM_APP = process.env.E2E_CALDAV_APP_URL ?? CALDAV;
const AUTH = `Basic ${Buffer.from("host:hostpass").toString("base64")}`;
const HOST_TZ = "Europe/Istanbul";

async function dav(method: string, path: string, body?: string, headers: Record<string, string> = {}) {
  return fetch(`${CALDAV}${path}`, { method, headers: { authorization: AUTH, ...headers }, body });
}

/** Removes every calendar of the Radicale test user, then creates one fresh calendar. */
async function freshCalendar(name: string): Promise<string> {
  const list = await (await dav("PROPFIND", "/host/", undefined, { depth: "1" })).text();
  for (const href of [...list.matchAll(/<(?:\w+:)?href>([^<]+)<\/(?:\w+:)?href>/g)].map((m) => m[1])) {
    if (href !== "/host/" && href.startsWith("/host/")) await dav("DELETE", href);
  }
  const path = `/host/${name}/`;
  const mk = await dav(
    "MKCALENDAR",
    path,
    `<?xml version="1.0"?><C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:set><D:prop><D:displayname>${name}</D:displayname></D:prop></D:set></C:mkcalendar>`,
    { "content-type": "application/xml" },
  );
  expect(mk.status).toBe(201);
  return path;
}

async function calendarObjects(path: string): Promise<string[]> {
  const list = await (await dav("PROPFIND", path, undefined, { depth: "1" })).text();
  return [...list.matchAll(/<(?:\w+:)?href>([^<]+\.ics)<\/(?:\w+:)?href>/g)].map((m) => m[1]);
}

/** A weekday at least 3 days ahead (host's zone), as { iso: "YYYY-MM-DD", label: "Monday, October 5, 2026" }. */
function targetDay() {
  const d = new Date(Date.now() + 3 * 86_400_000);
  while ([0, 6].includes(new Date(d.toLocaleString("en-US", { timeZone: HOST_TZ })).getDay()))
    d.setTime(d.getTime() + 86_400_000);
  const iso = new Intl.DateTimeFormat("en-CA", {
    timeZone: HOST_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
  const label = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(Date.parse(`${iso}T12:00:00Z`));
  return { iso, label, compact: iso.replaceAll("-", "") };
}

async function openDay(page: Page, label: string) {
  const calendar = page.locator('section[aria-label="Choose a date"]');
  for (let i = 0; i < 3; i++) {
    await expect(calendar).toHaveAttribute("aria-busy", "false", { timeout: 15_000 });
    const day = page.getByRole("button", { name: new RegExp(`^${label}`) });
    if (await day.count()) {
      await day.click();
      return;
    }
    await page.getByRole("button", { name: "Next month" }).click();
  }
  throw new Error(`day ${label} not found`);
}

async function slotTimes(page: Page): Promise<string[]> {
  const buttons = page.locator('section[aria-label="Choose a time"] li button');
  await expect(buttons.first()).toBeVisible();
  return (await buttons.allTextContents()).map((t) => t.trim());
}

async function hostWithCaldav(page: Page, calendarName: string) {
  const calPath = await freshCalendar(calendarName);
  await signUpVerified(page, "Cal Host", "calhost");
  const username = `cal${Date.now().toString(36)}`;
  await configureProfile(page, username, HOST_TZ);
  await createEventType(page, "Intro call", { minNotice: "0" });

  await openConnectSheet(page);
  await pickOption(page, page.getByLabel("Provider"), "Other CalDAV server");
  await page.getByLabel("Server URL").fill(`${CALDAV_FROM_APP}/`);
  await page.getByLabel("Username").fill("host");
  await page.getByLabel("Password", { exact: true }).fill("hostpass");
  await page.getByRole("button", { name: /^Connect/ }).click();
  await expect(page.getByText("Calendar connected.")).toBeVisible();
  await expect(page.getByRole("switch", { name: `Check ${calendarName} for conflicts` })).toBeChecked();
  return { username, calPath };
}

/** The top bar's "+ Calendar" opens the Connect sheet; CalDAV is its first way. */
async function openConnectSheet(page: Page) {
  await page.goto("/availability/calendars");
  await page.locator("[data-shell=top-bar]").getByRole("link", { name: "Calendar", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "Connect a calendar" })).toBeVisible();
}

async function guestPage(browser: Browser, url: string) {
  const context = await browser.newContext({ timezoneId: HOST_TZ, locale: "en-US" });
  const page = await context.newPage();
  await page.goto(url);
  await page.getByRole("button", { name: "24h" }).click();
  return { context, page };
}

test("OAuth providers stay hidden when not configured (INT-013)", async ({ page }) => {
  await signUpVerified(page, "Plain User", "plain");
  await openConnectSheet(page);
  await expect(page.getByRole("radio", { name: "CalDAV" })).toBeVisible();
  await page.getByRole("radio", { name: "Sign in" }).click();
  await expect(page.getByText("No sign-in providers are set up on this instance.")).toBeVisible();
  await expect(page.getByRole("radio", { name: /Connect Google Calendar/ })).toHaveCount(0);
  await expect(page.getByRole("radio", { name: /Connect Zoom/ })).toHaveCount(0);
});

test("a view of Availability: its tab is lit, the sidebar and the title name the place, a connection to repair is counted on both", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const email = await signUpVerified(page, "Vera View", "calview");
  const panel = page.locator("[data-shell=panel]").first();
  const tabs = page.getByRole("navigation", { name: "Availability views" });
  await page.goto("/availability");
  await expect(tabs.getByRole("link")).toHaveText(["Schedules", "Calendars", "Time off", "Limits"]);
  await expect(tabs.getByRole("link", { name: "Schedules" })).toHaveAttribute("aria-current", "page");
  await tabs.getByRole("link", { name: "Calendars" }).click();
  await expect(page).toHaveURL(/\/availability\/calendars$/);
  await expect(tabs.locator("[aria-current=page]")).toHaveText(["Calendars"]);
  await expect(page.locator("[data-shell=top-bar] h1")).toHaveText("Availability");
  await expect(panel.locator("[data-shell=nav] [aria-current=page]")).toHaveAttribute("href", "/availability");

  await execSql(
    `INSERT INTO credential (id, user_id, provider, label, encrypted_payload, invalid_at) SELECT gen_random_uuid()::text, id, 'zoom', 'vera@zoom.example', 'x', now() FROM "user" WHERE email = $1`,
    [email],
  );
  await page.reload();
  await expect(tabs.locator("[aria-current=page]")).toHaveText(["Calendars1"]);
  await expect(panel.locator('[data-shell=nav] a[href="/availability"]')).toContainText("1");
});

test("a calendar that can't be read: the team's Availability says so at once, its owner is told after a while, once (INT-012)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const email = await signUpVerified(page, "Uma Unread", "calunread");
  const team = crypto.randomUUID();
  const credential = crypto.randomUUID();
  await execSql(`INSERT INTO team (id, name, slug) VALUES ($1, 'Unread crew', $2)`, [team, `unread-${team.slice(0, 8)}`]);
  await execSql(`INSERT INTO membership (team_id, user_id, is_manager) SELECT $1, id, true FROM "user" WHERE email = $2`, [team, email]);
  // A connection whose sealed payload cannot be opened: every read of it fails, like a server that is down.
  await execSql(
    `INSERT INTO credential (id, user_id, provider, label, encrypted_payload) SELECT $1, id, 'caldav', 'uma@dav.example', 'x' FROM "user" WHERE email = $2`,
    [credential, email],
  );
  await execSql(
    `INSERT INTO connected_calendar (id, credential_id, user_id, external_id, name, check_conflicts) SELECT gen_random_uuid()::text, $1, id, 'https://dav.example/uma/work/', 'Work', true FROM "user" WHERE email = $2`,
    [credential, email],
  );

  // The team's Availability names the cause at once, and nothing about the calendar.
  await page.goto(`/teams/${team}?tab=availability`);
  const grid = page.getByRole("table", { name: "Team availability" });
  await expect(page.getByText("Calendar can’t be read", { exact: true })).toBeVisible();
  await expect(grid.locator("[data-unreadable]").first()).toBeVisible();
  await expect(grid.getByRole("img").first()).toHaveAttribute("aria-label", /Calendar can’t be read 00:00–/);
  await expect(grid).not.toContainText("Work");

  // A short outage raises nothing for the owner yet.
  await page.goto("/availability/calendars");
  await expect(page.getByText("Work", { exact: true })).toBeVisible();
  await expect(page.getByText(/can’t be read/)).toHaveCount(0);

  // After half an hour of failed reads: the banner, the row, the count and Home, and one email.
  await execSql(`UPDATE credential SET unreadable_since = now() - interval '1 hour' WHERE id = $1`, [credential]);
  // A read that fails again tells them (a day: not the week the page has just read and keeps for a few seconds).
  await page.goto(`/teams/${team}?tab=availability&view=day`);
  await expect(grid.locator("[data-unreadable]").first()).toBeVisible();
  await page.goto("/availability/calendars");
  await expect(page.getByText(/^dav\.example \(.+\) can’t be read\.$/)).toBeVisible();
  await expect(page.getByText("Can’t be read", { exact: true })).toBeVisible();
  const tabs = page.getByRole("navigation", { name: "Availability views" });
  await expect(tabs.locator("[aria-current=page]")).toHaveText(["Calendars1"]);
  await page.goto("/home");
  await expect(page.locator("[data-needs=unreadable]")).toContainText("can’t be read");
  const mail = await waitForEmail(email, /can’t be read/);
  expect(mail.text).toContain("uma@dav.example");
});

test("a calendar that waits to be connected again: the team's Availability says it is not checked; the hour labels sit on their hours", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const email = await signUpVerified(page, "Nico Notchecked", "calnotchecked");
  const team = crypto.randomUUID();
  const credential = crypto.randomUUID();
  await execSql(`INSERT INTO team (id, name, slug) VALUES ($1, 'Unchecked crew', $2)`, [team, `unchecked-${team.slice(0, 8)}`]);
  await execSql(`INSERT INTO membership (team_id, user_id, is_manager) SELECT $1, id, true FROM "user" WHERE email = $2`, [team, email]);
  // A connection the provider refused: it is skipped, so the time it held looks free.
  await execSql(
    `INSERT INTO credential (id, user_id, provider, label, encrypted_payload, invalid_at, last_error) SELECT $1, id, 'caldav', 'nico@dav.example', 'x', now(), 'Sign-in refused' FROM "user" WHERE email = $2`,
    [credential, email],
  );
  await execSql(
    `INSERT INTO connected_calendar (id, credential_id, user_id, external_id, name, check_conflicts) SELECT gen_random_uuid()::text, $1, id, 'https://dav.example/nico/work/', 'Work', true FROM "user" WHERE email = $2`,
    [credential, email],
  );

  const grid = page.getByRole("table", { name: "Team availability" });
  const row = grid.getByRole("row").filter({ hasText: "Nico Notchecked" });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const view of ["week", "day"]) {
      await page.goto(`/teams/${team}?tab=availability&view=${view}`);
      // Said on the member's row, apart from time that can't be read, and nothing about which calendar or why.
      await expect(row.getByText("Calendar not checked", { exact: true })).toBeVisible();
      await expect(grid.locator("[data-unreadable]")).toHaveCount(0);
      await expect(grid).not.toContainText(/Work|dav\.example|refused/);
      // Each hour label shown sits over its hour on the first day's bar; a week on a phone has room for 00 and 12 only.
      const bar = (await row.getByRole("img").first().boundingBox())!;
      const shown = (hour: string) => grid.getByRole("columnheader").nth(1).locator(`[data-hour="${Number(hour)}"]`);
      for (const [hour, share] of [
        ["06", 0.25],
        ["12", 0.5],
        ["18", 0.75],
      ] as const) {
        if (hour !== "12" && width === 390 && view === "week") {
          await expect(shown(hour), `${hour} at ${width}, ${view}`).toBeHidden();
          continue;
        }
        const label = (await shown(hour).boundingBox())!;
        expect(Math.abs(label.x + label.width / 2 - (bar.x + bar.width * share)), `${hour} at ${width}, ${view}`).toBeLessThan(2);
      }
    }
  }
});

test("a provider's way back and a link in an old email end on Calendars with what they said", async ({ page }) => {
  await signUpVerified(page, "Bea Back", "calback");
  // The three ways an address of before still arrives: both old addresses, and the provider's callback.
  for (const from of ["/calendars", "/settings/calendars"]) {
    await page.goto(`${from}?error=denied`);
    await expect(page).toHaveURL(/\/availability\/calendars\?error=denied$/);
    await expect(page.getByRole("alert").filter({ hasText: /\S/ }).first()).toBeVisible();
  }
  await page.goto("/api/integrations/google/callback?error=access_denied&state=nothing");
  await expect(page).toHaveURL(/\/availability\/calendars\?error=state$/);
});

test("the top bar's ⋮ leads to the feed way of the Connect sheet; Escape closes it", async ({ page }) => {
  await signUpVerified(page, "Menu User", "menu");
  await page.goto("/availability/calendars");
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Connect with CalDAV", "Add a calendar feed", "Troubleshooter"]);
  await page.getByRole("menuitem", { name: "Add a calendar feed" }).click();
  const sheet = page.getByRole("complementary", { name: "Connect a calendar" });
  await expect(sheet.getByLabel("Calendar feed URL (.ics)")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

test("CalDAV: busy events block slots; bookings are written, and deleted on cancel (INT-004, AVL-006, INT-007)", async ({
  page,
  browser,
}) => {
  const day = targetDay();
  const { username, calPath } = await hostWithCaldav(page, `e2e-${Date.now().toString(36)}`);

  // An existing 09:00–10:00 meeting (host time) on the target day.
  const put = await dav(
    "PUT",
    `${calPath}busy.ics`,
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//e2e//EN",
      "BEGIN:VEVENT",
      "UID:e2e-busy",
      "DTSTAMP:20260101T000000Z",
      `DTSTART;TZID=${HOST_TZ}:${day.compact}T090000`,
      `DTEND;TZID=${HOST_TZ}:${day.compact}T100000`,
      "SUMMARY:Busy",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n"),
    { "content-type": "text/calendar" },
  );
  expect(put.status).toBe(201);

  const guest = await guestPage(browser, `/${username}/intro-call`);
  await openDay(guest.page, day.label);
  const times = await slotTimes(guest.page);
  expect(times).not.toContain("09:00");
  expect(times).not.toContain("09:30");
  expect(times).toContain("10:00");

  // Book 10:00 → the event appears in the CalDAV calendar.
  const email = uniqueEmail("caldav-booker");
  await guest.page.getByRole("button", { name: "10:00", exact: true }).click();
  await guest.page.getByLabel("Your name").fill("Carla Booker");
  await guest.page.getByLabel("Email").fill(email);
  await guest.page.getByRole("button", { name: "Confirm booking" }).click();
  await expect(guest.page.getByRole("heading", { name: "You are scheduled" })).toBeVisible();
  await expect.poll(async () => (await calendarObjects(calPath)).length, { timeout: 30_000 }).toBe(2);

  // Cancel → the event is removed from the calendar.
  await guest.page.getByRole("button", { name: "Cancel booking" }).click();
  await guest.page.getByRole("button", { name: "Confirm cancellation" }).click();
  await expect(guest.page.getByRole("heading", { name: "This booking is cancelled" })).toBeVisible();
  await expect.poll(async () => (await calendarObjects(calPath)).length, { timeout: 30_000 }).toBe(1);
  await guest.context.close();
});

test("ICS feed blocks availability (INT-005)", async ({ page, browser }) => {
  const day = targetDay();
  const feed = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//e2e//EN",
    "BEGIN:VEVENT",
    "UID:feed-1",
    "DTSTAMP:20260101T000000Z",
    `DTSTART;TZID=${HOST_TZ}:${day.compact}T110000`,
    `DTEND;TZID=${HOST_TZ}:${day.compact}T120000`,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const server: Server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/calendar" });
    res.end(feed);
  });
  await new Promise<void>((resolve) => server.listen(5299, resolve));
  try {
    await freshCalendar("unused");
    await signUpVerified(page, "Feed Host", "feedhost");
    const username = `feed${Date.now().toString(36)}`;
    await configureProfile(page, username, HOST_TZ);
    await createEventType(page, "Intro call", { minNotice: "0" });
    await openConnectSheet(page);
    await page.getByRole("radio", { name: ".ics feed" }).click();
    await page.getByLabel("Calendar feed URL (.ics)").fill(`http://${HOST_FROM_APP}:5299/feed.ics`);
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page.getByText("Feed added.")).toBeVisible();
    await expect(page.getByText(`${HOST_FROM_APP} (read-only feed)`)).toBeVisible();

    const guest = await guestPage(browser, `/${username}/intro-call`);
    await openDay(guest.page, day.label);
    const times = await slotTimes(guest.page);
    expect(times).toContain("10:30");
    expect(times).not.toContain("11:00");
    expect(times).not.toContain("11:30");
    expect(times).toContain("12:00");
    await guest.context.close();

    // The row's ⋮ disconnects the feed, after a confirmation.
    await page.getByRole("button", { name: /^More actions for/ }).click();
    await page.getByRole("menuitem", { name: "Disconnect" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Disconnect" }).click();
    await expect(page.getByRole("heading", { name: "No calendars yet" })).toBeVisible();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("locations: invitee picks phone or Jitsi; details show on the confirmation and in the email (EVT-008, INT-010, INT-011)", async ({
  page,
  browser,
}) => {
  await freshCalendar("unused");
  await signUpVerified(page, "Loc Host", "lochost");
  const username = `loc${Date.now().toString(36)}`;
  await configureProfile(page, username, HOST_TZ);
  await createEventType(page, "Intro call", { minNotice: "0" });
  await page.getByRole("link", { name: "Intro call", exact: true }).click();
  await page.getByRole("navigation", { name: "Event type settings" }).getByRole("link", { name: "Basics" }).click();
  for (const kind of ["Jitsi Meet", "Phone call (you call the invitee)"]) {
    await pickOption(page, page.getByLabel("Add a location"), kind);
    await page.getByRole("button", { name: "Add", exact: true }).click();
  }
  await page.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Event type saved.")).toBeVisible();

  const day = targetDay();
  // Phone: the invitee enters their number.
  let guest = await guestPage(browser, `/${username}/intro-call`);
  await expect(guest.page.getByText("Jitsi Meet", { exact: true })).toBeVisible();
  await openDay(guest.page, day.label);
  await guest.page.getByRole("button", { name: "09:00", exact: true }).click();
  await guest.page.getByLabel("Your name").fill("Pat Phone");
  await guest.page.getByLabel("Email").fill(uniqueEmail("phone"));
  await guest.page.getByRole("radio", { name: "Phone call (you call the invitee)" }).check();
  await guest.page.getByLabel("Your phone number").fill("+1 415 555 0100");
  await guest.page.getByRole("button", { name: "Confirm booking" }).click();
  await expect(guest.page.getByText("The host will call you at +14155550100")).toBeVisible();
  await guest.context.close();

  // Jitsi (the default location): a unique room per booking, also in the email.
  guest = await guestPage(browser, `/${username}/intro-call`);
  await openDay(guest.page, day.label);
  await guest.page.getByRole("button", { name: "10:00", exact: true }).click();
  const email = uniqueEmail("jitsi");
  await guest.page.getByLabel("Your name").fill("Jo Jitsi");
  await guest.page.getByLabel("Email").fill(email);
  await guest.page.getByRole("button", { name: "Confirm booking" }).click();
  const room = guest.page.getByRole("link", { name: /^https:\/\/meet\.jit\.si\/intro-call-/ });
  await expect(room).toBeVisible();
  const roomUrl = (await room.getAttribute("href"))!;
  const mail = await waitForEmail(email, /^Confirmed: Intro call/);
  expect(mail.text).toContain(roomUrl);
  expect(mail.raw).toContain("LOCATION:https://meet.jit.si/intro-call-");
  await guest.context.close();
});

test("metrics endpoint requires its token (NFR-010)", async ({ request }) => {
  const token = process.env.METRICS_TOKEN ?? "dev-metrics-token-0123456789";
  expect((await request.get("/api/metrics")).status()).toBe(401);
  const res = await request.get("/api/metrics", { headers: { authorization: `Bearer ${token}` } });
  expect(res.status()).toBe(200);
  const text = await res.text();
  expect(text).toContain("# TYPE meetpad_slot_request_duration_seconds histogram");
  expect(text).toContain("meetpad_bookings{status=");
  // The aliases under the name before 0.21 were dropped after 0.24.
  expect(text).not.toContain("opencalendar_");
});
