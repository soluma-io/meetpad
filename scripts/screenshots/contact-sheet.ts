/**
 * Contact sheets: every screen of a screenshot folder side by side, one sheet per role, so shell,
 * width and header can be compared across pages at a glance before a release.
 *
 *   COMPARE_DIR=shots COMPARE_SET=all COMPARE_WIDTHS=390,1440 COMPARE_SCHEMES=light \
 *     npx playwright test tests/e2e/screens.spec.ts --project=chromium
 *   npx tsx scripts/screenshots/contact-sheet.ts shots sheets [title] [--before old-shots] [--scheme dark]
 *
 * Reads `<role>-<screen>-<width>-<scheme>.png` and writes, per role, `<role>.html` (the images
 * linked) and `<role>.png` (the page rendered): one row per screen, its name above it, 1440 then 390.
 * With `--before`, each row shows the earlier folder's pair (before) and this one's (after) next to
 * each other. `--scheme dark` builds the sheets from the dark screenshots (light by default).
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";

const args = process.argv.slice(2);
const flag = args.indexOf("--before");
const beforeDir = flag >= 0 ? args[flag + 1] : undefined;
if (flag >= 0) args.splice(flag, 2);
const schemeFlag = args.indexOf("--scheme");
const scheme = schemeFlag >= 0 && args[schemeFlag + 1] === "dark" ? "dark" : "light";
if (schemeFlag >= 0) args.splice(schemeFlag, 2);
const [inDir, outDir, title = "MeetPad"] = args;
if (!inDir || !outDir) {
  console.error("usage: contact-sheet.ts <screenshot-dir> <out-dir> [title] [--before <earlier-screenshot-dir>] [--scheme dark]");
  process.exit(2);
}

const SHOT = /^([a-z0-9-]+)-(\d+)-(light|dark)\.png$/;
const WIDTHS = [1440, 390] as const;

/** Screen names in a folder, in order, of the sheet's scheme. */
function screensIn(dir: string): string[] {
  const names = new Set<string>();
  for (const file of readdirSync(dir).sort()) {
    const m = SHOT.exec(file);
    if (m && m[3] === scheme) names.add(m[1]!);
  }
  return [...names];
}

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** One screen's 1440 and 390 images from a folder, copied next to the sheet under `prefix`. */
function pair(dir: string, prefix: string, name: string): string {
  return WIDTHS.map((width) => {
    const file = `${name}-${width}-${scheme}.png`;
    if (!existsSync(path.join(dir, file))) return `<div class="shot empty w${width}"></div>`;
    copyFileSync(path.join(dir, file), path.join(outDir!, "img", `${prefix}${file}`));
    return `<img class="shot w${width}" src="img/${prefix}${file}" alt="${escape(`${name} at ${width}`)}">`;
  }).join("");
}

async function main() {
  mkdirSync(path.join(outDir!, "img"), { recursive: true });
  const names = [...new Set([...(beforeDir ? screensIn(beforeDir) : []), ...screensIn(inDir!)])];
  const roles = [...new Set(names.map((name) => name.split("-")[0]!))];
  const browser = await chromium.launch();
  for (const role of roles) {
    const rows = names
      .filter((name) => name.split("-")[0] === role)
      .map((name) => {
        const body = beforeDir
          ? `<div class="side"><h3>Before</h3><div class="pair">${pair(beforeDir, "before-", name)}</div></div>` +
            `<div class="side"><h3>After</h3><div class="pair">${pair(inDir!, "after-", name)}</div></div>`
          : `<div class="pair">${pair(inDir!, "", name)}</div>`;
        return `<section><h2>${escape(name)}</h2><div class="sides">${body}</div></section>`;
      })
      .join("\n");
    const [big, small] = beforeDir ? [640, 174] : [960, 260];
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escape(`${title}: ${role}`)}</title><style>
      body { margin: 24px; font: 13px system-ui, sans-serif; background: ${scheme === "dark" ? "#3a3833" : "#f2f0eb"}; color: ${scheme === "dark" ? "#f2f0eb" : "#1c1b17"}; }
      h1 { font-size: 20px; margin: 0 0 16px; }
      section { margin: 0 0 28px; }
      h2 { font-size: 14px; margin: 0 0 8px; }
      h3 { font-size: 12px; font-weight: 500; color: #5c5954; margin: 0 0 4px; }
      .sides { display: flex; gap: 40px; align-items: flex-start; }
      .pair { display: flex; gap: 16px; align-items: flex-start; }
      .shot { border: 1px solid #d8d3c8; background: #fff; display: block; }
      .w1440 { width: ${big}px; } .w390 { width: ${small}px; }
      .empty.w1440 { height: ${Math.round((big * 900) / 1440)}px; } .empty.w390 { height: ${Math.round((small * 844) / 390)}px; }
    </style></head><body><h1>${escape(`${title}: ${role}`)}</h1>
${rows}
</body></html>`;
    const file = path.join(outDir!, `${role}.html`);
    writeFileSync(file, html);
    const page = await browser.newPage({ viewport: { width: beforeDir ? 1800 : 1300, height: 900 } });
    await page.goto(`file://${path.resolve(file)}`);
    await page.waitForFunction(() => [...document.images].every((img) => img.complete));
    await page.screenshot({ path: path.join(outDir!, `${role}.png`), fullPage: true });
    await page.close();
    console.log(`${role}: ${file}`);
  }
  await browser.close();
}

void main();
