import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A page's status is sent with the first bytes of the page. A `loading.tsx`, or a layout that wraps its
 * pages in <Suspense>, sends a fallback first: the status is then 200 whatever the page decides after,
 * so a missing page would no longer answer 404, nor a failing one 500. These checks keep every page
 * deciding before anything is sent, and every part of the app on the shared notice (components/notice.tsx).
 */

const APP = path.join(process.cwd(), "app");

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

const relative = (file: string) => path.relative(process.cwd(), file);

describe("every page decides its status before anything is sent", () => {
  const files = filesUnder(APP);

  it("no loading.tsx starts a page early", () => {
    expect(files.filter((f) => /^loading\.(tsx|ts|jsx|js)$/.test(path.basename(f))).map(relative)).toEqual([]);
  });

  it("no layout holds its pages in a Suspense boundary", () => {
    const layouts = files.filter((f) => /^layout\.(tsx|jsx)$/.test(path.basename(f)));
    expect(layouts.length).toBeGreaterThan(0);
    expect(layouts.filter((f) => /<Suspense\b/.test(readFileSync(f, "utf8"))).map(relative)).toEqual([]);
  });
});

describe("every part of the app has the shared not-found and error pages", () => {
  const groups = readdirSync(APP, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^\(.+\)$/.test(e.name) && existsSync(path.join(APP, e.name, "layout.tsx")))
    .map((e) => e.name);

  it("finds the groups", () => {
    expect(groups).toEqual(expect.arrayContaining(["(site)", "(auth)", "(dashboard)"]));
  });

  for (const dir of ["", ...groups]) {
    for (const [file, notice] of [
      ["not-found.tsx", "NotFoundNotice"],
      ["error.tsx", "ErrorNotice"],
    ] as const) {
      it(`app/${dir ? `${dir}/` : ""}${file} uses ${notice}`, () => {
        const at = path.join(APP, dir, file);
        expect(existsSync(at), relative(at)).toBe(true);
        expect(readFileSync(at, "utf8")).toContain(notice);
      });
    }
  }

  it("app/global-error.tsx uses ErrorNotice", () => {
    expect(readFileSync(path.join(APP, "global-error.tsx"), "utf8")).toContain("ErrorNotice");
  });
});
