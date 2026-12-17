import { describe, expect, it } from "vitest";
import { ORGANIZATION_ID_PATTERN } from "@/db/schema/organization";
import { SLUG_MAX, slugProblem, suggestSlug } from "./slug";

describe("slugProblem", () => {
  it.each(["acme", "a1b", "acme-gmbh", "4you", "a".repeat(SLUG_MAX)])("accepts %s", (slug) => {
    expect(slugProblem(slug)).toBeNull();
    expect(slug).toMatch(ORGANIZATION_ID_PATTERN);
  });
  it.each([
    ["", "short"],
    ["ab", "short"],
    ["-acme", "invalid"],
    ["acme-", "invalid"],
    ["Acme", "invalid"],
    ["ac me", "invalid"],
    ["acme.evil", "invalid"],
    ["xn--acme", "invalid"],
    ["a".repeat(SLUG_MAX + 1), "invalid"],
    ["app", "reserved"],
    ["login", "reserved"],
    ["default", "reserved"],
    ["meetpad-support", "reserved"],
  ] as const)("refuses %j as %s", (slug, problem) => expect(slugProblem(slug)).toBe(problem));
});

describe("suggestSlug", () => {
  it.each([
    ["Acme", "acme"],
    ["  Acme, Inc.  ", "acme-inc"],
    ["Müller & Söhne GmbH", "mueller-and-soehne-gmbh"],
    ["Straße", "strasse"],
    ["Café Olé", "cafe-ole"],
    ["O’Brien's", "obriens"],
    ["東京", ""],
    ["---", ""],
  ])("%j becomes %j", (name, slug) => expect(suggestSlug(name)).toBe(slug));

  it("is never longer than an address may be, nor ends in a dash", () => {
    const slug = suggestSlug(`${"a".repeat(SLUG_MAX - 1)} and more`);
    expect(slug).toBe("a".repeat(SLUG_MAX - 1));
  });
});
