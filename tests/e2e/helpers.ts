import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { uniqueEmail, waitForEmailLink } from "./mailpit";

export const PASSWORD = "e2e correct horse battery";

/**
 * Requests the browser cancels because the test navigates on (Next.js RSC prefetches, the dev
 * overlay, a Server Action still in flight when the test reloads): WebKit reports them as "access
 * control checks"/"Load failed" (a page error carries the bare message, a console message the
 * "TypeError: " prefix), Firefox as a NetworkError or, for a response body cut off mid-read,
 * "Error in input stream". Next falls back to a normal navigation; a
 * real failure still fails the test's own assertions.
 */
const ABORTED_FETCH =
  /_rsc=|Failed to fetch RSC payload|__nextjs_original-stack-frames|^(TypeError: )?Load failed$|NetworkError when attempting to fetch resource|^(TypeError: )?Error in input stream$/;

/**
 * Development-only React warning: after a Server Action redirect, `next dev` re-renders the whole
 * tree on the client, including the root layout's pre-paint theme script. The script already ran
 * on load; production builds (what CI tests) don't emit this warning.
 */
const DEV_ONLY = /Encountered a script tag while rendering React component/;

/**
 * Playwright's trace recorder injects its snapshot script into every frame; the email embed's
 * preview is a script-less `sandbox=""` srcdoc frame, so Chrome logs the blocked injection. The
 * email HTML itself never contains scripts (asserted in email-html.test.ts and embed-builder.spec.ts).
 */
const TRACE_IN_SANDBOX = /^Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed/;

/** Fails the current test on any browser error (hydration mismatches, exceptions, CSP). */
export function guardBrowserErrors() {
  let errors: string[] = [];
  test.beforeEach(({ page }) => {
    errors = [];
    page.on("pageerror", (error) => {
      if (!ABORTED_FETCH.test(error.message)) errors.push(`pageerror: ${error.message}`);
    });
    page.on("console", (message) => {
      const text = message.text();
      if (
        message.type() === "error" &&
        !/Failed to load resource/.test(text) &&
        !ABORTED_FETCH.test(text) &&
        !DEV_ONLY.test(text) &&
        !TRACE_IN_SANDBOX.test(text)
      ) {
        errors.push(`console: ${text}`);
      }
    });
  });
  test.afterEach(() => {
    expect(errors, errors.join("\n")).toEqual([]);
  });
}

/** Zero serious/critical axe violations (NFR-008). */
/**
 * Frames axe must skip: it runs inside every frame, and a script-less `sandbox=""` frame never
 * answers, so the run would hang. The email embed's preview is one; its content is an email, not
 * a page, and the panel around it is still checked.
 */
const AXE_EXCLUDE = ['iframe[title="Email preview"]'];

export async function expectAccessible(page: Page) {
  // Let enter transitions (a dialog fading in) finish: axe measures contrast on what is painted,
  // and a half-faded dialog reads as low contrast.
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
  );
  const builder = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]);
  for (const selector of AXE_EXCLUDE) builder.exclude(selector);
  const results = await builder.analyze();
  const blocking = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  // For contrast failures, include the measured colors so a CI failure explains itself.
  const detail = (n: (typeof blocking)[number]["nodes"][number]) => {
    const data = n.any.find((c) => c.id === "color-contrast")?.data as
      { fgColor?: string; bgColor?: string; contrastRatio?: number } | undefined;
    return data?.fgColor
      ? `${n.target.join(" ")} (${data.fgColor} on ${data.bgColor}, ${data.contrastRatio})`
      : n.target.join(" ");
  };
  expect(blocking.map((v) => `${v.id}: ${v.nodes.map(detail).join(", ")}`)).toEqual([]);
}

/** Signs up, verifies by email, and lands on the dashboard. */
export async function signUpVerified(page: Page, name: string, prefix: string): Promise<string> {
  const email = uniqueEmail(prefix);
  await resetRateLimits();
  await page.goto("/signup");
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/check-email/);
  await page.goto(await waitForEmailLink(email, /verify/i));
  await expect(page).toHaveURL(/\/home/);
  return email;
}

/**
 * Picks an option in a shadcn Select or Combobox: opens the trigger, then clicks the option
 * (rendered in a portal, so it is looked up on the page, not inside the trigger's form).
 */
export async function pickOption(page: Page, trigger: Locator, option: string | RegExp) {
  await trigger.click();
  await page.getByRole("option", { name: option, exact: typeof option === "string" }).click();
}

/**
 * Picks `iso` (yyyy-MM-dd) in a shadcn DatePicker: opens it and pages forward to that month.
 * Only the open picker counts, for its days and its month buttons: one that was just used is still in the
 * page while it fades out, and its month, or its button, would be taken for this one's.
 */
export async function pickDate(page: Page, trigger: Locator, iso: string) {
  await trigger.click();
  const open = page.locator('[data-slot="popover-content"][data-state="open"]');
  const day = open.locator(`td[data-day="${iso}"] button`);
  for (let i = 0; i < 24 && !(await day.isVisible()); i++) {
    await open.getByRole("button", { name: "Go to the Next Month" }).click();
  }
  await day.click();
}

/**
 * Waits until React has hydrated the page's first form. Typing earlier is lost: hydration puts a
 * controlled input back to its state value (seen in WebKit against the slower dev server).
 */
/**
 * A section's add button, found in its heading's line (the section's own "+ Add …", never at the
 * section's foot nor in the top bar): fails when the button is anywhere else.
 */
export function sectionAdd(page: Page, section: string, label: string) {
  return page.locator("[data-section-head]", { has: page.getByRole("heading", { name: section, exact: true }) }).getByRole("link", { name: label, exact: true });
}

/**
 * The top bar reads "<place> / <level> / …" (docs/04-development/ui-shell.md): the place (the lit
 * sidebar row) is the title, each level after it. With no levels, the page is the place itself.
 */
export async function expectTopBar(page: Page, place: string | RegExp, levels: (string | RegExp)[] = []) {
  const bar = page.locator("[data-shell=top-bar]");
  await expect(bar.locator("h1")).toHaveText(place);
  await expect(bar.locator("[data-shell=crumb]")).toHaveText(levels.map((l) => (typeof l === "string" ? `/ ${l}` : l)));
}

export async function waitForHydration(page: Page) {
  await page.waitForFunction(() => {
    const form = document.querySelector("main form");
    return !!form && Object.keys(form).some((key) => key.startsWith("__reactFiber$"));
  });
}

/**
 * Waits until a configuration page (rule 13: no Save button, saving on change) has saved every
 * change: nothing waiting or running, and no refused value.
 */
export async function expectSaved(page: Page) {
  await expect(page.locator("main form[data-saving]")).toHaveCount(0);
  // A page may hold more than one form (Access: sign-ups, sign-in options): one saved, none refused.
  const status = page.locator("main form > [role=status]");
  await expect(status.filter({ hasText: /^Saved\.$/ }).first()).toHaveText("Saved.");
  await expect(status.filter({ hasText: "Not saved." })).toHaveCount(0);
}

/** An item's page saved from its footer (a team's Settings, an app): Save, then the footer's "Saved.". */
export async function saveFromFooter(page: Page) {
  const footer = page.locator("[data-shell=save-footer]");
  await footer.getByRole("button", { name: /^Save/ }).click();
  await expect(footer.getByRole("status")).toHaveText("Saved.");
}

/** Sets username and time zone for a host. */
export async function configureProfile(page: Page, username: string, timeZone: string) {
  await page.goto("/settings");
  await waitForHydration(page);
  await page.getByLabel("Username").fill(username);
  await expectSaved(page);
  await page.goto("/settings/preferences");
  await waitForHydration(page);
  // A new account may already have this zone (the server's default): then nothing is saved.
  const zone = timeZone.replaceAll("_", " ");
  if ((await page.getByLabel("Time zone").textContent())?.includes(zone)) return;
  await pickOption(page, page.getByLabel("Time zone"), zone);
  await expectSaved(page);
}

/**
 * Creates an event type through the UI (the new page, then its editor's Limits & buffers for a
 * minimum notice) and ends on the Event types list.
 */
export async function createEventType(page: Page, title: string, options: { minNotice?: string } = {}) {
  await page.goto("/event-types/new");
  await waitForHydration(page);
  await page.getByLabel("Title").fill(title);
  const save = page.locator("[data-shell=save-footer]").getByRole("button", { name: "Save" });
  await save.click();
  await expect(page).toHaveURL(/\/event-types\/[^/]+\/basics$/);
  if (options.minNotice !== undefined) {
    await page.goto(page.url().replace(/\/basics$/, "/limits"));
    await waitForHydration(page);
    await page.getByLabel("Minimum notice", { exact: true }).fill(options.minNotice);
    await save.click();
    await expect(page.getByRole("status").filter({ hasText: "Event type saved." })).toBeVisible();
  }
  await page.goto("/event-types");
  await expect(page.getByRole("link", { name: title, exact: true })).toBeVisible();
}

/** On a booking page: picks the first bookable day (advancing months if needed) and returns the day button. */
export async function pickFirstAvailableDay(page: Page) {
  const calendar = page.locator('section[aria-label="Choose a date"]');
  const days = calendar.getByRole("group", { name: "Days" });
  const available = days.locator("button:not([disabled])");
  for (let i = 0; i < 3; i++) {
    await expect(calendar).toHaveAttribute("aria-busy", "false", { timeout: 15_000 });
    if ((await available.count()) > 0) break;
    await page.getByRole("button", { name: "Next month" }).click();
  }
  await available.first().click();
  await expect(days.locator('button[aria-pressed="true"]')).toHaveCount(1);
}

/** Clears auth rate-limit counters, including the per-email ones a test's own address doesn't reset. */
export async function resetRateLimits() {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) return;
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    await pool.query('DELETE FROM "rate_limit"');
  } finally {
    await pool.end();
  }
}

export async function firstSlotButton(page: Page) {
  const slot = page.locator('section[aria-label="Choose a time"] li button').first();
  await expect(slot).toBeVisible();
  return slot;
}

/** Reads one value straight from the app database (assertions the UI doesn't show). */
export async function queryValue<T>(text: string, values: unknown[]): Promise<T | undefined> {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("E2E_DATABASE_URL or DATABASE_URL is required");
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    const result = await pool.query(text, values);
    return result.rows[0] ? (Object.values(result.rows[0])[0] as T) : undefined;
  } finally {
    await pool.end();
  }
}

/** Runs one statement against the app database (setup the UI can't do, e.g. the first admin). */
export async function execSql(text: string, values: unknown[] = []): Promise<void> {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("E2E_DATABASE_URL or DATABASE_URL is required");
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    await pool.query(text, values);
  } finally {
    await pool.end();
  }
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Signs up and gives the account its server role. On an empty database the first account becomes
 * the admin, so a member is set to "user" explicitly.
 */
export async function signUpAs(page: Page, role: "admin" | "user", name: string, prefix: string): Promise<string> {
  const email = await signUpVerified(page, name, prefix);
  await execSql(`UPDATE "user" SET role = $1 WHERE email = $2`, [role, email]);
  await page.reload();
  return email;
}

/** An admin makes a team from Teams' "+ Team" (nobody in it yet); returns its id. */
export async function createTeamAsAdmin(page: Page, name: string): Promise<string> {
  await page.goto("/teams?sheet=new");
  const sheet = page.locator("[data-shell=sheet]");
  await waitForHydration(page);
  await sheet.getByLabel("Name", { exact: true }).fill(name);
  await sheet.getByRole("button", { name: /^Create team/ }).click();
  await expect(page).toHaveURL(/\/teams\/[^/?]+$/);
  return new URL(page.url()).pathname.split("/")[2];
}

/** An admin adds an existing account to a team from the Members tab's Add member sheet. */
export async function addMemberAsAdmin(page: Page, teamId: string, email: string, options: { manager?: boolean } = {}) {
  await page.goto(`/teams/${teamId}?tab=members&sheet=add&find=${encodeURIComponent(email)}`);
  const sheet = page.locator("[data-shell=sheet]");
  await waitForHydration(page);
  await sheet.getByRole("combobox").click();
  await page.getByRole("option", { name: new RegExp(escapeRegExp(email)) }).click();
  if (options.manager) await sheet.getByRole("switch", { name: "Manager" }).click();
  await sheet.getByRole("button", { name: /^Add member/ }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole("table", { name: "Team members" }).getByRole("row").filter({ hasText: email })).toBeVisible();
}

/** The labels of the sidebar's places (A2), Settings at the foot not included. */
export async function topLevelMenu(page: Page): Promise<string[]> {
  return page
    .locator("[data-shell=panel] [data-shell=nav] [data-shell=nav-item]")
    .evaluateAll((items) => items.map((item) => item.querySelector("span.flex-1")?.textContent?.trim() ?? ""));
}

/** Signs out from Settings > Profile (there is no account menu: the sidebar's picture opens Profile). */
export async function signOut(page: Page) {
  await page.goto("/settings");
  await waitForHydration(page);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
}
