import { defineConfig, devices } from "@playwright/test";

/**
 * Live check: a smoke run against a running MeetPad (`npm run live-check`). No database, no
 * Mailpit, no web server started here; see docs/04-development/live-check.md. The normal E2E run
 * (playwright.config.ts) only looks in tests/e2e, so it never picks this up.
 */
const baseURL = process.env.BASE_URL;
if (!baseURL) throw new Error("Set BASE_URL to the instance to check, e.g. BASE_URL=https://cal.example.com");

export default defineConfig({
  testDir: "./tests/live",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  outputDir: "test-results/live",
  use: { baseURL, trace: "retain-on-failure", ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
  projects: [{ name: "live" }],
});
