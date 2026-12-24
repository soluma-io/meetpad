import { randomUUID } from "node:crypto";
import { type Browser, expect, test } from "./fixtures";
import { execSql, expectAccessible, guardBrowserErrors, pickOption, waitForHydration } from "./helpers";
import { closeWorldPool, type Persona, seed, TZ, type World } from "./world";

/**
 * A team event type's Availability (TEAM-016): each host's own hours, or one of the team's schedules for every host.
 * A managed template takes none and says why; a team without schedules points to where they are made.
 */
guardBrowserErrors();
test.describe.configure({ timeout: 120_000 });

let world: World;
test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  world = await seed(browser);
});
test.afterAll(closeWorldPool);

async function as(browser: Browser, who: Exclude<Persona, "booker">, width = 1440) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: TZ, locale: "en-US", storageState: world.state[who] });
  return { context, page: await context.newPage() };
}

test("the team's manager gives a round robin type the team's schedule, and takes it back", async ({ browser }) => {
  const { context, page } = await as(browser, "manager");
  try {
    await page.goto(`/teams/${world.team}/event-types/${world.teamType}/availability`);
    await waitForHydration(page);
    const schedule = page.getByLabel("Availability schedule");
    await expect(schedule).toHaveText("Each host's own hours");
    await expect(page.getByTestId("schedule-week")).toHaveCount(0);
    await expect(page.getByText("A team schedule replaces every host's own hours.")).toBeVisible();
    await expectAccessible(page);

    await schedule.click();
    await expect(page.getByRole("option")).toHaveText(["Each host's own hours", "Support rota"]);
    await page.keyboard.press("Escape");
    await pickOption(page, schedule, "Support rota");
    const week = page.getByTestId("schedule-week");
    await expect(week).toContainText("08:00 – 18:00");
    await expect(week.getByRole("link", { name: "Edit schedule" })).toHaveAttribute("href", `/teams/${world.team}/schedules/${world.teamSchedule}`);
    await expectAccessible(page);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Saved")).toBeVisible();

    await page.reload();
    await waitForHydration(page);
    await expect(schedule).toHaveText("Support rota");
    await pickOption(page, schedule, "Each host's own hours");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Saved")).toBeVisible();
    await page.reload();
    await expect(schedule).toHaveText("Each host's own hours");
  } finally {
    await context.close();
  }
});

test("a managed template says each member's copy keeps their own hours, and offers no schedule", async ({ browser }) => {
  const { context, page } = await as(browser, "admin", 390);
  try {
    await page.goto(`/teams/${world.team}/event-types/${world.managedType}/availability`);
    await waitForHydration(page);
    await expect(page.getByText("A managed event type can't use a team schedule: each member's copy keeps their own.")).toBeVisible();
    await expect(page.getByLabel("Availability schedule")).toHaveCount(0);
    await expectAccessible(page);
  } finally {
    await context.close();
  }
});

test("a team without schedules points the administrator to the team's Availability", async ({ browser }) => {
  const type = randomUUID();
  await execSql(
    `INSERT INTO event_type (id, owner_user_id, team_id, scheduling_type, title, slug, duration_minutes) VALUES ($1, $2, $3, 'round_robin', 'Discovery call', 'discovery-call', 30)`,
    [type, world.ids.admin, world.otherTeam],
  );
  const { context, page } = await as(browser, "admin", 390);
  try {
    await page.goto(`/teams/${world.otherTeam}/event-types/${type}/availability`);
    await waitForHydration(page);
    const none = page.getByTestId("no-team-schedules");
    await expect(none).toContainText("This team has no schedules.");
    await expect(none.getByRole("link", { name: "Availability" })).toHaveAttribute("href", `/teams/${world.otherTeam}?tab=availability`);
    await expect(page.getByLabel("Availability schedule")).toHaveCount(0);
    await expectAccessible(page);
  } finally {
    await context.close();
  }
});
