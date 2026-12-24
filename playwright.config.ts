import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";

/**
 * Paid bookings (payments.spec.ts) run against a fake Stripe (tests/e2e/fake-stripe-server.ts): the
 * app gets a test key, the fake's webhook secret and the fake as its Stripe API. CI starts both
 * servers itself (.github/workflows/tests.yml); a server you started yourself needs these too.
 */
const fakeStripePort = process.env.FAKE_STRIPE_PORT ?? "12112";
const stripeEnv = {
  STRIPE_SECRET_KEY: "sk_test_e2e_fake",
  STRIPE_WEBHOOK_SECRET: "whsec_e2e_fake",
  STRIPE_API_BASE: `http://localhost:${fakeStripePort}`,
};

export default defineConfig({
  testDir: "./tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL, trace: "retain-on-failure" },
  // Everything runs in Chromium; the core flows (sign-up, booking, time zones, reschedule and
  // cancel) also run in Firefox and WebKit (Safari engine) for NFR-018.
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] }, testMatch: /(foundation|scheduling)\.spec\.ts/ },
    // WebKit also covers the popup embed on an iPhone (NFR-018: iOS Safari).
    { name: "webkit", use: { ...devices["Desktop Safari"] }, testMatch: /(foundation|scheduling|embed-mobile)\.spec\.ts/ },
  ],
  // Reuses a running server locally; CI starts the production build (see .github/workflows/tests.yml).
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : [
        {
          command: "npx tsx tests/e2e/fake-stripe-server.ts",
          url: `${stripeEnv.STRIPE_API_BASE}/__health`,
          // It stops with this runner, even when the runner is killed before it can stop it.
          env: {
            FAKE_STRIPE_PORT: fakeStripePort,
            APP_URL: baseURL,
            STRIPE_WEBHOOK_SECRET: stripeEnv.STRIPE_WEBHOOK_SECRET,
            FAKE_STRIPE_STOP_WITH: String(process.pid),
          },
          reuseExistingServer: true,
          timeout: 30_000,
        },
        { command: "npm run dev", url: `${baseURL}/api/health/live`, env: stripeEnv, reuseExistingServer: true, timeout: 120_000 },
      ],
});
