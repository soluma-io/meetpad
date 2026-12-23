import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AREAS, MESSAGE_AREAS, RULES, onlyVersionChanged, removedMessageText, repoFrom, selectTests } from "./select-tests.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const specFiles = readdirSync(path.join(root, "tests/e2e"))
  .filter((n) => n.endsWith(".spec.ts"))
  .map((n) => `tests/e2e/${n}`);
const repo = {
  specFiles,
  helperFiles: ["tests/e2e/helpers.ts"],
  importers: (helper) => (helper === "i18n" ? ["tests/e2e/german.spec.ts", "tests/e2e/i18n-auth.spec.ts"] : specFiles),
  specText: (file) => readFileSync(path.join(root, file), "utf8"),
};
const select = (...files) => selectTests(files, repo);

describe("select-tests", () => {
  it("runs no browser test for docs, unit and integration tests", () => {
    expect(select("docs/adr/0001.md", "CHANGELOG.md", "lib/ics.test.ts", "tests/integration/auth.int.test.ts")).toMatchObject({
      e2e: [],
      sso: false,
    });
  });

  it("runs an area's specs for a change in that feature", () => {
    const { e2e, sso } = select("features/blocklist/server/actions.ts");
    expect(e2e).toEqual(["tests/e2e/admin-blocklist.spec.ts"]);
    expect(sso).toBe(false);
  });

  it("runs the domains spec for custom domains: the feature, its job, its messages and Settings > General", () => {
    for (const file of ["features/domains/components/domains-section.tsx", "jobs/domain-recheck.ts", "messages/de/domains.json"]) {
      expect(select(file).e2e, file).toEqual(["tests/e2e/domains.spec.ts", "tests/e2e/tenants.spec.ts"]);
    }
    expect(select("app/(dashboard)/settings/(organization)/general/page.tsx").e2e).toContain("tests/e2e/domains.spec.ts");
  });

  it("walks the access map for the shell, Settings, the Organization sections and teams", () => {
    for (const file of ["components/shell/panel.tsx", "features/settings/sections.ts", "app/(dashboard)/settings/(organization)/users/page.tsx", "features/teams/server/service.ts"]) {
      expect(select(file).e2e, file).toContain("tests/e2e/access-map.spec.ts");
    }
    // The lists the sidebar and the command menu are built from, and the component that draws them.
    for (const file of ["features/dashboard/nav.ts", "features/dashboard/commands.ts", "features/dashboard/components/app-nav.tsx"]) {
      expect(select(file).e2e, file).toContain("tests/e2e/access-map.spec.ts");
      expect(select(file).e2e, file).toContain("tests/e2e/shell.spec.ts");
      expect(select(file).e2e, file).toContain("tests/e2e/home.spec.ts");
    }
  });

  it("runs the specs of each view of Availability", () => {
    const calendars = select("app/(dashboard)/availability/calendars/page.tsx").e2e;
    expect(calendars).toContain("tests/e2e/calendars.spec.ts");
    expect(calendars).toContain("tests/e2e/admin-delegation.spec.ts");
    for (const file of ["app/(dashboard)/availability/page.tsx", "app/(dashboard)/availability/time-off/page.tsx", "app/(dashboard)/availability/limits/page.tsx", "features/settings/components/personal-limits.tsx", "features/schedules/components/availability-views.tsx"]) {
      expect(select(file).e2e, file).toContain("tests/e2e/availability.spec.ts");
    }
    // What the views share with a team's page and with Settings runs both areas' specs.
    for (const [file, own] of [["features/teams/components/team-limits.tsx", "teams"], ["features/settings/server/actions.ts", "settings"], ["features/settings/server/service.ts", "settings"]]) {
      expect(select(file).e2e, file).toContain("tests/e2e/availability.spec.ts");
      expect(select(file).e2e, file).toContain(`tests/e2e/${own}.spec.ts`);
    }
    // The tab row is on Calendars too.
    expect(select("features/schedules/components/availability-views.tsx").e2e).toContain("tests/e2e/calendars.spec.ts");
  });

  it("runs the specs that see a feature from another page", () => {
    // Settings a template locks are checked by the layout rules too.
    expect(select("features/event-types/editor/managed.ts").e2e).toContain("tests/e2e/layout-rules.spec.ts");
    // A paused organization's booking sheet.
    expect(select("features/bookings/team-view.ts").e2e).toContain("tests/e2e/self-serve.spec.ts");
    // Home's payments to check.
    expect(select("app/(dashboard)/home/page.tsx").e2e).toContain("tests/e2e/payments-review.spec.ts");
    expect(select("features/payments/server/review.ts").e2e).toContain("tests/e2e/home.spec.ts");
  });

  it("runs a changed spec and the specs that import a changed helper", () => {
    expect(select("tests/e2e/webhooks.spec.ts").e2e).toEqual(["tests/e2e/webhooks.spec.ts"]);
    expect(select("tests/e2e/i18n.ts").e2e).toEqual(["tests/e2e/german.spec.ts", "tests/e2e/i18n-auth.spec.ts"]);
  });

  it("follows a helper through the helpers that import it", () => {
    const real = repoFrom(root);
    // mailpit.ts is imported by helpers.ts, which every spec uses directly or through world.ts.
    expect(real.importers("mailpit")).toEqual(real.importers("helpers"));
    expect(real.importers("helpers")).toContain("tests/e2e/layout-rules.spec.ts");
    expect(real.importers("world")).not.toContain("tests/e2e/webhooks.spec.ts");
  });

  it("runs everything for shared code, config and paths it does not know", () => {
    for (const file of ["lib/env.ts", "lib/auth/session.ts", "components/ui/button.tsx", "db/migrations/0043_x.sql", "proxy.ts", "app/layout.tsx", "messages/en/ui.json", "somewhere/new.ts"]) {
      expect(select(file), file).toMatchObject({ e2e: "all", sso: true });
    }
  });

  it("runs the SSO lab for sign-in changes", () => {
    expect(select("features/auth/server/login.ts").sso).toBe(true);
    expect(select("tests/sso/02-oidc.spec.ts")).toMatchObject({ e2e: [], sso: true });
  });

  it("maps message namespaces to their areas and adds the specs that read reworded text", () => {
    expect(select("messages/de/blocklist.json").e2e).toEqual(["tests/e2e/admin-blocklist.spec.ts"]);
    const reworded = selectTests(["messages/en/blocklist.json"], { ...repo, removedText: ["Save your backup codes"] });
    expect(reworded.e2e).toContain("tests/e2e/two-factor.spec.ts");
  });

  it("reads the English text a diff removes, skipping placeholders and short words", () => {
    const diff = ['-  "save": "Save changes",', '-  "count": "{n} bookings",', '-  "ok": "OK"', '+  "save": "Save"'].join("\n");
    expect(removedMessageText(diff)).toEqual(["Save changes"]);
  });

  // Keeps the tables honest as the app grows.
  it("names only specs that exist, and gives every spec an area", () => {
    const named = new Set(Object.values(AREAS).flatMap((a) => a.specs.map((s) => `tests/e2e/${s}.spec.ts`)));
    for (const file of named) expect(specFiles, file).toContain(file);
    // screens.spec.ts is skipped unless COMPARE_SET is set; world-seed.spec.ts runs with world.ts.
    const unowned = specFiles.filter((f) => !named.has(f) && !/\/(screens|world-seed)\.spec\.ts$/.test(f));
    expect(unowned).toEqual([]);
  });

  it("has an area for every feature, route and message namespace", () => {
    const dirs = (dir) => readdirSync(path.join(root, dir)).filter((n) => statSync(path.join(root, dir, n)).isDirectory());
    const probes = [
      ...dirs("features").map((d) => `features/${d}/x.ts`),
      ...dirs("app/(dashboard)").map((d) => `app/(dashboard)/${d}/page.tsx`),
      ...dirs("app/(site)").map((d) => `app/(site)/${d}/page.tsx`),
      ...dirs("app/api").map((d) => `app/api/${d}/route.ts`),
    ];
    const missing = probes.filter((p) => !RULES.some(([re]) => re.test(p)));
    expect(missing).toEqual([]);
    const namespaces = readdirSync(path.join(root, "messages/en")).map((n) => n.replace(/\.json$/, ""));
    expect(namespaces.filter((n) => !MESSAGE_AREAS[n] && n !== "ui" && n !== "common")).toEqual([]);
    for (const areas of Object.values(MESSAGE_AREAS)) for (const a of areas) expect(AREAS, a).toHaveProperty(a);
    for (const [, action] of RULES) if (action.areas) for (const a of action.areas) expect(AREAS, a).toHaveProperty(a);
  });
});

describe("dependency changes", () => {
  it("runs everything for a dependency, nothing for a release's version bump", () => {
    expect(select("package.json")).toMatchObject({ e2e: "all", vitest: "all" });
    const bump = selectTests(["package.json", "package-lock.json", "CHANGELOG.md"], { ...repo, versionOnly: ["package.json", "package-lock.json"] });
    expect(bump).toMatchObject({ e2e: [], sso: false, vitest: "changed" });
  });

  it("tells a version bump from a dependency change", () => {
    const bump = ['--- a/package.json', '+++ b/package.json', '@@ -3 +3 @@', '-  "version": "0.32.0",', '+  "version": "0.33.0",'].join("\n");
    expect(onlyVersionChanged(bump)).toBe(true);
    expect(onlyVersionChanged(`${bump}\n-    "next": "16.0.0",\n+    "next": "16.1.0",`)).toBe(false);
  });
});
