import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { Banner } from "@/components/banner";
import { Button } from "@/components/ui/button";
import { getDb } from "@/db/client";
import { BILLING_HREF } from "@/features/billing/plan";
import type { SessionUser } from "@/lib/auth/session";
import { requestTime } from "@/lib/clock";
import { getEnv } from "@/lib/env";
import { currentHostedState } from "../server/account";

/**
 * The notice at the top of the app for an organization that signed itself up (ADR-0024): its
 * administrators see the trial's days and the way to billing; everyone sees that booking pages are
 * paused. Nothing while a subscription pays, and nothing where no subscription can be bought: a
 * countdown to nothing helps nobody.
 */
export async function TrialBannerSlot({ user }: { user: SessionUser }) {
  if (!getEnv().billing?.stripe) return null;
  const hosted = await currentHostedState(getDb(), requestTime());
  if (!hosted || hosted.state.kind === "active") return null;
  const isAdmin = user.role === "admin";
  const { state } = hosted;
  if (state.kind === "trial" && !isAdmin) return null;
  const [t, format] = await Promise.all([getTranslations("shell.trial"), getFormatter()]);
  const date = (at: number) => format.dateTime(new Date(at), { dateStyle: "long", timeZone: user.timeZone ?? "UTC" });
  const action = isAdmin && (
    <Button asChild size="sm" variant="outline" className="h-7 shrink-0 pointer-coarse:h-11">
      <Link href={BILLING_HREF}>{t("addBilling")}</Link>
    </Button>
  );
  return (
    <div data-trial-banner={state.kind} className="shrink-0 px-3 pt-3 medium:px-4">
      {state.kind === "trial" ? (
        <Banner tone="info" title={t("left", { days: state.daysLeft })} action={action}>
          {t("until", { date: date(state.endsAt) })}
        </Banner>
      ) : (
        <Banner tone="attention" title={t("paused")} action={action}>
          {!isAdmin ? t("pausedMember") : state.deleteAt === null ? t("pausedAdmin") : t("pausedUntil", { date: date(state.deleteAt) })}
        </Banner>
      )}
    </div>
  );
}
