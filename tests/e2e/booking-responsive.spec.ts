import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { devices, expect, type Frame, type Page, test } from "./fixtures";
import { configureProfile, createEventType, signUpVerified } from "./helpers";

/**
 * Booking with as little scrolling as possible (BKG-002, EMB-001/002, NFR-018): the layout
 * follows the booker's own width, picking a day brings its times into view, and an inline embed
 * shrinks back when its content does.
 */

let server: Server;
let hostOrigin = "";
let hostHtml = "";
let calLink = "";

test.beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(hostHtml);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  hostOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test.beforeEach(async ({ page }) => {
  if (calLink) return;
  await signUpVerified(page, "Rhea Responsive", "responsive");
  const username = `rhea${Date.now().toString(36)}`;
  await configureProfile(page, username, "UTC");
  await createEventType(page, "Intro call", { minNotice: "0" });
  calLink = `${username}/intro-call`;
});

const partner = (appOrigin: string, call: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Partner</title></head>
<body style="margin:0"><header style="height:60px">Partner site</header><div id="cal"></div>
<script src="${appOrigin}/embed.js"></script><script>${call}</script></body></html>`;

const DAYS = 'section[aria-label="Choose a date"] [role=group] button:not([disabled])';
const TIMES = 'section[aria-label="Choose a time"] li button';

async function bookingFrame(page: Page): Promise<Frame> {
  const frame = await (await page.waitForSelector("iframe")).contentFrame();
  await frame!.waitForSelector('section[aria-label="Choose a date"][aria-busy="false"]', { timeout: 20_000 });
  return frame!;
}

/** True when the document needs no scrolling at all. */
const fits = (scope: Page | Frame) => scope.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight);

test("on a phone the day strip follows the details and opens on the first bookable day's times", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, timezoneId: "UTC" });
  const phone = await context.newPage();
  await phone.goto(`/${calLink}`);
  const dates = phone.locator('section[aria-label="Choose a date"]');
  await expect(dates).toHaveAttribute("aria-busy", "false", { timeout: 20_000 });

  // Details, then the day strip: no heading row and no time zone row between them.
  const details = (await phone.locator("aside").boundingBox())!;
  const strip = (await dates.boundingBox())!;
  expect(Math.round(strip.y)).toBe(Math.round(details.y + details.height));
  // The time zone and clock fold into the details' line, which opens them.
  const zone = phone.getByRole("button", { name: /UTC · (12h|24h)/ });
  await expect(zone).toBeVisible();
  expect((await zone.boundingBox())!.y).toBeLessThan(strip.y);
  await expect(phone.getByLabel("Time zone")).toBeHidden();
  await zone.tap();
  await expect(phone.getByLabel("Time zone")).toBeVisible();
  await zone.tap();
  await expect(phone.getByLabel("Time zone")).toBeHidden();

  // The first bookable day is chosen and its times come into view; no empty prompt.
  await expect(dates.locator('[role=group] button[aria-pressed="true"]')).toHaveCount(1);
  await expect(phone.locator(TIMES).first()).toBeInViewport();
  await expect(phone.getByText("Select a date to see available times.")).toBeHidden();

  // Another day: its times come into view, in two columns. (The first may be today, late in the day, with one time.)
  // At a month's end the strip may hold one bookable day; then the other day is the next month's first.
  let other = phone.locator(DAYS).nth(1);
  if ((await phone.locator(DAYS).count()) < 2) {
    await phone.getByRole("button", { name: "Next month" }).tap();
    await expect(dates).toHaveAttribute("aria-busy", "false", { timeout: 20_000 });
    other = phone.locator(DAYS).first();
  }
  await other.tap();
  await expect(other).toHaveAttribute("aria-pressed", "true");
  await expect(phone.locator(TIMES).first()).toBeInViewport();
  const [a, b] = await Promise.all([0, 1].map(async (i) => (await phone.locator(TIMES).nth(i).boundingBox())!));
  expect(Math.round(a.y)).toBe(Math.round(b.y));
  expect(b.x).toBeGreaterThan(a.x + a.width);

  // The card is the page: it reaches down to the footer, with no empty ground under it.
  const card = (await phone.locator("main [data-slot=card]").boundingBox())!;
  const footer = (await phone.locator("footer").boundingBox())!;
  expect(card.y + card.height).toBeGreaterThanOrEqual(footer.y - 1);
  await context.close();
});

test("a popup in a laptop window shows the calendar and times without scrolling", async ({ browser, baseURL }) => {
  hostHtml = partner(new URL(baseURL!).origin, `Meetpad.popup({ calLink: "${calLink}" });`);
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, timezoneId: "UTC" });
  const page = await context.newPage();
  await page.goto(hostOrigin);
  const frame = await bookingFrame(page);
  await frame.locator(DAYS).first().click();
  await expect(frame.locator(TIMES).first()).toBeVisible();
  expect(await fits(frame)).toBe(true);
  await context.close();
});

test("an inline embed shrinks back when its content gets shorter", async ({ browser, baseURL }) => {
  hostHtml = partner(new URL(baseURL!).origin, `Meetpad.inline({ calLink: "${calLink}", elementOrSelector: "#cal" });`);
  const context = await browser.newContext({ ...devices["Pixel 7"], timezoneId: "UTC" });
  const page = await context.newPage();
  await page.goto(hostOrigin);
  const frame = await bookingFrame(page);
  const iframe = page.locator("#cal iframe");
  const height = async () => Math.round((await iframe.boundingBox())!.height);
  /** Where the booking card ends inside the iframe: the iframe should end there too, no gap. */
  const contentBottom = () => frame.evaluate(() => Math.ceil(document.querySelector("main")!.firstElementChild!.getBoundingClientRect().bottom));

  // The strip opens on a day with its times; opening the time zone controls grows the iframe.
  await expect(frame.locator(TIMES).first()).toBeVisible();
  const before = await height();
  const zone = frame.getByRole("button", { name: /UTC · (12h|24h)/ });
  await zone.tap();
  await expect(frame.getByLabel("Time zone")).toBeVisible();
  await expect.poll(height).toBeGreaterThan(before);
  const opened = await height();

  // Closing them shrinks it back, leaving no gap.
  await zone.tap();
  await expect(frame.getByLabel("Time zone")).toBeHidden();
  await expect.poll(height).toBeLessThan(opened);
  await expect.poll(async () => (await height()) - (await contentBottom())).toBeLessThanOrEqual(2);
  await context.close();
});

test("on a phone the popup opens full screen with a reachable close button", async ({ browser, baseURL }) => {
  hostHtml = partner(new URL(baseURL!).origin, `Meetpad.popup({ calLink: "${calLink}" });`);
  const context = await browser.newContext({ ...devices["iPhone SE"], timezoneId: "UTC" });
  const page = await context.newPage();
  await page.goto(hostOrigin);
  await bookingFrame(page);
  const viewport = page.viewportSize()!;
  const box = (await page.getByRole("dialog", { name: "Book a meeting" }).boundingBox())!;
  expect([box.x, box.y, box.width, box.height].map(Math.round)).toEqual([0, 0, viewport.width, viewport.height]);
  const close = page.getByRole("button", { name: "Close" });
  await expect(close).toBeInViewport({ ratio: 1 });
  await close.tap();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await context.close();
});

test("a desktop popup fits its content instead of leaving empty space below it", async ({ browser, baseURL }) => {
  hostHtml = partner(new URL(baseURL!).origin, `Meetpad.popup({ calLink: "${calLink}" });`);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "UTC" });
  const page = await context.newPage();
  await page.goto(hostOrigin);
  const frame = await bookingFrame(page);
  const dialog = page.getByRole("dialog", { name: "Book a meeting" });
  const contentBottom = () => frame.evaluate(() => Math.ceil(document.querySelector("main")!.firstElementChild!.getBoundingClientRect().bottom));
  // The first day's times load after the first resize: wait for them, then for the popup to follow.
  await expect(frame.locator(TIMES).first()).toBeVisible();
  await expect.poll(async () => Math.round((await dialog.boundingBox())!.height) - (await contentBottom())).toBeLessThanOrEqual(2);
  await expect.poll(() => fits(frame)).toBe(true);
  await context.close();
});

test("on a phone the booking form is short and its button stays on screen", async ({ browser }) => {
  const context = await browser.newContext({ ...devices["iPhone SE"], timezoneId: "UTC" });
  const phone = await context.newPage();
  await phone.goto(`/${calLink}`);
  await expect(phone.locator('section[aria-label="Choose a date"]')).toHaveAttribute("aria-busy", "false", { timeout: 20_000 });
  await phone.locator(DAYS).first().tap();
  await phone.locator(TIMES).first().tap();
  await expect(phone.getByLabel("Your name")).toBeVisible();

  // Optional fields are folded until asked for.
  await expect(phone.getByLabel("Notes (optional)")).toHaveCount(0);
  await expect(phone.getByLabel("Guests (optional)")).toHaveCount(0);
  await phone.getByRole("button", { name: "Add a note" }).tap();
  await expect(phone.getByLabel("Notes (optional)")).toBeVisible();

  // The confirm button is on screen without scrolling, wherever the form is scrolled to.
  await phone.evaluate(() => window.scrollTo(0, 0));
  await expect(phone.getByRole("button", { name: "Confirm booking" })).toBeInViewport({ ratio: 1 });
  await context.close();
});
