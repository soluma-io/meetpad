import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  resolve: { alias: { "@": root } },
  test: {
    // A change to any of these runs every test, also under `--changed` (CI's pull request runs,
    // .github/workflows/tests.yml): they reach every test without an import the graph can see.
    // Migrations run in the integration suite's global setup. package.json and its lockfile are
    // left to CI's scripts/ci/select-tests.mjs, which runs everything for a dependency change but
    // not for the version a release bumps.
    forceRerunTriggers: [
      "**/{vitest,vite}.config.*",
      "**/tsconfig.json",
      "**/.nvmrc",
      "**/db/migrations/**",
      "**/tests/integration/global-setup.ts",
    ],
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["{lib,features,jobs,db,components}/**/*.test.{ts,tsx}", "scripts/**/*.test.mjs"],
          exclude: ["**/*.int.test.{ts,tsx}"],
          environment: "node",
          // Property-based and budget tests are CPU-heavy; shared CI runners with coverage
          // instrumentation can take several times longer than a laptop.
          testTimeout: 20_000,
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: ["tests/integration/**/*.int.test.ts"],
          environment: "node",
          globalSetup: ["tests/integration/global-setup.ts"],
          setupFiles: ["tests/integration/setup-pg-overlap.ts"],
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 120_000,
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["lib/**/*.{ts,tsx}", "features/**/*.{ts,tsx}", "jobs/**/*.ts", "db/**/*.ts"],
      // UI components and Next.js request glue (server actions, session helpers, startup) need a
      // running Next server and are covered by the Playwright suite (tests/e2e), not unit coverage.
      exclude: [
        "**/*.test.{ts,tsx}",
        "**/*.d.ts",
        "db/schema/**",
        "**/components/**",
        "**/server/actions.ts",
        "lib/auth/client.ts",
        "lib/auth/session.ts",
        "lib/auth/server.ts",
        "lib/bootstrap.ts",
        "lib/cn.ts",
      ],
      thresholds: { lines: 80, functions: 80, statements: 80, branches: 75 },
    },
  },
});
