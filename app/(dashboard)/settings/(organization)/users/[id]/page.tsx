import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { UserPage } from "@/features/admin-users/components/user-page";
import { accountDay } from "@/features/admin-users/days";
import { addedSeatBill } from "@/features/billing/server/seat-note";
import { getAdminUser, listUserTeams } from "@/features/admin-users/server/service";
import { requireAdmin } from "@/lib/auth/session";

export async function generateMetadata({ params }: PageProps<"/settings/users/[id]">): Promise<Metadata> {
  // The title names the account, so the guard comes first here too: a member gets no name.
  await requireAdmin();
  const [user, t] = await Promise.all([getAdminUser(getDb(), (await params).id), getTranslations("admin.meta")]);
  return { title: user?.name ?? t("user") };
}

/** One account (rule 14) with the teams it is in. A deleted or unknown account goes back to the list. */
export default async function UserAdminPage({ params }: PageProps<"/settings/users/[id]">) {
  const admin = await requireAdmin();
  const { id } = await params;
  const db = getDb();
  const [user, teams] = await Promise.all([getAdminUser(db, id), listUserTeams(db, id)]);
  if (!user) redirect("/settings/users");
  const day = accountDay(await getLocale(), admin.timeZone);
  return (
    <UserPage
      self={user.id === admin.id}
      // Enabling a disabled account takes a seat again: what that does to the bill.
      bill={user.disabledAt ? await addedSeatBill(db, { mayOpenBilling: true, locale: await getLocale(), timeZone: admin.timeZone ?? "UTC" }) : null}
      teams={teams}
      user={{
        id: user.id,
        name: user.name,
        email: user.email,
        username: user.username,
        image: user.image,
        role: user.role,
        disabled: user.disabledAt !== null,
        emailVerified: user.emailVerified,
        twoFactorEnabled: user.twoFactorEnabled,
        impersonationConsent: user.impersonationConsent,
        joined: day(user.createdAt),
        lastActive: user.lastSeenAt ? day(user.lastSeenAt) : null,
      }}
    />
  );
}
