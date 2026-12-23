import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getDb } from "@/db/client";
import { DeleteAccount } from "@/features/account/components/delete-account";
import { isOnlyActiveAdmin } from "@/features/account/server/service";
import { impersonationLocks } from "@/features/impersonation/server/locks";
import { ProfileForm } from "@/features/settings/components/account-forms";
import { SettingsFrame } from "@/features/settings/components/settings-frame";
import { getProfile } from "@/features/settings/server/service";
import { requireUser } from "@/lib/auth/session";
import { organizationAppUrl } from "@/lib/tenant/origin";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("settings.nav.sections"))("profile") };
}

/** Settings > Profile, the first page of Settings and where the sidebar's picture goes. */
export default async function ProfileSettingsPage() {
  const user = await requireUser();
  const db = getDb();
  const [profile, onlyAdmin, locks] = await Promise.all([getProfile(db, user.id), isOnlyActiveAdmin(db, user.id), impersonationLocks()]);
  if (!profile) notFound();
  return (
    <SettingsFrame>
      <ProfileForm
        profile={profile}
        image={user.image ?? null}
        appUrl={await organizationAppUrl()}
        deleteAccount={<DeleteAccount email={profile.email} onlyAdmin={onlyAdmin} locked={locks.account} />}
        viewOnly={locks.viewOnly}
      />
    </SettingsFrame>
  );
}
