import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { getOwnerDb } from "@/db/client";
import { enabledSocialProviders } from "@/features/auth/server/queries";
import { CodeForm, StartForm } from "@/features/signup/components/signup-forms";
import { currentSignup } from "@/features/signup/server/begin";
import { chosenTerms, isDedicated } from "@/features/signup/terms";
import { getEnv } from "@/lib/env";
import { formatMoney } from "@/lib/payments/money";
import { frontDoorOf } from "@/lib/tenant/front-door";
import { FRONT_DOOR_PATH } from "@/lib/tenant/front-door-path";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("signup.start"))("title") };
}

const PROBLEMS = { denied: "denied", provider: "provider", address: "noAddress", limit: "limit" } as const;

/** /start on the sign-up host (ADR-0024): the address, then its code. `proxy.ts` serves it there and nowhere else. */
export default async function SignupStartPage({ searchParams }: PageProps<"/front_door/signup">) {
  const config = frontDoorOf(await headers());
  if (!config) notFound();
  const params = await searchParams;
  if (isDedicated(params.plan) && config.demoUrl) redirect(config.demoUrl);
  const row = await currentSignup(getOwnerDb(), config);
  if (row?.verifiedAt) redirect(`${FRONT_DOOR_PATH}/organization`);
  if (row) return <CodeForm email={row.email} />;

  const env = getEnv();
  const [t, locale] = await Promise.all([getTranslations("signup"), getLocale()]);
  const { plan, interval } = chosenTerms(params);
  const { billing } = env;
  // Prices only where something can be bought: they are the operator's settings.
  const description = [
    t("start.trial", { days: config.trialDays }),
    billing.stripe &&
      t(interval === "yearly" ? "start.thenYearly" : "start.thenMonthly", {
        price: formatMoney(interval === "yearly" ? billing.yearlyPrice : billing.monthlyPrice, billing.currency, locale),
        seats: billing.minSeats,
      }),
  ].filter(Boolean).join(" ");
  const key = typeof params.error === "string" && Object.hasOwn(PROBLEMS, params.error) ? PROBLEMS[params.error as keyof typeof PROBLEMS] : null;
  const problem = key ? t(`errors.${key}`) : null;
  const link = (href: string) =>
    function LegalLink(chunks: ReactNode) {
      return (
        <a href={href} className="underline underline-offset-4">
          {chunks}
        </a>
      );
    };
  const { termsUrl, privacyUrl } = config;
  const legal = termsUrl && privacyUrl && (
    <p className="text-center text-xs text-muted-foreground">{t.rich("start.legal", { terms: link(termsUrl), privacy: link(privacyUrl) })}</p>
  );
  return <StartForm providers={enabledSocialProviders(env)} plan={plan} interval={interval} description={description} legal={legal} problem={problem} />;
}
