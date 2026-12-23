import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { describe, expect, it } from "vitest";
import { MOVED_PATHS } from "./moved-paths";

/** Where an address lands, matched the way Next.js matches `redirects()` (first match wins). */
function landing(address: string): string | null {
  const url = new URL(address, "http://meetpad.test");
  for (const rule of MOVED_PATHS) {
    const params = getPathMatch(rule.source, { removeUnnamedParams: true, strict: true })(url.pathname);
    if (!params) continue;
    if (rule.has?.some((h) => !new RegExp(`^${h.value}$`).test(url.searchParams.get(h.key) ?? ""))) continue;
    const path = rule.destination.replace(/:(\w+)\*?/g, (_, name: string) => {
      const value = params[name];
      return Array.isArray(value) ? value.join("/") : (value ?? "");
    });
    return path.replace(/\/$/, "");
  }
  return null;
}

describe("old /admin addresses (before 0.15) open their Settings home", () => {
  it.each([
    ["/admin", "/settings/users"],
    ["/admin/users", "/settings/users"],
    ["/admin/users?tab=signups", "/settings/access"],
    ["/admin/users?tab=security", "/settings/access"],
    ["/admin/users/u1", "/settings/users/u1"],
    ["/admin/platform", "/settings/access"],
    ["/admin/signups", "/settings/access"],
    ["/admin/access", "/settings/access"],
    ["/admin/settings", "/settings/general"],
    ["/admin/general", "/settings/general"],
    ["/admin/teams", "/teams"],
    ["/admin/teams/t1", "/teams/t1"],
    ["/admin/theme", "/settings/branding?tab=theme"],
    ["/admin/emails", "/settings/branding?tab=emails"],
    ["/admin/branding", "/settings/branding"],
    ["/admin/integrations", "/settings/integrations"],
    ["/admin/integrations/webhooks/new", "/settings/integrations/webhooks/new"],
    ["/admin/integrations/webhooks/w1", "/settings/integrations/webhooks/w1"],
    ["/admin/integrations/apps/new", "/settings/integrations/apps/new"],
    ["/admin/integrations/apps/a1", "/settings/integrations/apps/a1"],
    ["/admin/payments", "/settings/payments"],
    ["/admin/security", "/settings/audit-log"],
    ["/admin/security?tab=sso", "/settings/access"],
    ["/admin/security?tab=blocklist", "/settings/access"],
    ["/admin/audit-log", "/settings/audit-log"],
    ["/admin/anything/else", "/settings"],
  ])("%s → %s", (from, to) => expect(landing(from)).toBe(to));

  it("leaves today's addresses and the admin API alone", () => {
    for (const path of ["/settings", "/settings/users", "/settings/general", "/teams", "/home", "/api/admin/audit-log"]) expect(landing(path), path).toBeNull();
  });
});

describe("older moves still hold", () => {
  it.each([
    ["/dashboard", "/home"],
    ["/settings/profile", "/settings"],
    ["/settings/calendars", "/availability/calendars"],
    ["/settings/calendars?connected=google", "/availability/calendars"],
    ["/calendars", "/availability/calendars"],
    ["/calendars?error=denied", "/availability/calendars"],
    ["/settings/apps", "/settings/integrations"],
    ["/settings/webhooks", "/settings/integrations"],
    ["/settings/connect/google", "/settings/integrations"],
    ["/settings?tab=region", "/settings/preferences"],
    ["/settings?tab=appearance", "/settings/preferences"],
    ["/settings?tab=security", "/settings/security"],
    ["/settings?tab=apps", "/settings/integrations"],
  ])("%s → %s", (from, to) => expect(landing(from)).toBe(to));

  it("moves Calendars in one step, and leaves the public pages of a person whose username is calendars", () => {
    expect(landing("/availability/calendars")).toBeNull();
    expect(landing("/calendars/intro")).toBeNull();
  });

  it("never sends an old address to another old address", () => {
    for (const rule of MOVED_PATHS.filter((r) => !r.destination.includes(":"))) expect(landing(rule.destination), rule.source).toBeNull();
  });
});
