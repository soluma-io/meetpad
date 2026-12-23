import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { TopBarMenu } from "@/components/overflow-menu";
import { PageHeader } from "@/components/page-header";
import { PageFrame } from "@/components/shell/page-frame";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { getDb } from "@/db/client";
import { impersonationLocks } from "@/features/impersonation/server/locks";
import { AvailabilityViews } from "@/features/schedules/components/availability-views";
import { PersonalLimits } from "@/features/settings/components/personal-limits";
import { getUserLimits } from "@/features/settings/server/service";
import { requireUser } from "@/lib/auth/session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("availability.limits");
  return { title: t("title") };
}

/** Limits, a view of Availability: how much the signed-in person can be booked, over all their event types. */
export default async function LimitsPage() {
  const user = await requireUser();
  const [limits, list, { viewOnly }] = await Promise.all([getUserLimits(getDb(), user.id), getTranslations("availability.list"), impersonationLocks()]);
  return (
    <PageFrame
      kind="form"
      header={
        <PageHeader
          actions={
            <TopBarMenu>
              <DropdownMenuItem asChild>
                <Link href="/availability/troubleshoot">{list("troubleshooter")}</Link>
              </DropdownMenuItem>
            </TopBarMenu>
          }
        />
      }
      tabs={<AvailabilityViews current="limits" />}
    >
      <PersonalLimits limits={limits} viewOnly={viewOnly} />
    </PageFrame>
  );
}
