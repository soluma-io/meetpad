import type { Database, Tx } from "@/db/client";
import { loadInstanceSettings } from "@/features/instance/server/service";
import { defaultLocale, negotiateLocale } from "@/lib/i18n/resolve";

/**
 * Instance-wide defaults for new accounts (ADM-009); users change them in their settings. Every
 * account creation uses them: a sign-up (lib/auth/auth.ts) and `cli add-member`, which connects as
 * the owner and so names the organization whose settings apply.
 */
export async function newUserDefaults(
  db: Database | Tx,
  acceptLanguage: string | null,
  envLocale: string | undefined,
  organizationId?: string,
): Promise<{ timeZone?: string; weekStart?: number; timeFormat?: number; locale: string }> {
  const settings = await loadInstanceSettings(db, organizationId);
  return {
    locale: negotiateLocale(acceptLanguage) ?? defaultLocale(settings.defaultLocale, envLocale),
    ...(settings.defaultTimeZone && { timeZone: settings.defaultTimeZone }),
    ...(settings.defaultWeekStart !== null && { weekStart: settings.defaultWeekStart }),
    ...(settings.defaultTimeFormat !== null && { timeFormat: settings.defaultTimeFormat }),
  };
}
