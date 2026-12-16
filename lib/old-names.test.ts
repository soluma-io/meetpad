import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The project was called OpenCalendar, then LibreCal, and is now MeetPad. Every name in the code,
 * configuration and docs is a MeetPad name, except the compatibility shims listed below: places
 * where outside code, stored data or an existing install still uses the older name, and the
 * project's history and attribution. A new old-name string anywhere else fails this test.
 */

const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** The names, and the short forms they gave cookies, headers, globals and secrets. */
const OLD_NAME = /open-?cal|libre-?cal|\b(?:oc|lc)_[a-z]|\bx-(?:oc|lc)-|__(?:oc|lc)[A-Z]/i;

/** Whole files that are history or attribution, or test the shims; never rewritten. */
const SKIPPED: { path: RegExp; why: string }[] = [
  { path: /^CHANGELOG\.md$/, why: "release history" },
  { path: /^NOTICE$/, why: "AGPL attribution to the original work" },
  { path: /^db\/migrations\//, why: "applied migrations never change" },
  { path: /^docs\/adr\//, why: "decision records keep the names of their time" },
  { path: /(^tests\/|\.test\.tsx?$)/, why: "tests prove the older names are still accepted" },
  { path: /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|pdf|zip|gz)$/, why: "binary" },
];

/** Lines that may still say an older name: each entry's `line` pattern must match the whole reason. */
const ALLOWED: { path: string; line: RegExp; why: string }[] = [
  // Attribution and history (AGPL notices, the README's and security policy's history).
  { path: "README.md", line: /Based on OpenCalendar by|LibreCal is now MeetPad|existing LibreCal install|github\.com\/kudretyilmazz\/opencalendar|called LibreCal up to/, why: "attribution and history" },
  { path: "README.md", line: /OpenCalendar or LibreCal|keep their OpenCalendar names|older .*names/i, why: "upgrade note" },
  { path: "SECURITY.md", line: /^\| (LibreCal 0\.11\.x|OpenCalendar 1\.x) \|/, why: "supported versions table" },
  { path: "Dockerfile", line: /based on OpenCalendar/, why: "attribution" },
  { path: "messages/en/booking.json", line: /based on OpenCalendar/, why: "AGPL source notice" },
  { path: "messages/de/booking.json", line: /auf Basis von OpenCalendar/, why: "AGPL source notice" },
  { path: ".github/workflows/release.yml", line: /ghcr\.io\/<owner>\/librecal/, why: "where 0.11.0 and older were published" },

  // Install compatibility: existing installs keep their database, user, volume and image variable.
  { path: "docker-compose.yml", line: /OPENCALENDAR_IMAGE|:-opencalendar\b|"opencalendar"/, why: "existing installs' database, user and image variable" },
  { path: "deploy/coolify/meetpad.yaml", line: /opencalendar/i, why: "upgrade note for deployments made from the older template" },

  // Wire and storage compatibility shims (see docs/03-architecture/self-hosting.md, renamed names).
  { path: "lib/api/keys.ts", line: /lc_app_/, why: "app secrets issued before 0.21 are still verified" },
  { path: "db/schema/api.ts", line: /`lc_app_` before 0\.21/, why: "app secrets issued before 0.21 are still verified" },
  { path: "lib/api/act-as.ts", line: /LibreCal|librecal-act-as/, why: "LibreCal-Act-As header still accepted" },
  { path: "lib/api/auth.ts", line: /LibreCal-Act-As|lc_app_/, why: "older header and secret prefix still accepted" },
  { path: "lib/api/openapi.ts", line: /LibreCal-Act-As|lc_app_/, why: "documents the accepted older names" },
  { path: "docs/api/openapi.json", line: /LibreCal-Act-As|lc_app_/, why: "generated from lib/api/openapi.ts" },
  { path: "features/webhooks/signature.ts", line: /OpenCalendar/, why: "X-OpenCalendar-* webhook headers still sent" },
  { path: "features/webhooks/headers.ts", line: /x-opencalendar-|X-OpenCalendar-/, why: "the older header prefix stays reserved" },
  { path: "lib/email/templates.tsx", line: /X-OpenCalendar-Booking/, why: "older email header still sent" },
  { path: "lib/jobs/queues.ts", line: /X-OpenCalendar-Booking/, why: "older email header still sent" },
  { path: "lib/security/signed-links.ts", line: /opencalendar:signed-link:v1/, why: "links signed before the rename still verify" },
  { path: "lib/security/captcha.ts", line: /opencalendar:captcha:v1/, why: "challenges issued before the rename still verify" },
  { path: "lib/embed/protocol.ts", line: /opencalendar/, why: "protocol v1 source for frames without embedSource=meetpad" },
  { path: "public/embed.js", line: /OpenCalendar|opencalendar/, why: "embeds written before the rename" },

  // Docs that explain the older names and how to upgrade.
  { path: "docs/03-architecture/self-hosting.md", line: /./, why: "upgrade notes and the renamed-names table" },
  { path: "docs/03-architecture/embeds.md", line: /./, why: "older embed names, still accepted" },
  { path: "docs/03-architecture/api-and-webhooks.md", line: /X-OpenCalendar-|OpenCalendar-Webhooks|LibreCal-Act-As|lc_app_/, why: "older headers and secret prefix" },
  { path: "docs/06-user-guide/embedding-and-integrations.md", line: /OpenCalendar|opencalendar/, why: "older embed names" },
  { path: "docs/03-architecture/security.md", line: /`lc_app_` before 0\.21/, why: "older secret prefix" },
  { path: "docs/02-product/requirements.md", line: /deprecated `X-OpenCalendar-Booking`/, why: "older email header still sent" },
  { path: "docs/05-roadmap/roadmap.md", line: /OpenCalendar v1\.0 \(the project MeetPad is based on\)/, why: "history" },
  { path: "docs/04-development/setup.md", line: /opencal\b/, why: "development databases made before 0.21" },
];

function trackedFiles(): string[] {
  const out = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return out.split("\0").filter(Boolean);
}

function oldNameLines(): { path: string; n: number; text: string }[] {
  const found: { path: string; n: number; text: string }[] = [];
  for (const path of trackedFiles()) {
    if (path === "lib/old-names.test.ts" || SKIPPED.some((s) => s.path.test(path))) continue;
    let text: string;
    try {
      text = readFileSync(join(ROOT, path), "utf8");
    } catch {
      continue; // deleted in the working tree
    }
    if (text.includes("\0")) continue;
    text.split("\n").forEach((line, i) => {
      if (OLD_NAME.test(line)) found.push({ path, n: i + 1, text: line.trim() });
    });
  }
  return found;
}

describe("older project names", () => {
  const lines = oldNameLines();

  it("appear only in the compatibility shims, the history and the attribution", () => {
    const unexplained = lines.filter((l) => !ALLOWED.some((a) => a.path === l.path && a.line.test(l.text))).map((l) => `${l.path}:${l.n}: ${l.text}`);
    expect(unexplained, "Use the MeetPad name, or add a compatibility shim to ALLOWED with its reason").toEqual([]);
  });

  it("has no allowlist entry left without a line to explain", () => {
    const stale = ALLOWED.filter((a) => !lines.some((l) => l.path === a.path && a.line.test(l.text))).map((a) => `${a.path} ${a.line}`);
    expect(stale).toEqual([]);
  });
});

/**
 * Up to 0.36.0 the product was spelled "Meetpad"; it is "MeetPad" now. The older spelling stays only
 * in names that code, stored data or receivers outside depend on, and in the history.
 */
const OLD_SPELLING = /(?<![A-Za-z0-9_])Meetpad(?![A-Za-z0-9_])/;
/** Wire and code names that keep the older spelling, cut from a line before it is checked. */
const SPELLING_KEPT = [
  /\bMeetpad-Act-As\b/g, // API header, sent by apps
  /\bX-Meetpad-[A-Za-z]*/g, // webhook, platform and email headers
  /\bMeetpad-(?:Webhooks|Platform)\/1\b/g, // user agents receivers may match
  // the embed's window.Meetpad API and its members
  /\bMeetpad(?=\.(?:inline|popup|closePopup|floatingButton|on|off|buildUrl|origin|protocolVersion)\b)|(?<=\b(?:window|w)\.|\(window as LoaderWindow\)\.)Meetpad\b|\bMeetpad\?:|(?<=globals: \{ )Meetpad(?=:)/g,
];
/** History: CHANGELOG.md from this release down, applied migrations, and this file. */
const SPELLING_HISTORY = /^(db\/migrations\/|lib\/old-names\.test\.ts$)|\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|pdf|zip|gz)$/;
const CHANGELOG_HISTORY_FROM = "## [0.36.0]";
/** Lines that must say "Meetpad": tests of the upgrade from the older spelling. */
const SPELLING_ALLOWED: { path: string; line: RegExp; why: string }[] = [
  { path: "tests/integration/upgrade-organization-offer.int.test.ts", line: /offer = 'Meetpad\.app'/, why: "a domain-like offer name the check refuses" },
  { path: "tests/integration/meetpad-rename.int.test.ts", line: /spelled "Meetpad"|"Meetpad is open-source|'Meetpad', \$1/, why: "the stored defaults migration 0045 clears" },
];

function oldSpellingLines(): { path: string; n: number; text: string }[] {
  const found: { path: string; n: number; text: string }[] = [];
  for (const path of trackedFiles()) {
    if (SPELLING_HISTORY.test(path)) continue;
    let text: string;
    try {
      text = readFileSync(join(ROOT, path), "utf8");
    } catch {
      continue;
    }
    if (text.includes("\0")) continue;
    let lines = text.split("\n");
    if (path === "CHANGELOG.md") lines = lines.slice(0, Math.max(0, lines.findIndex((l) => l.startsWith(CHANGELOG_HISTORY_FROM))));
    lines.forEach((line, i) => {
      const cut = SPELLING_KEPT.reduce((l, kept) => l.replace(kept, ""), line);
      if (OLD_SPELLING.test(cut)) found.push({ path, n: i + 1, text: line.trim() });
    });
  }
  return found;
}

describe("the MeetPad spelling", () => {
  const lines = oldSpellingLines();

  it("is the only one outside wire names, the history and the upgrade tests", () => {
    const unexplained = lines.filter((l) => !SPELLING_ALLOWED.some((a) => a.path === l.path && a.line.test(l.text))).map((l) => `${l.path}:${l.n}: ${l.text}`);
    expect(unexplained, 'Spell it "MeetPad", or add a wire name to SPELLING_KEPT').toEqual([]);
  });

  it("checks the changelog above its history", () => {
    expect(readFileSync(join(ROOT, "CHANGELOG.md"), "utf8")).toContain(CHANGELOG_HISTORY_FROM);
  });

  it("has no allowlist entry left without a line to explain", () => {
    const stale = SPELLING_ALLOWED.filter((a) => !lines.some((l) => l.path === a.path && a.line.test(l.text))).map((a) => `${a.path} ${a.line}`);
    expect(stale).toEqual([]);
  });
});
