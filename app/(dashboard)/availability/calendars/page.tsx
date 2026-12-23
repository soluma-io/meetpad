import { Calendar } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { TopBarMenu } from "@/components/overflow-menu";
import { Banner } from "@/components/banner";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/shell/empty-state";
import { PrimaryAction } from "@/components/shell/primary-action";
import { PageFrame } from "@/components/shell/page-frame";
import { StatName, StatTile } from "@/components/stat-tile";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { getDb } from "@/db/client";
import { CalendarAccounts } from "@/features/calendars/components/calendar-accounts";
import { ConnectProvider, ConnectSheet, type ConnectHow, ConnectStatus } from "@/features/calendars/components/connect-section";
import { accountDisplay, CALENDARS_PATH, calendarsSummary, connectionKind } from "@/features/calendars/components/display";
import { SignInCalendarCard, SignInConnectingNotice } from "@/features/calendars/components/sign-in-calendar";
import { listConnections } from "@/features/calendars/server/connections";
import { requestFeedName } from "@/features/calendars/server/feed-name";
import { calendarFromSignInOffer } from "@/features/calendars/server/sign-in";
import { organizationEnv } from "@/features/instance/server/service";
import { AvailabilityViews } from "@/features/schedules/components/availability-views";
import { requireUser } from "@/lib/auth/session";
import { getEnv } from "@/lib/env";
import type { Locale } from "@/lib/i18n/config";
import { translateServerText } from "@/lib/i18n/server-text";
import { CALDAV_PRESETS } from "@/lib/integrations/caldav-presets";
import { listProviders } from "@/lib/integrations/registry";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("settings.meta");
  return { title: t("calendars") };
}

/** The `?error=` codes the connect routes send back, and the key of each one's text in `settings.calendars.errors`. */
const ERROR_KEYS = {
  denied: "denied",
  state: "state",
  not_configured: "notConfigured",
  connect_failed: "connectFailed",
  unknown_provider: "unknownProvider",
} as const;
const isErrorCode = (code: string): code is keyof typeof ERROR_KEYS => code in ERROR_KEYS;

const OAUTH_MARKS: Record<string, string> = { google: "G", microsoft: "Ms", zoom: "Zm" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const HOWS: ConnectHow[] = ["caldav", "signin", "feed"];

/**
 * Calendars, a view of Availability: the connected accounts, which of their calendars block times and
 * where new bookings go. "+ Calendar" opens the Connect sheet (`?sheet=connect`); a provider's sign-in
 * comes back here with `?connected=` or `?error=`.
 */
export default async function CalendarsPage({ searchParams }: PageProps<"/availability/calendars">) {
  const [t, list] = await Promise.all([getTranslations("settings.calendars"), getTranslations("availability.list")]);
  const user = await requireUser();
  // The organization's identity provider (INT-017 calendars come from the env one, `default` only).
  const env = await organizationEnv(getDb(), getEnv());
  const params = await searchParams;
  const [connections, signInOffer] = await Promise.all([listConnections(getDb(), user.id, env), calendarFromSignInOffer(getDb(), env, user.id)]);
  // Calendars from the sign-in provider (INT-017) come from signing in, not from "Connect".
  const oauthProviders = listProviders(env).filter(({ provider }) => provider.auth === "oauth2" && !provider.viaSignIn);
  const signInName = env.oidc?.name ?? "";
  const backFromSignIn = params.connected === "oidc_caldav" && Boolean(env.oidc?.caldavUrl);
  const isAdmin = user.role === "admin";
  const feedName = await requestFeedName();
  const summary = calendarsSummary(feedName, connections);
  const oauthTiles = oauthProviders
    .filter(({ configured }) => configured)
    .map(({ provider }) => ({ id: provider.id, name: provider.name, mark: OAUTH_MARKS[provider.id] ?? provider.name.slice(0, 2) }));
  const hints = isAdmin
    ? oauthProviders.filter(({ configured }) => !configured).map(({ provider }) => ({ id: provider.id, name: provider.name, hint: provider.configureHint ?? "" }))
    : [];
  const how = HOWS.find((h) => h === one(params.how)) ?? "caldav";
  const presetParam = one(params.preset);
  const preset = presetParam && presetParam in CALDAV_PRESETS ? (presetParam as keyof typeof CALDAV_PRESETS) : "icloud";
  const broken = connections.filter((c) => c.invalid);
  const unreadable = connections.filter((c) => c.unreadable);
  const locale = (await getLocale()) as Locale;

  return (
    <ConnectProvider>
      <PageFrame
        kind="list"
        tabs={<AvailabilityViews current="calendars" />}
        sheet={one(params.sheet) === "connect" && <ConnectSheet how={how} preset={preset} signIn={oauthTiles} hints={hints} />}
        header={
          <PageHeader
            actions={
              <>
                <PrimaryAction href={`${CALENDARS_PATH}?sheet=connect`} label={t("add")} />
                <TopBarMenu>
                  <DropdownMenuItem asChild>
                    <Link href={`${CALENDARS_PATH}?sheet=connect&how=caldav`} scroll={false}>
                      {t("connectCaldav")}
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href={`${CALENDARS_PATH}?sheet=connect&how=feed`} scroll={false}>
                      {t("addFeed")}
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/availability/troubleshoot">{list("troubleshooter")}</Link>
                  </DropdownMenuItem>
                </TopBarMenu>
              </>
            }
          />
        }
      >
        {broken.map((conn) => (
          <Banner key={conn.id} tone="attention" title={t("attentionTitle", { name: accountDisplay(feedName, conn).title, kind: t(`kinds.${connectionKind(conn)}`) })}>
            {t("attentionBody", { error: (conn.lastError ? translateServerText(conn.lastError, locale) : t("stopped")).replace(/\.+$/, "") })}
          </Banner>
        ))}
        {unreadable.map((conn) => (
          <Banner key={conn.id} tone="attention" title={t("unreadableTitle", { name: accountDisplay(feedName, conn).title, kind: t(`kinds.${connectionKind(conn)}`) })}>
            {t("unreadableBody")}
          </Banner>
        ))}
        {backFromSignIn && <SignInConnectingNotice name={signInName} connected={connections.some((c) => c.viaSignIn)} />}
        {typeof params.connected === "string" && !backFromSignIn && (
          <Alert variant="success">
            <AlertDescription>{t("connected")}</AlertDescription>
          </Alert>
        )}
        {typeof params.error === "string" && (
          <Alert variant="destructive">
            <AlertDescription>{t(`errors.${isErrorCode(params.error) ? ERROR_KEYS[params.error] : "other"}`)}</AlertDescription>
          </Alert>
        )}
        <ConnectStatus />

        {connections.length === 0 ? (
          <EmptyState icon={Calendar} title={t("emptyTitle")}>
            {t("empty")}
          </EmptyState>
        ) : (
          <>
            {/* On a phone the two counts share a line and where bookings go takes its own, under them. */}
            <section aria-label={t("summary.aria")} className="grid grid-cols-2 gap-3 medium:grid-cols-3">
              <StatTile label={t("summary.checked")} value={t("summary.calendarCount", { count: summary.checked })} />
              <StatTile
                label={t("summary.destination")}
                className="order-last col-span-2 medium:order-none medium:col-span-1"
                value={summary.destination ? <StatName parts={[summary.destination.calendar, summary.destination.account]} /> : <span className="text-muted-foreground">{t("summary.notSet")}</span>}
              />
              <StatTile label={t("summary.connections")} value={summary.connections}>
                {summary.needsAttention > 0 && t("summary.needsAttention", { count: summary.needsAttention })}
              </StatTile>
            </section>
            <CalendarAccounts connections={connections} oauthProviders={oauthProviders.map(({ provider }) => provider.id)} />
          </>
        )}

        {signInOffer && <SignInCalendarCard name={signInName} offer={signInOffer} />}
      </PageFrame>
    </ConnectProvider>
  );
}
