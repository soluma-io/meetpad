/**
 * Settings (the sidebar's pinned A3): one home for every setting, in two groups. "Your account" is
 * everyone's; "Organization" is the instance administrators' (it was Administration before 0.14).
 * Integrations has one home: an admin manages every webhook and app there (Organization); anyone else
 * reads the ones that act for them (Your account). Help is in neither group: its row is pinned at the
 * nav's foot. The order here is the nav's. Pure, so the nav, the pages and the tests agree.
 */
export const SETTINGS_SECTIONS = [
  { id: "profile", group: "account", href: "/settings" },
  { id: "preferences", group: "account", href: "/settings/preferences" },
  { id: "security", group: "account", href: "/settings/security" },
  { id: "general", group: "organization", href: "/settings/general" },
  { id: "users", group: "organization", href: "/settings/users" },
  { id: "access", group: "organization", href: "/settings/access" },
  { id: "branding", group: "organization", href: "/settings/branding" },
  { id: "payments", group: "organization", href: "/settings/payments" },
  { id: "billing", group: "organization", href: "/settings/billing" },
  { id: "integrations", group: "either", href: "/settings/integrations" },
  { id: "audit-log", group: "organization", href: "/settings/audit-log" },
  { id: "help", group: "foot", href: "/settings/help" },
] as const;

/** The row pinned at the foot of the Settings nav, for everyone. */
export const SETTINGS_FOOT = { id: "help", href: "/settings/help" } as const;

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]["id"];
export type SettingsGroupId = "account" | "organization";
export type SettingsGroup = { id: SettingsGroupId; sections: { id: SettingsSectionId; href: string }[] };

/**
 * The groups and sections a person sees: members get theirs only; admins get Organization too.
 * `billing`: the organization signed itself up (ADR-0024); no other has a Billing section.
 */
export function settingsGroups(isAdmin: boolean, { billing = false }: { billing?: boolean } = {}): SettingsGroup[] {
  const pick = (group: SettingsGroupId) =>
    SETTINGS_SECTIONS.filter((s) => s.id !== "billing" || billing)
      .filter((s) => s.group === group || (s.group === "either" && (isAdmin ? group === "organization" : group === "account")))
      .map(({ id, href }) => ({ id, href }));
  const account: SettingsGroup = { id: "account", sections: pick("account") };
  return isAdmin ? [account, { id: "organization", sections: pick("organization") }] : [account];
}

/** The section an address is in: the longest matching prefix ("/settings/users/u1" is Users). */
export function sectionAt(pathname: string): SettingsSectionId | null {
  const hit = SETTINGS_SECTIONS.filter((s) => (s.href === "/settings" ? pathname === "/settings" : pathname === s.href || pathname.startsWith(`${s.href}/`)));
  return hit[0]?.id ?? null;
}
