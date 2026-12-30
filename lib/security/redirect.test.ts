import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { safeRedirectPath } from "./redirect";

describe("safeRedirectPath", () => {
  it.each(["/home", "/settings?tab=1", "/a/b#section"])("allows same-origin path %s", (path) => {
    expect(safeRedirectPath(path)).toBe(path);
  });

  it.each([
    "//evil.com",
    "/\\evil.com",
    // Paths that only become "//host" once dot segments are resolved.
    "/.//evil.com/x",
    "/%2e//evil.com",
    "/%2E//evil.com",
    "/a/..//evil.com",
    "/a/%2e%2e//evil.com",
    "https://evil.com",
    "javascript:alert(1)",
    "evil.com",
    "/\tevil",
    "/foo\\bar",
    "",
    undefined,
    ["/home"],
    `/${"a".repeat(3000)}`,
  ])("falls back for %j", (target) => {
    expect(safeRedirectPath(target)).toBe("/home");
  });

  // Judged by where a browser would go, not by the string's shape: whatever comes back, resolved
  // against this site, stays on this site.
  const SITE = "https://meetpad.test";
  const staysHere = (target: string) => new URL(safeRedirectPath(target), `${SITE}/login`).origin === SITE;

  it.each(["/%2F%2Fevil.com", "/%2f/evil.com", "/%5Cevil.com", "/%09/evil.com", "/./\\evil.com", "/..//evil.com", "/@evil.com", "/:evil.com"])(
    "keeps %j on this site",
    (target) => expect(staysHere(target)).toBe(true),
  );

  it("keeps any mix of slashes, dots, escapes and tabs on this site", () => {
    const piece = fc.constantFrom("/", "\\", ".", "..", "%2e", "%2E", "%2f", "%2F", "%5c", "%09", "\t", "\n", ":", "@", "?", "#", "evil.com", "a");
    fc.assert(fc.property(fc.array(piece, { maxLength: 8 }), (pieces) => staysHere(`/${pieces.join("")}`)), { numRuns: 5000 });
  });

  it("uses a custom fallback", () => {
    expect(safeRedirectPath("//x", "/")).toBe("/");
  });
});
