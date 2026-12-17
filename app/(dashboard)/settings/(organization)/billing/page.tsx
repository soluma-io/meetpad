import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { getDb } from "@/db/client";
import { BillingPage, type BillingPageProps } from "@/features/billing/components/billing-page";
import { billingView, quote } from "@/features/billing/plan";
import { billingDeps, syncAccount } from "@/features/billing/server/service";
import { hostedTerms, loadHostedAccount } from "@/features/hosted/server/account";
import { hostedState, isPaying } from "@/features/hosted/state";
import { requireAdmin } from "@/lib/auth/session";
import { requestTime } from "@/lib/clock";
import { usedSeats } from "@/lib/entitlements";
import { getEnv } from "@/lib/env";
import { errorSummary, logger } from "@/lib/logger";
import { stripe } from "@/lib/payments/stripe";
import { keepsTrial } from "@/lib/payments/stripe-billing";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("billing"))("title") };
}

/**
 * Settings > Billing (ADR-0024). Administrators of an organization that signed itself up; for any
 * other organization the page doesn't exist. Back from Checkout (`?checkout=done`) the subscription
 * is read from Stripe here, so the page doesn't wait for the webhook; without an answer it says so.
 */
export default async function BillingSettingsPage({ searchParams }: PageProps<"/settings/billing">) {
  const admin = await requireAdmin();
  const db = getDb();
  const env = getEnv();
  let account = await loadHostedAccount(db);
  if (!account) notFound();
  const { organizationId } = account;
  const enabled = env.billing.stripe !== null;

  let notice: BillingPageProps["notice"] = null;
  if (enabled && (await searchParams).checkout === "done" && !isPaying(account.subscriptionStatus)) {
    try {
      account = await syncAccount(db, organizationId, billingDeps());
      if (!isPaying(account.subscriptionStatus)) notice = "unconfirmed";
    } catch (error) {
      logger.warn("billing.return_sync_failed", { organizationId, ...errorSummary(error) });
      notice = "outOfDate";
    }
  }

  const now = requestTime();
  const [locale, used] = await Promise.all([getLocale(), usedSeats(db, organizationId)]);
  const view = billingView(account, hostedState(account, hostedTerms(env), now), { billing: enabled, used, minSeats: env.billing.minSeats });
  const trialEnd = account.trialEndsAt.getTime();
  return (
    <BillingPage
      view={view}
      prices={quote(env.billing, view.billed)}
      currency={env.billing.currency}
      minSeats={env.billing.minSeats}
      interval={account.interval === "yearly" ? "yearly" : "monthly"}
      chargedOn={keepsTrial(trialEnd, now) ? trialEnd : null}
      enabled={enabled}
      testMode={env.billing.stripe !== null && stripe.keyMode(env.billing.stripe.secretKey) === "test"}
      notice={notice}
      prefs={{ locale, timeZone: admin.timeZone ?? "UTC", hour12: admin.timeFormat === 12 }}
    />
  );
}
