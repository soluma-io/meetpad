import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { listConnections } from "@/features/calendars/server/connections";
import { addedSeatBill } from "@/features/billing/server/seat-note";
import { CalendarStep, EventStep, InviteStep } from "@/features/hosted/components/welcome-steps";
import { welcomeStepOf } from "@/features/hosted/onboarding";
import { loadHostedAccount } from "@/features/hosted/server/account";
import { suggestUsername } from "@/features/hosted/server/onboarding";
import { organizationEnv } from "@/features/instance/server/service";
import { requireAdmin } from "@/lib/auth/session";
import { getEnv } from "@/lib/env";
import { I18nProvider } from "@/lib/i18n/provider";
import { listProviders } from "@/lib/integrations/registry";
import { organizationAppUrl } from "@/lib/tenant/origin";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("welcome"))("title") };
}

const ERRORS = ["denied", "state", "not_configured", "connect_failed"] as const;

/**
 * The first steps in an organization that signed itself up (ADR-0024): a calendar, a first event
 * type, the team. In the sign-in card, before the app and its navigation; every step can be skipped
 * and Home lists what is left. Under /settings, so it shadows no one's booking page.
 */
export default async function WelcomePage({ searchParams }: PageProps<"/settings/welcome">) {
  const admin = await requireAdmin();
  const db = getDb();
  if (!(await loadHostedAccount(db))) redirect("/home");
  const params = await searchParams;
  const step = welcomeStepOf(params.step);
  const env = await organizationEnv(db, getEnv());
  const connections = step === "calendar" ? (await listConnections(db, admin.id, env)).filter((c) => !c.invalid) : [];
  const providers = listProviders(env).filter(({ provider, configured }) => configured && provider.auth === "oauth2" && !provider.viaSignIn && provider.id !== "zoom");
  const error = ERRORS.find((e) => e === params.error);
  return (
    <I18nProvider namespaces={["common", "ui", "welcome", "settings", "admin", "billing"]}>
      {step === "calendar" && (
        <CalendarStep
          providers={providers.map(({ provider }) => ({ id: provider.id, name: provider.name }))}
          connected={connections.map((c) => c.providerName)}
          other={params.how === "caldav" || providers.length === 0}
          problem={error ?? null}
        />
      )}
      {step === "event" && (
        <EventStep username={admin.username ? null : suggestUsername(admin.name)} host={(await organizationAppUrl()).replace(/^https?:\/\//, "")} />
      )}
      {step === "invite" && (
        <InviteStep bill={await addedSeatBill(db, { mayOpenBilling: true, locale: await getLocale(), timeZone: admin.timeZone ?? "UTC" })} />
      )}
    </I18nProvider>
  );
}
