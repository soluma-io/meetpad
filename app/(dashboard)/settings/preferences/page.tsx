import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getDb } from "@/db/client";
import { impersonationLocks } from "@/features/impersonation/server/locks";
import { PreferencesForm } from "@/features/settings/components/account-forms";
import { SettingsFrame } from "@/features/settings/components/settings-frame";
import { listTimeZones } from "@/features/settings/schemas";
import { getProfile } from "@/features/settings/server/service";
import { requireUser } from "@/lib/auth/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("settings.nav.sections"))("preferences") };
}

/** Settings > Preferences: language, time zone, week start, clock and theme. */
export default async function PreferencesPage() {
  const user = await requireUser();
  const [profile, locks] = await Promise.all([getProfile(getDb(), user.id), impersonationLocks()]);
  if (!profile) notFound();
  return (
    <SettingsFrame>
      <PreferencesForm profile={profile} timeZones={listTimeZones()} viewOnly={locks.viewOnly} />
    </SettingsFrame>
  );
}
