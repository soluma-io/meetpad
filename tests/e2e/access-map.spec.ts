import { buildNav } from "../../features/dashboard/nav";
import { AVAILABILITY_VIEWS } from "../../features/schedules/views";
import { SETTINGS_FOOT, settingsGroups } from "../../features/settings/sections";
import { expect, type Page, test } from "./fixtures";
import { execSql, queryValue, signUpAs, waitForHydration } from "./helpers";

/**
 * The app's map, walked as each role: every place and Settings section a person has opens and has its
 * row, and every one they do not have has no row, no entry in the command menu, and an address that
 * ends somewhere else. What each role has comes from the lists the sidebar itself is built from, so a
 * row added there for a role the page refuses fails here.
 */
test.describe.configure({ timeout: 180_000 });

const places = (role: { isAdmin: boolean; inTeam: boolean }) =>
  buildNav({ needs: { toConfirm: 0, calendarsToReconnect: 0 }, ...role }, (key) => key).map((node) => node.href);
const sections = (isAdmin: boolean, billing = false) => settingsGroups(isAdmin, { billing }).flatMap((group) => group.sections.map((s) => s.href));

const ALL_PLACES = places({ isAdmin: true, inTeam: true });
const ALL_SECTIONS = [...sections(true, true), SETTINGS_FOOT.href];
const EVERYWHERE = [...ALL_PLACES, ...ALL_SECTIONS];
const SETTINGS_BILLING = "/settings/billing";
/** Availability's views: everyone's own, with no row of their own. */
const VIEWS = AVAILABILITY_VIEWS.map((v) => v.href);

const pathOf = (page: Page) => new URL(page.url()).pathname;
const rows = (page: Page, part: "nav" | "panel-foot") =>
  page.locator(`[data-shell=panel]:visible [data-shell=${part}] [data-shell=nav-item]`).evaluateAll((els) => els.map((el) => el.getAttribute("href")));

async function walk(page: Page, role: { isAdmin: boolean; inTeam: boolean }) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const mine = { places: places(role), sections: sections(role.isAdmin) };
  const theirs = new Set([...mine.places, ...mine.sections, SETTINGS_FOOT.href]);

  // The rows: exactly the person's own, in the map's order.
  await page.goto("/home");
  expect(await rows(page, "nav")).toEqual(mine.places);
  expect(await rows(page, "panel-foot")).toEqual(["/settings"]);
  await page.goto("/settings");
  expect(await rows(page, "nav")).toEqual(mine.sections);
  expect(await rows(page, "panel-foot")).toEqual([SETTINGS_FOOT.href]);

  // The command menu: an entry for each of them and for no other (a row's value ends with its address).
  await page.locator("[data-shell=command-button]:visible").click();
  await expect(page.getByRole("option").first()).toBeVisible();
  const entries = await page.getByRole("option").evaluateAll((els) => els.map((el) => el.getAttribute("data-value") ?? ""));
  for (const href of EVERYWHERE.filter((h) => h !== SETTINGS_FOOT.href)) {
    expect.soft(entries.some((entry) => entry.endsWith(`:${href}`)), `${href} in the command menu`).toBe(theirs.has(href));
  }
  for (const href of VIEWS) expect.soft(entries, `${href} in the command menu`).toContain(`view:${href}`);

  // The addresses.
  for (const href of EVERYWHERE) {
    const answer = await page.goto(href);
    if (theirs.has(href)) {
      expect.soft(pathOf(page), `${href} opens`).toBe(href);
      expect.soft(answer?.status(), `${href} answers`).toBe(200);
      await expect.soft(page.locator("[data-shell=panel]:visible [aria-current=page]"), `${href} lights its row`).toHaveAttribute("href", href);
    } else {
      // A place or a section the person's role does not give them leads Home, Teams as much as Settings'
      // organization sections. Billing alone is a section the organization lacks (it did not sign itself up),
      // not one the role lacks: an administrator gets the 404 page there.
      const lacking = href === SETTINGS_BILLING && role.isAdmin;
      const away = lacking ? answer?.status() === 404 : pathOf(page) === "/home";
      expect.soft(away, `${href} is closed (ended on ${pathOf(page)}, ${answer?.status()})`).toBe(true);
    }
  }
  for (const href of VIEWS) {
    const answer = await page.goto(href);
    expect.soft(pathOf(page), `${href} opens`).toBe(href);
    expect.soft(answer?.status(), `${href} answers`).toBe(200);
    await expect.soft(page.locator("[data-shell=panel]:visible [aria-current=page]"), `${href} lights Availability`).toHaveAttribute("href", "/availability");
    await expect.soft(page.locator("[data-shell=view-row] [aria-current=page]"), `${href} lights its tab`).toHaveAttribute("href", href);
  }
}

test("a member has their own places and settings, and nothing else opens", async ({ page }) => {
  await signUpAs(page, "user", "Mel Member", "mapm");
  await walk(page, { isAdmin: false, inTeam: false });
});

test("a team manager has Teams too, and nothing of the organization's", async ({ page }) => {
  const email = await signUpAs(page, "user", "Mara Manager", "mapg");
  const id = await queryValue<string>(`SELECT id FROM "user" WHERE email = $1`, [email]);
  const team = `map-${Date.now().toString(36)}`;
  await execSql(`INSERT INTO team (id, name, slug) VALUES ($1, 'Map team', $1)`, [team]);
  await execSql(`INSERT INTO membership (team_id, user_id, is_manager) VALUES ($1, $2, true)`, [team, id]);
  await walk(page, { isAdmin: false, inTeam: true });
});

/**
 * The bodies of every response while `act` runs and the page settles. A body that can't be read in
 * 10 s is "<unread> url" and fails the caller's check, so the check never passes on bodies it never saw
 * (a prefetch of another page is the one exception).
 */
async function bodiesOf(page: Page, act: () => Promise<void>): Promise<string[]> {
  const reads: Promise<string>[] = [];
  const onResponse = (r: { text(): Promise<string>; url(): string; request(): { headers(): Record<string, string> } }) => {
    // A link's background prefetch of another page may stay unread: those pages are read on their own.
    const unread = r.request().headers()["next-router-prefetch"] ? "" : `<unread> ${r.url()}`;
    void reads.push(Promise.race([r.text().catch(() => ""), new Promise<string>((resolve) => setTimeout(() => resolve(unread), 10_000))]));
  };
  page.on("response", onResponse);
  await act();
  await page.waitForLoadState("networkidle");
  page.off("response", onResponse);
  return Promise.all(reads);
}

/** Opens Leave team from the team page's ⋮, once the page answers clicks (it has no form to wait for). */
async function openLeave(page: Page) {
  await expect(async () => {
    await page.locator("[data-shell=top-bar]").getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Leave team" }).click({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

/** A person who never signs in, in the team: their address must never reach someone who is only in it. */
async function teammate(team: string, name: string, isManager: boolean): Promise<string> {
  const id = `${team}-${name.split(" ")[0].toLowerCase()}`;
  const email = `${id}@example.com`;
  await execSql(`INSERT INTO "user" (id, name, email, email_verified, time_zone) VALUES ($1, $2, $3, true, 'UTC')`, [id, name, email]);
  await execSql(`INSERT INTO membership (team_id, user_id, is_manager) VALUES ($1, $2, $3)`, [team, id, isManager]);
  return email;
}

test("someone only in a team has Teams and reads that team, with no address of anyone, and may leave it", async ({ page }) => {
  // The map is walked twice: in the team, then out of it.
  test.setTimeout(360_000);
  const email = await signUpAs(page, "user", "Tia Teammate", "mapt");
  const id = await queryValue<string>(`SELECT id FROM "user" WHERE email = $1`, [email]);
  const team = `map-${Date.now().toString(36)}`;
  const other = `${team}-other`;
  await execSql(`INSERT INTO team (id, name, slug) VALUES ($1, 'Map team', $1), ($2, 'Other team', $2)`, [team, other]);
  await execSql(`INSERT INTO membership (team_id, user_id, is_manager) VALUES ($1, $2, false)`, [team, id]);
  const theirs = [await teammate(team, "Mona Manager", true), await teammate(team, "Pia Peer", false), await teammate(other, "Olli Other", true)];
  // An event type the team's page offers, hosted by Pia.
  await execSql(
    `INSERT INTO event_type (id, owner_user_id, team_id, scheduling_type, title, slug, duration_minutes) VALUES ($1, $2, $3, 'collective', 'Team intro', 'team-intro', 30)`,
    [`${team}-intro`, `${team}-pia`, team],
  );
  await execSql(`INSERT INTO event_type_host (event_type_id, user_id) VALUES ($1, $2)`, [`${team}-intro`, `${team}-pia`]);
  await walk(page, { isAdmin: false, inTeam: true });

  // Everything the list and the team's page load, the browser's own requests included: no one's address.
  // Each page's bodies are read before the next page, so none is cut off by leaving it.
  const bodies = await bodiesOf(page, async () => {
    await page.goto("/teams");
    await expect(page.getByRole("link", { name: "Open Map team" })).toBeVisible();
  });
  await expect(page.getByRole("link", { name: "Open Other team" })).toHaveCount(0);
  bodies.push(
    ...(await bodiesOf(page, async () => {
      await page.getByRole("link", { name: "Open Map team" }).click();
      await expect(page).toHaveURL(new RegExp(`/teams/${team}$`));
      await expect(page.getByRole("table", { name: "People" })).toBeVisible();
    })),
  );
  const people = page.getByRole("table", { name: "People" });
  await expect(people.getByRole("row").filter({ hasText: "Mona Manager" })).toContainText("Manager");
  await expect(people.getByRole("row").filter({ hasText: "Pia Peer" })).toContainText("Member");
  await expect(page.getByRole("table", { name: "Event types" }).getByRole("link", { name: `/team/${team}/team-intro` })).toBeVisible();
  await expect(page.locator("[data-shell=view-row]")).toHaveCount(0);
  for (const tab of ["members", "availability", "settings"]) {
    bodies.push(
      ...(await bodiesOf(page, async () => {
        await page.goto(`/teams/${team}?tab=${tab}`);
        await expect(page.locator("[data-shell=view-row]"), tab).toHaveCount(0);
      })),
    );
  }
  expect(bodies.filter((b) => b.startsWith("<unread>"))).toEqual([]);
  for (const address of theirs) expect.soft(bodies.filter((b) => b.includes(address)), address).toEqual([]);
  // The check reads what the page got: the names are there, the addresses are not.
  expect(bodies.some((b) => b.includes("Pia Peer"))).toBe(true);

  // Another team answers as one that does not exist.
  expect((await page.goto(`/teams/${other}`))?.status()).toBe(404);

  // Leave: what happens, then out of the team, and Teams goes with it.
  await page.goto(`/teams/${team}`);
  await openLeave(page);
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("heading", { name: "Leave Map team?" })).toBeVisible();
  await expect(dialog.getByText("You have no upcoming bookings of the team’s event types.")).toBeVisible();
  await dialog.getByRole("button", { name: "Leave team" }).click();
  await expect(page).toHaveURL(/\/home$/);
  expect(await queryValue<string>(`SELECT count(*)::text FROM membership WHERE team_id = $1 AND user_id = $2`, [team, id])).toBe("0");
  await walk(page, { isAdmin: false, inTeam: false });
});

test("a member's copy of a team's managed event type can't be deleted or duplicated until they leave the team", async ({ page }) => {
  const email = await signUpAs(page, "user", "Cleo Copy", "mapc");
  const id = await queryValue<string>(`SELECT id FROM "user" WHERE email = $1`, [email]);
  const team = `map-${Date.now().toString(36)}`;
  await execSql(`INSERT INTO team (id, name, slug) VALUES ($1, 'Copy team', $1)`, [team]);
  await execSql(`INSERT INTO membership (team_id, user_id, is_manager) VALUES ($1, $2, false)`, [team, id]);
  await teammate(team, "Max Manager", true);
  // The team's template, and Cleo's copy of it (as assigning her makes one).
  await execSql(
    `INSERT INTO event_type (id, owner_user_id, team_id, scheduling_type, title, slug, duration_minutes) VALUES ($1, $2, $3, 'managed', 'Team demo', 'team-demo', 30)`,
    [`${team}-demo`, `${team}-max`, team],
  );
  await execSql(`INSERT INTO event_type (id, owner_user_id, parent_id, title, slug, duration_minutes) VALUES ($1, $2, $3, 'Team demo', 'team-demo', 30)`, [
    `${team}-copy`,
    id,
    `${team}-demo`,
  ]);
  const reason = "Set up for you by Copy team. Only its managers can delete or duplicate it; you can turn it off.";

  // The list's ⋮: both drawn off, with the reason they point to.
  await page.goto("/event-types");
  await waitForHydration(page);
  const row = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Team demo", exact: true }) });
  await row.getByRole("button", { name: "More actions for Team demo" }).click();
  for (const name of ["Duplicate", "Delete"]) {
    const item = page.getByRole("menuitem", { name });
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toHaveAccessibleDescription(reason);
  }
  await page.keyboard.press("Escape");
  // Turning it off and on stays hers.
  const on = row.getByRole("switch");
  await on.click();
  await expect(on).not.toBeChecked();
  await expect.poll(() => queryValue<string>(`SELECT enabled::text FROM event_type WHERE id = $1`, [`${team}-copy`])).toBe("false");

  // The editor's ⋮ says the same.
  await page.goto(`/event-types/${team}-copy`);
  await waitForHydration(page);
  await page.locator("[data-shell=top-bar]").getByRole("button", { name: "More actions", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Duplicate" })).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByRole("menuitem", { name: "Delete" })).toHaveAccessibleDescription(reason);
  await page.keyboard.press("Escape");

  // Once she has left the team the copy is hers again.
  await page.goto(`/teams/${team}`);
  await openLeave(page);
  await page.getByRole("alertdialog").getByRole("button", { name: "Leave team" }).click();
  await expect(page).toHaveURL(/\/home$/);
  expect(await queryValue<string | null>(`SELECT parent_id FROM event_type WHERE id = $1`, [`${team}-copy`])).toBeNull();
  await page.goto("/event-types");
  await waitForHydration(page);
  await page.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Team demo", exact: true }) }).getByRole("button", { name: "More actions for Team demo" }).click();
  await expect(page.getByRole("menuitem", { name: "Duplicate" })).not.toHaveAttribute("aria-disabled", "true");
  await expect(page.getByRole("menuitem", { name: "Delete" })).not.toHaveAttribute("aria-disabled", "true");
});

test("an administrator who is only a member of a team still gets the team's full page", async ({ page }) => {
  const email = await signUpAs(page, "admin", "Abe Admin", "mapb");
  const id = await queryValue<string>(`SELECT id FROM "user" WHERE email = $1`, [email]);
  const team = `map-${Date.now().toString(36)}`;
  await execSql(`INSERT INTO team (id, name, slug) VALUES ($1, 'Admin team', $1)`, [team]);
  await execSql(`INSERT INTO membership (team_id, user_id, is_manager) VALUES ($1, $2, false)`, [team, id]);
  await page.goto(`/teams/${team}`);
  await expect(page.locator("[data-shell=view-row]")).toBeVisible();
  await expect(page.getByRole("heading", { name: "People" })).toHaveCount(0);
});

test("a team's last manager is told why they may not leave", async ({ page }) => {
  const email = await signUpAs(page, "user", "Lou Last", "mapl");
  const id = await queryValue<string>(`SELECT id FROM "user" WHERE email = $1`, [email]);
  const team = `map-${Date.now().toString(36)}`;
  await execSql(`INSERT INTO team (id, name, slug) VALUES ($1, 'Last team', $1)`, [team]);
  await execSql(`INSERT INTO membership (team_id, user_id, is_manager) VALUES ($1, $2, true)`, [team, id]);
  await teammate(team, "Pat Plain", false);
  await page.goto(`/teams/${team}`);
  await openLeave(page);
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("alert")).toHaveText("You are this team's only manager. Ask an administrator to make someone else a manager first.");
  // Only the reason: nothing that reads as if leaving went ahead.
  await expect(dialog).not.toContainText("You leave the team at once");
  await expect(dialog).not.toContainText("Checking your upcoming bookings");
  await expect(dialog.getByRole("button", { name: "Leave team" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Stay" }).click();
  expect(await queryValue<string>(`SELECT count(*)::text FROM membership WHERE team_id = $1 AND user_id = $2`, [team, id])).toBe("1");
});

test("a team's page someone may not open answers as one that does not exist", async ({ page }) => {
  await signUpAs(page, "user", "Nell Nonmanager", "mapn");
  const team = `map-${Date.now().toString(36)}`;
  await execSql(`INSERT INTO team (id, name, slug) VALUES ($1, 'Closed team', $1)`, [team]);
  for (const href of [`/teams/${team}`, `/teams/${team}-missing`]) {
    const answer = await page.goto(href);
    expect.soft(answer?.status(), `${href} answers 404`).toBe(404);
    expect.soft(pathOf(page), `${href} stays put`).toBe(href);
  }
});

test("an administrator has every place and section", async ({ page }) => {
  await signUpAs(page, "admin", "Ada Admin", "mapa");
  await walk(page, { isAdmin: true, inTeam: false });
});

test("an administrator signed in as a member has that member's places, and nothing of the organization's", async ({ page, browser }) => {
  const name = `Mo Mapped ${Date.now() % 100000}`;
  const member = await (await browser.newContext()).newPage();
  const email = await signUpAs(member, "user", name, "mapi");
  await member.context().close();
  const id = await queryValue<string>(`SELECT id FROM "user" WHERE email = $1`, [email]);
  await execSql(`UPDATE "user" SET impersonation_consent = 'read' WHERE id = $1`, [id]);
  await signUpAs(page, "admin", "Ida Admin", "mapj");
  await page.goto(`/settings/users/${id}`);
  await waitForHydration(page);
  await page.locator("[data-shell=top-bar]").getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: `Sign in as ${name}` }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Reason").fill("Walking the map");
  await dialog.getByRole("button", { name: `Sign in as ${name}` }).click();
  await expect(page.getByText(new RegExp(`You’re signed in as ${name}`))).toBeVisible();
  await walk(page, { isAdmin: false, inTeam: false });
});

test("signed out, every address asks to sign in", async ({ page }) => {
  for (const href of [...EVERYWHERE, ...VIEWS, "/availability/troubleshoot", "/calendars"]) {
    await page.goto(href);
    expect.soft(pathOf(page), `${href} signed out`).toBe("/login");
  }
});
