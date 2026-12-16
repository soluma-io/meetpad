import { describe, expect, it } from "vitest";
import { sectionAt, settingsGroups } from "./sections";

const ids = (isAdmin: boolean) => settingsGroups(isAdmin).map((g) => [g.id, g.sections.map((s) => s.id)]);

describe("settings sections (one home per setting)", () => {
  it("give a member their own sections only, Integrations read-only among them", () => {
    expect(ids(false)).toEqual([["account", ["profile", "preferences", "security", "integrations", "help"]]]);
  });

  it("give an admin the Organization group, with Integrations there and not twice", () => {
    expect(ids(true)).toEqual([
      ["account", ["profile", "preferences", "security", "help"]],
      ["organization", ["integrations", "general", "users", "access", "branding", "payments", "audit-log"]],
    ]);
    const all = settingsGroups(true).flatMap((g) => g.sections.map((s) => s.href));
    expect(new Set(all).size).toBe(all.length);
  });

  it("show Billing only to administrators of an organization that signed itself up", () => {
    const shown = (isAdmin: boolean, billing: boolean) => settingsGroups(isAdmin, { billing }).some((g) => g.sections.some((s) => s.id === "billing"));
    expect([shown(true, true), shown(true, false), shown(false, true), shown(false, false)]).toEqual([true, false, false, false]);
    expect(sectionAt("/settings/billing")).toBe("billing");
  });

  it("find the section of an address, a sub-page included", () => {
    expect(sectionAt("/settings")).toBe("profile");
    expect(sectionAt("/settings/preferences")).toBe("preferences");
    expect(sectionAt("/settings/users/u1")).toBe("users");
    expect(sectionAt("/settings/integrations/webhooks/new")).toBe("integrations");
    expect(sectionAt("/settings/nope")).toBeNull();
  });
});
