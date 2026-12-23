import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getDb } from "@/db/client";
import { TwoFactorSettings } from "@/features/account/components/two-factor-settings";
import { hasPassword } from "@/features/account/server/two-factor";
import { ImpersonationSecurity } from "@/features/impersonation/components/impersonation-security";
import { impersonationLocks } from "@/features/impersonation/server/locks";
import { getInstanceSettings } from "@/features/instance/server/service";
import { SettingsFrame } from "@/features/settings/components/settings-frame";
import { getProfile } from "@/features/settings/server/service";
import { requireUser } from "@/lib/auth/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("settings.nav.sections"))("security") };
}

/** Settings > Security: the person's own two-factor sign-in, and whether admins may sign in as them (ADM-016). */
export default async function SecurityPage() {
  const user = await requireUser();
  const db = getDb();
  const [profile, withPassword, settings, locks] = await Promise.all([getProfile(db, user.id), hasPassword(db, user.id), getInstanceSettings(db), impersonationLocks()]);
  if (!profile) notFound();
  return (
    <SettingsFrame>
      <TwoFactorSettings enabled={Boolean(user.twoFactorEnabled)} hasPassword={withPassword} email={profile.email} required={settings.requireTwoFactor} locked={locks.account} />
      <ImpersonationSecurity userId={user.id} timeZone={profile.timeZone} hour12={profile.timeFormat === 12} locked={locks.account} />
    </SettingsFrame>
  );
}
