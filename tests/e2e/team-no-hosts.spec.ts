import { randomUUID } from "node:crypto";
import { type Request } from "@playwright/test";
import { expect, test } from "./fixtures";
import { execSql, expectAccessible, guardBrowserErrors, waitForHydration } from "./helpers";
import { closeWorldPool, seed, TZ, type World } from "./world";

/**
 * A team event type with no hosts: its editor's preview says to add one instead of asking for times, and no
 * request for times is left open (an unread 404 body kept one pending for good, its connection held).
 */
guardBrowserErrors();
test.describe.configure({ timeout: 120_000 });

let world: World;
test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  world = await seed(browser);
});
test.afterAll(closeWorldPool);

test("the editor of a team type with no hosts says to add one, and leaves no request open", async ({ browser }) => {
  const type = randomUUID();
  await execSql(
    `INSERT INTO event_type (id, owner_user_id, team_id, scheduling_type, title, slug, duration_minutes) VALUES ($1, $2, $3, 'round_robin', 'Discovery call', 'discovery-call', 30)`,
    [type, world.ids.admin, world.team],
  );
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: TZ, locale: "en-US", storageState: world.state.manager });
    const page = await context.newPage();
    const open = new Set<Request>();
    page.on("request", (r) => r.url().includes("/api/public/slots") && open.add(r));
    page.on("requestfinished", (r) => open.delete(r));
    page.on("requestfailed", (r) => open.delete(r));
    try {
      await page.goto(`/teams/${world.team}/event-types/${type}`);
      await waitForHydration(page);
      if (width === 390) await page.getByRole("tab", { name: "Preview" }).click();
      await expect(page.getByText("Add a host to see times here: choose them in Hosts, then save.")).toBeVisible();
      await expectAccessible(page);
      await expect.poll(() => open.size, { timeout: 5000 }).toBe(0);
    } finally {
      await context.close();
    }
  }
});

