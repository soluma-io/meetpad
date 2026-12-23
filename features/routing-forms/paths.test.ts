import { describe, expect, it } from "vitest";
import { formHref, formsListHref, newFormHref, sameBuilder } from "./paths";

describe("routing form addresses", () => {
  it("keeps a person's own form under Routing forms", () => {
    expect(formHref({ id: "f1", teamId: null })).toBe("/routing-forms/f1");
    expect(formHref({ id: "f1", teamId: null }, "responses")).toBe("/routing-forms/f1?tab=responses");
    expect(newFormHref(null)).toBe("/routing-forms/new");
    expect(formsListHref(null)).toBe("/routing-forms");
  });

  it("keeps a team's form under its team", () => {
    expect(formHref({ id: "f2", teamId: "t1" })).toBe("/teams/t1/routing-forms/f2");
    expect(formHref({ id: "f2", teamId: "t1" }, "share")).toBe("/teams/t1/routing-forms/f2?tab=share");
    expect(newFormHref("t1")).toBe("/teams/t1/routing-forms/new");
    expect(formsListHref("t1")).toBe("/teams/t1?tab=routing-forms");
  });

  it("keeps what is typed between a form's Questions and Rules (one builder), not on its other tabs", () => {
    const at = (path: string) => new URL(path, "https://app.example.com");
    expect(sameBuilder(at("/routing-forms/f1?tab=rules"), at("/routing-forms/f1"))).toBe(true);
    expect(sameBuilder(at("/teams/t1/routing-forms/f2"), at("/teams/t1/routing-forms/f2?tab=rules"))).toBe(true);
    expect(sameBuilder(at("/routing-forms/f1?tab=responses"), at("/routing-forms/f1"))).toBe(false);
    expect(sameBuilder(at("/routing-forms/f1?tab=share"), at("/routing-forms/f1?tab=rules"))).toBe(false);
    expect(sameBuilder(at("/routing-forms/f2?tab=rules"), at("/routing-forms/f1"))).toBe(false);
  });
});
