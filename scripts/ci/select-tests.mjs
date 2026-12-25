#!/usr/bin/env node
/**
 * Which browser tests a pull request needs (.github/workflows/ci.yml, job `scope`).
 *
 *   node scripts/ci/select-tests.mjs <base-ref> [<head-ref>]
 *   # prints {"e2e": "all" | [spec paths], "sso": bool, "vitest": "all" | "changed"}
 *
 * Without <head-ref> it compares the working tree. The reasons go to stderr.
 *
 * Vitest finds the unit and integration tests a change touches by itself (`--changed`, through the
 * import graph), except for a dependency change: package.json and package-lock.json run every
 * test, unless the change is only the version a release bumps (`vitest: "all"`). Playwright cannot: the specs drive a running server and import none of the app's
 * code. So this maps the changed paths to the specs of the same area. A path the table does not
 * know runs every spec, as does anything shared (lib/, components/, db/, the config): a wrong guess
 * costs time, never coverage, and the full suite runs after every merge to main anyway (full.yml).
 *
 * A new spec belongs in an area below; a new feature directory gets an area of its own, or until
 * then runs everything.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const E2E_DIR = "tests/e2e";

/** Areas of the app: their specs, and whether the SSO lab (tests/sso, Keycloak) runs too. */
export const AREAS = {
  "self-serve": { specs: ["self-serve"] },
  auth: { specs: ["foundation", "i18n-auth", "two-factor", "admin-sso", "settings", "tenants"], sso: true },
  sso: { specs: ["admin-sso"], sso: true },
  shell: { specs: ["navigation", "shell", "layout-rules", "system-rules", "i18n-shell", "focus", "view-tabs", "settings", "access-map", "leave-guard"] },
  home: { specs: ["home", "payments-review", "i18n-shell", "foundation"] },
  bookings: {
    specs: ["bookings-sheet", "reports", "booking-changes", "host-booking", "booking-power", "booking-name-verification", "scheduling", "i18n-bookings", "view-tabs", "payments", "payments-review", "shell", "self-serve"],
  },
  booking: {
    specs: ["scheduling", "booking-responsive", "booking-power", "booking-name-verification", "accessibility", "i18n-booking", "i18n-manage", "german", "editor-settings", "embed"],
  },
  "event-types": {
    specs: ["editor", "editor-settings", "team-type-schedule", "event-types-list", "i18n-event-types", "view-tabs", "focus", "scheduling", "teams", "layout-rules", "leave-guard"],
  },
  availability: { specs: ["availability", "time-off-cover", "i18n-availability", "scheduling", "organization"] },
  calendars: { specs: ["calendars", "admin-delegation", "i18n-settings", "home"] },
  delegation: { specs: ["admin-delegation", "admin-security"] },
  embed: { specs: ["embed", "embed-builder", "embed-mobile", "i18n-embed", "booking-responsive", "accessibility"] },
  teams: { specs: ["teams", "team-no-hosts", "team-type-schedule", "reports", "organization", "i18n-teams", "view-tabs", "webhooks", "routing-forms", "access-map", "leave-guard"] },
  "routing-forms": { specs: ["routing-forms", "i18n-automation", "i18n-manage", "view-tabs", "embed"] },
  automation: { specs: ["webhooks", "i18n-automation", "i18n-event-types", "leave-guard"] },
  payments: { specs: ["payments", "payments-review", "home", "tenants"] },
  settings: { specs: ["settings", "i18n-settings", "focus", "shell", "two-factor", "impersonation", "foundation", "access-map"] },
  security: { specs: ["two-factor", "impersonation", "settings"] },
  admin: {
    specs: ["admin", "admin-security", "admin-blocklist", "admin-sso", "admin-delegation", "i18n-admin", "system-rules", "organization", "payments-review", "webhooks", "domains", "access-map"],
  },
  "admin-users": { specs: ["admin", "i18n-admin", "impersonation", "organization"] },
  audit: { specs: ["admin-security"] },
  blocklist: { specs: ["admin-blocklist"] },
  impersonation: { specs: ["impersonation"] },
  apps: { specs: ["admin-security", "calendars", "i18n-settings"] },
  attributes: { specs: ["routing-forms", "teams", "layout-rules"] },
  platform: { specs: ["platform", "tenants", "domains"] },
  domains: { specs: ["domains", "tenants"] },
  mail: { specs: ["foundation", "scheduling", "booking-name-verification", "german", "i18n-manage", "two-factor"] },
  api: { specs: ["admin-security", "platform"] },
  instance: { specs: ["admin", "system-rules", "i18n-admin", "foundation"] },
  health: { specs: ["foundation"] },
  // The page that stands in a page's place: nothing there, an error, an organization turned off, booking paused.
  notices: { specs: ["not-found", "organization", "access-map", "platform", "self-serve"] },
};

/**
 * Path rules, first match wins. `none`: no browser test (another job covers it, or nothing runs
 * it); `all`: every spec; `sso`: the SSO lab only; `areas`: those areas' specs.
 */
export const RULES = [
  // Text and files no test reads; the unit, integration, docker and lint jobs cover the rest.
  [/^docs\//, "none"],
  [/\.md$/, "none"],
  [/^(LICENSE|NOTICE)$/, "none"],
  [/^\.(gitignore|dockerignore|prettierrc.*|prettierignore|editorconfig)$/, "none"],
  [/\.test\.(ts|tsx|mjs)$/, "none"],
  [/^tests\/(integration|live)\//, "none"],
  [/^(deploy|scripts\/(loadtest|openapi|screenshots))/, "none"],
  [/^(Dockerfile|docker-compose[^/]*\.yml|components\.json|eslint[^/]*\.mjs|vitest\.config\.mts|drizzle\.config\.ts|playwright\.live\.config\.ts)$/, "none"],
  [/^\.github\/(?!workflows\/ci\.yml$|workflows\/tests\.yml$)/, "none"],
  // The SSO lab.
  [/^(tests\/sso\/|playwright\.sso\.config\.ts$|dev\/(keycloak|authentik)\/)/, "sso"],
  [/^dev\/radicale\//, { areas: ["calendars"] }],
  [/^public\/embed\.js$/, { areas: ["embed"] }],
  [/^public\//, { areas: ["shell"] }],
  // Public pages.
  [/^app\/\(auth\)\/(front_door|settings\/welcome)\//, { areas: ["self-serve"] }],
  [/^app\/\(auth\)\//, { areas: ["auth"] }],
  [/^app\/\(site\)\/(\[username\]|booking|page\.tsx|layout\.tsx)/, { areas: ["booking"] }],
  [/^app\/\(site\)\/team\//, { areas: ["teams", "booking"] }],
  [/^app\/\(site\)\/forms\//, { areas: ["routing-forms"] }],
  [/^app\/\(site\)\/(join|about)\//, { areas: ["admin"] }],
  [/^app\/\(site\)\/organization_unavailable\//, { areas: ["platform"] }],
  [/^app\/embed\//, { areas: ["embed"] }],
  // Signed-in pages.
  [/^app\/\(dashboard\)\/(@nav\/|layout\.tsx$)/, { areas: ["shell"] }],
  [/^app\/\(dashboard\)\/home\//, { areas: ["home"] }],
  [/^app\/\(dashboard\)\/bookings\//, { areas: ["bookings"] }],
  [/^app\/\(dashboard\)\/event-types\//, { areas: ["event-types"] }],
  [/^app\/\(dashboard\)\/availability\/calendars\//, { areas: ["calendars"] }],
  [/^app\/\(dashboard\)\/availability\//, { areas: ["availability"] }],
  [/^app\/\(dashboard\)\/routing-forms\//, { areas: ["routing-forms"] }],
  [/^app\/\(dashboard\)\/teams\//, { areas: ["teams"] }],
  [/^app\/\(dashboard\)\/settings\/\(organization\)\//, { areas: ["admin"] }],
  [/^app\/\(dashboard\)\/settings\/integrations\//, { areas: ["calendars", "automation", "apps"] }],
  [/^app\/\(dashboard\)\/settings\/\(organization\)\/billing\//, { areas: ["self-serve"] }],
  [/^app\/\(dashboard\)\/settings\/payments\//, { areas: ["payments"] }],
  [/^app\/\(dashboard\)\/settings\/security\//, { areas: ["security"] }],
  [/^app\/\(dashboard\)\/settings\//, { areas: ["settings"] }],
  // API routes.
  [/^app\/api\/auth\//, { areas: ["auth"] }],
  [/^app\/api\/(admin|branding)\//, { areas: ["admin"] }],
  [/^app\/api\/bookings\//, { areas: ["bookings"] }],
  [/^app\/api\/health\//, { areas: ["health"] }],
  [/^app\/api\/insights\//, { areas: ["home", "bookings"] }],
  [/^app\/api\/integrations\//, { areas: ["calendars"] }],
  [/^app\/api\/payments\//, { areas: ["payments"] }],
  [/^app\/api\/(platform|soluma)\//, { areas: ["platform"] }],
  [/^app\/api\/public\//, { areas: ["booking", "embed"] }],
  [/^app\/api\/routing-forms\//, { areas: ["routing-forms"] }],
  [/^app\/api\/(v1|metrics)\//, { areas: ["api"] }],
  [/^app\/api\/(signup|billing)\//, { areas: ["self-serve"] }],
  [/^app\/api\/sms\//, { areas: ["automation"] }],
  // The not-found and error pages and the notice they share (also the turned-off and paused notices).
  [/^app\/(\((site|auth|dashboard)\)\/)?(not-found|error)\.tsx$|^app\/global-error\.tsx$|^components\/(notice|not-found-notice|error-notice)\.tsx$/, { areas: ["notices"] }],
  // Features, by directory.
  // A person's limits are a view of Availability; the tab row of the four views is on Calendars too.
  [/^features\/settings\/components\/personal-limits\.tsx$/, { areas: ["availability"] }],
  [/^features\/schedules\/(views\.ts|components\/availability-(tabs|views)\.tsx)$/, { areas: ["availability", "calendars", "shell"] }],
  // The limits' fields are a team's too, and Settings' server code saves a person's limits.
  [/^features\/teams\/components\/team-limits\.tsx$/, { areas: ["teams", "availability"] }],
  [/^features\/settings\/server\//, { areas: ["settings", "availability"] }],
  [/^features\/(account|settings)\//, { areas: ["settings"] }],
  [/^features\/admin-users\//, { areas: ["admin-users"] }],
  [/^features\/(admin-teams|teams)\//, { areas: ["teams"] }],
  [/^features\/api\//, { areas: ["api"] }],
  [/^features\/apps\//, { areas: ["apps"] }],
  [/^features\/attributes\//, { areas: ["attributes"] }],
  [/^features\/audit\//, { areas: ["audit"] }],
  [/^features\/auth\//, { areas: ["auth"] }],
  [/^features\/blocklist\//, { areas: ["blocklist"] }],
  [/^features\/bookings\//, { areas: ["bookings", "booking"] }],
  [/^features\/calendars\//, { areas: ["calendars"] }],
  // The places, the command list and the component that draws both navs: the shell's own lists.
  [/^features\/dashboard\/(nav|commands)\.ts$|^features\/dashboard\/components\/app-nav\.tsx$/, { areas: ["shell", "home"] }],
  [/^features\/insights\//, { areas: ["home", "bookings", "teams"] }],
  [/^features\/dashboard\//, { areas: ["home"] }],
  [/^features\/delegation\//, { areas: ["delegation"] }],
  [/^features\/domains\//, { areas: ["domains"] }],
  [/^features\/embed\//, { areas: ["embed"] }],
  [/^features\/event-types\//, { areas: ["event-types"] }],
  [/^features\/impersonation\//, { areas: ["impersonation"] }],
  [/^features\/instance\//, { areas: ["instance"] }],
  [/^features\/mail\//, { areas: ["mail"] }],
  [/^features\/(out-of-office|schedules)\//, { areas: ["availability"] }],
  [/^features\/payments\//, { areas: ["payments"] }],
  [/^features\/platform\//, { areas: ["platform"] }],
  [/^features\/routing-forms\//, { areas: ["routing-forms"] }],
  [/^features\/(signup|hosted|billing)\//, { areas: ["self-serve"] }],
  [/^features\/sso\//, { areas: ["sso"] }],
  [/^features\/(webhooks|workflows)\//, { areas: ["automation"] }],
  // Parts of lib/ that belong to one area; the rest of lib/ is shared and runs everything (lib/auth
  // too: every signed-in spec rides on the session).
  [/^lib\/availability\//, { areas: ["availability", "booking"] }],
  [/^lib\/email\//, { areas: ["mail"] }],
  [/^lib\/embed\//, { areas: ["embed"] }],
  [/^lib\/integrations\//, { areas: ["calendars"] }],
  [/^lib\/payments\/stripe-billing/, { areas: ["self-serve"] }],
  [/^lib\/payments\//, { areas: ["payments"] }],
  [/^lib\/(navigation|shell)\//, { areas: ["shell"] }],
  [/^lib\/api\//, { areas: ["api"] }],
  [/^jobs\/(billing-seats|hosted-[a-z-]+)\.ts$/, { areas: ["self-serve"] }],
  [/^jobs\/payments\.ts$/, { areas: ["payments"] }],
  [/^jobs\/platform-[^/]+\.ts$/, { areas: ["platform"] }],
  [/^jobs\/domain-recheck\.ts$/, { areas: ["domains"] }],
  [/^jobs\/delegation-provision\.ts$/, { areas: ["delegation"] }],
  [/^jobs\/(workflow-run|form-no-booking|sms-send)\.ts$/, { areas: ["automation"] }],
  [/^components\/shell\//, { areas: ["shell"] }],
];

/** Message namespaces (messages/<locale>/<namespace>.json) by area; `ui` and `common` are everyone's. */
export const MESSAGE_AREAS = {
  "admin-teams": ["teams"],
  admin: ["admin"],
  apps: ["apps"],
  attributes: ["attributes"],
  audit: ["audit"],
  auth: ["auth"],
  automation: ["automation", "routing-forms"],
  availability: ["availability"],
  blocklist: ["blocklist"],
  billing: ["self-serve"],
  booking: ["booking"],
  bookings: ["bookings"],
  decision: ["booking"],
  domains: ["domains"],
  email: ["mail"],
  embed: ["embed"],
  "event-types": ["event-types"],
  impersonation: ["impersonation"],
  integrations: ["calendars", "apps", "automation"],
  manage: ["booking"],
  payments: ["payments"],
  "routing-forms": ["routing-forms"],
  settings: ["settings"],
  shell: ["shell"],
  signup: ["self-serve"],
  sso: ["sso"],
  "team-members": ["teams"],
  "team-schedules": ["teams", "availability"],
  teams: ["teams"],
  "two-factor": ["security"],
  notice: ["notices"],
  welcome: ["self-serve"],
};

const spec = (name) => `${E2E_DIR}/${name}.spec.ts`;

/**
 * @param {string[]} files changed paths, relative to the repository root
 * @param {{ specFiles: string[], helperFiles?: string[], importers: (helper: string) => string[], removedText?: string[], specText?: (file: string) => string }} repo
 * @returns {{ e2e: "all" | string[], sso: boolean, vitest: "all" | "changed", why: Record<string, string> }}
 */
export function selectTests(files, repo) {
  const selected = new Set();
  const why = {};
  let all = false;
  let sso = false;
  let vitestAll = false;
  const addAreas = (areas, file) => {
    for (const name of areas) {
      const area = AREAS[name];
      if (!area) throw new Error(`Unknown area ${name} for ${file}`);
      for (const s of area.specs) selected.add(spec(s));
      if (area.sso) sso = true;
    }
    why[file] = areas.join(", ");
  };
  const runAll = (file, reason) => {
    all = true;
    why[file] = `all (${reason})`;
  };

  for (const file of files) {
    if (/^package(-lock)?\.json$/.test(file)) {
      if (repo.versionOnly?.includes(file)) why[file] = "the version only";
      else {
        vitestAll = true;
        runAll(file, "dependencies");
      }
      continue;
    }
    // The tests themselves.
    const e2e = file.match(/^tests\/e2e\/([^/]+)$/);
    if (e2e) {
      if (/\.spec\.ts$/.test(e2e[1])) {
        if (repo.specFiles.includes(file)) selected.add(file); // a deleted spec runs nothing
        why[file] = "itself";
      } else if (/^(global-setup|fake-stripe-server)\.ts$/.test(e2e[1])) {
        runAll(file, "every spec's setup");
      } else {
        const users = repo.importers(e2e[1].replace(/\.ts$/, ""));
        for (const u of users) selected.add(u);
        why[file] = `${users.length} specs import it`;
      }
      continue;
    }
    if (file === "playwright.config.ts" || file === ".github/workflows/ci.yml" || file === ".github/workflows/tests.yml" || file.startsWith("scripts/ci/")) {
      runAll(file, "the E2E setup");
      sso = true;
      continue;
    }
    const message = file.match(/^messages\/[^/]+\/([^/]+)\.json$/);
    if (message) {
      const areas = MESSAGE_AREAS[message[1]];
      if (areas) addAreas(areas, file);
      else runAll(file, "shared messages");
      continue;
    }
    const rule = RULES.find(([re]) => re.test(file));
    if (!rule) {
      runAll(file, "shared");
      continue;
    }
    const action = rule[1];
    if (action === "none") why[file] = "no browser test";
    else if (action === "sso") {
      sso = true;
      why[file] = "SSO lab";
    } else addAreas(action.areas, file);
  }

  // English text a change removed or reworded: the specs that look for it.
  if (!all && repo.removedText?.length && repo.specText) {
    for (const file of [...repo.specFiles, ...(repo.helperFiles ?? [])]) {
      const source = repo.specText(file);
      if (!repo.removedText.some((text) => source.includes(text))) continue;
      if (file.endsWith(".spec.ts")) selected.add(file);
      else for (const u of repo.importers(path.basename(file, ".ts"))) selected.add(u);
      why[file] = "reads text the change rewords";
    }
  }

  const vitest = vitestAll ? "all" : "changed";
  if (all) return { e2e: "all", sso: true, vitest, why };
  return { e2e: [...selected].filter((f) => repo.specFiles.includes(f)).sort(), sso, vitest, why };
}

/** Whether a diff (-U0) of package.json or package-lock.json changes only "version" lines. */
export function onlyVersionChanged(diff) {
  const changed = diff.split("\n").filter((l) => /^[-+](?![-+]{2} )/.test(l));
  return changed.length > 0 && changed.every((l) => /^[-+]\s*"version": "[^"]*",?$/.test(l));
}

/** English strings the diff removes from messages/en: a reworded label breaks the specs that click it. */
export function removedMessageText(diff) {
  const texts = [];
  for (const line of diff.split("\n")) {
    const m = line.match(/^-\s*"[^"]+":\s*"((?:[^"\\]|\\.)*)",?\s*$/);
    if (!m) continue;
    const text = JSON.parse(`"${m[1]}"`);
    // Placeholders and plurals are never matched literally; short words match everything.
    if (text.length >= 4 && !/[{}<]/.test(text)) texts.push(text);
  }
  return texts;
}

export function repoFrom(root) {
  const dir = path.join(root, E2E_DIR);
  const names = readdirSync(dir);
  const specFiles = names.filter((n) => n.endsWith(".spec.ts")).map((n) => `${E2E_DIR}/${n}`);
  const helperFiles = names.filter((n) => n.endsWith(".ts") && !n.endsWith(".spec.ts")).map((n) => `${E2E_DIR}/${n}`);
  const text = new Map();
  const specText = (file) => {
    if (!text.has(file)) text.set(file, readFileSync(path.join(root, file), "utf8"));
    return text.get(file);
  };
  const imports = (file, helper) => new RegExp(`from "\\./${helper}(\\.ts)?"`).test(specText(file));
  // The specs that reach `helper` directly or through other helpers (helpers.ts imports
  // mailpit.ts, world.ts and i18n.ts import helpers.ts).
  const importers = (helper) => {
    const reached = new Set([helper]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const h of helperFiles) {
        const name = path.basename(h, ".ts");
        if (!reached.has(name) && [...reached].some((r) => imports(h, r))) {
          reached.add(name);
          grew = true;
        }
      }
    }
    return specFiles.filter((f) => [...reached].some((r) => imports(f, r)));
  };
  return { specFiles, helperFiles, importers, specText };
}

function main() {
  const [base, head] = process.argv.slice(2);
  if (!base) {
    console.error("usage: select-tests.mjs <base-ref> [<head-ref>]");
    process.exit(2);
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 });
  const files = git("diff", "--name-only", "--no-renames", base, ...(head ? [head] : []), "--").split("\n").filter(Boolean);
  const repo = repoFrom(root);
  const enMessages = files.filter((f) => f.startsWith("messages/en/"));
  repo.versionOnly = ["package.json", "package-lock.json"].filter(
    (f) => files.includes(f) && onlyVersionChanged(git("diff", "-U0", base, ...(head ? [head] : []), "--", f)),
  );
  repo.removedText = enMessages.length ? removedMessageText(git("diff", "-U0", base, ...(head ? [head] : []), "--", ...enMessages)) : [];
  const result = selectTests(files, repo);
  console.error(`${files.length} changed files:`);
  for (const [file, reason] of Object.entries(result.why)) console.error(`  ${file}: ${reason}`);
  console.error(result.e2e === "all" ? "E2E: every spec" : `E2E: ${result.e2e.length} specs`);
  console.log(JSON.stringify({ e2e: result.e2e, sso: result.sso, vitest: result.vitest }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
