import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page-header";
import { PrimaryAction } from "@/components/shell/primary-action";
import { PageFrame } from "@/components/shell/page-frame";
import { Button } from "@/components/ui/button";
import { getDb } from "@/db/client";
import { accountDisplay, CALENDARS_PATH } from "@/features/calendars/components/display";
import { requestFeedName } from "@/features/calendars/server/feed-name";
import { listConnections } from "@/features/calendars/server/connections";
import { BookingPageLine } from "@/features/dashboard/components/booking-page-line";
import { ComingUp } from "@/features/dashboard/components/coming-up";
import { NeedsRow, ROW_ACTION_CLASS } from "@/features/dashboard/components/needs-row";
import { NeedsYou } from "@/features/dashboard/components/needs-you";
import { PaymentsToCheck, paymentRowCount } from "@/features/dashboard/components/payments-to-check";
import { openSteps, SetupSteps, type SetupStep } from "@/features/dashboard/components/setup-steps";
import { weekNumbers } from "@/features/dashboard/components/week-numbers";
import { greeting, type HomeMessage, todaySummary } from "@/features/dashboard/overview";
import { loadDashboard } from "@/features/dashboard/server/overview";
import { listEventTypes } from "@/features/event-types/server/service";
import { openOrganizationSteps, OrganizationSteps } from "@/features/hosted/components/organization-steps";
import { loadHostedAccount } from "@/features/hosted/server/account";
import { organizationSteps } from "@/features/hosted/server/onboarding";
import { countPaymentsToReview, hostPaymentsToReview } from "@/features/payments/server/review";
import { getProfile } from "@/features/settings/server/service";
import { listMyInvitations } from "@/features/teams/server/service";
import { requireUser } from "@/lib/auth/session";
import { requestTime } from "@/lib/clock";
import { organizationAppUrl } from "@/lib/tenant/origin";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("shell.home");
  return { title: t("title") };
}

// The pure helpers name a key of `shell.home`; these are the only ones they return.
type GreetingKey = Extract<HomeMessage["key"], `greeting.${string}`>;
type SummaryKey = Extract<HomeMessage["key"], `summary.${string}`>;

/**
 * Home (ADM-005): what needs the person (requests to confirm, payments to check, calendars to
 * connect again, team invitations, set-up steps still open) beside the next seven days of bookings, under a greeting
 * and one line of this week's numbers. Two columns from 1024 px, one below.
 */
export default async function DashboardPage() {
  const user = await requireUser();
  const db = getDb();
  const now = requestTime();
  const profile = await getProfile(db, user.id);
  const timeZone = profile?.timeZone ?? "UTC";
  const weekStart = profile?.weekStart ?? 1;
  const [t, locale] = await Promise.all([getTranslations("shell.home"), getLocale()]);
  const prefs = { locale, timeZone, hour12: profile?.timeFormat === 12 };

  const [eventTypes, data, connections, invitations, payments, allPayments] = await Promise.all([
    listEventTypes(db, user.id),
    loadDashboard(db, user.id, { now, timeZone, weekStart }),
    listConnections(db, user.id),
    listMyInvitations(db, { id: user.id, email: user.email, emailVerified: user.emailVerified }, now),
    hostPaymentsToReview(db, user.id),
    // Settings > Payments lists them all, for administrators only.
    user.role === "admin" ? countPaymentsToReview(db) : 0,
  ]);
  const otherPayments = Math.max(0, allPayments - payments.total);
  // Setting up the organization itself is for its administrators, and only where it signed itself up.
  const hosted = user.role === "admin" ? await loadHostedAccount(db) : null;
  const organizationOpen = hosted ? openOrganizationSteps(await organizationSteps(db, user.id, hosted)) : [];
  const until = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone });

  const appUrl = await organizationAppUrl();
  const host = appUrl.replace(/^https?:\/\//, "");
  const username = profile?.username ?? null;
  const firstName = (profile?.name ?? user.name).split(" ")[0];

  const steps: SetupStep[] = [
    { id: "email", done: Boolean(profile?.emailVerified), description: t("setup.description.email", { email: profile?.email ?? user.email }) },
    { id: "username", done: Boolean(username), description: t("setup.description.username", { host }) },
    { id: "timeZone", done: timeZone !== "UTC" },
    { id: "eventType", done: eventTypes.length > 0 || Boolean(hosted?.setupDone.includes("eventType")), description: t("setup.description.eventType") },
    { id: "calendar", done: connections.length > 0, description: t("setup.description.calendar") },
  ];
  const broken = connections.filter((c) => c.invalid);
  const unreadableConnections = connections.filter((c) => c.unreadable);
  // Named as on Calendars: the account ("dav.example"), not the provider's generic name.
  const feedName = unreadableConnections.length ? await requestFeedName() : null;
  const unreadable = unreadableConnections.map((c) => ({ id: c.id, ...accountDisplay(feedName!, c) }));
  const bookingPage = username ? `${appUrl}/${username}` : null;
  const organizationRows = organizationOpen.filter((step) => step !== "share" || bookingPage);
  const needsCount = (data.pendingCount > 0 ? 1 : 0) + paymentRowCount(payments, otherPayments) + broken.length + unreadable.length + openSteps(steps).length + organizationRows.length;

  const hello = greeting(now, timeZone);
  const summary = todaySummary(data.today, now, locale);
  const week = weekNumbers(data.week, data.noShows);

  return (
    <PageFrame kind="list" header={<PageHeader actions={<PrimaryAction href="/event-types/new" label={t("newEventType")} />} />}>
      <div data-home="greeting" data-type-exception className="flex flex-col gap-0.5">
        <p className="text-[15px]">
          <span className="font-semibold">{t(hello.key as GreetingKey, { firstName, named: firstName ? "yes" : "no" })}</span> {t(summary.key as SummaryKey, summary.values as { count: number; wait: string })}
        </p>
        {week.length > 0 && (
          <p data-home="week" className="text-[13px] text-muted-foreground">
            {week.map((part) => t(`week.${part.key}`, part.values ?? {})).join(" · ")}
          </p>
        )}
      </div>
      <div className="grid grid-cols-1 gap-8 wide:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] wide:gap-12">
        <div className="flex min-w-0 flex-col gap-8">
          <NeedsYou
            count={needsCount}
            rows={
              <>
                {data.pendingCount > 0 && (
                  <NeedsRow
                    id="requests"
                    title={t("needs.requests", { count: data.pendingCount })}
                    subline={t("needs.requestsHint")}
                    action={
                      <Button asChild variant="outline" className={ROW_ACTION_CLASS}>
                        <Link href="/bookings?tab=unconfirmed">{t("needs.review")}</Link>
                      </Button>
                    }
                  />
                )}
                <PaymentsToCheck mine={payments} others={otherPayments} />
                {broken.map((c) => (
                  <NeedsRow
                    key={c.id}
                    id="reconnect"
                    title={t("needs.reconnect", { provider: c.providerName })}
                    subline={c.label}
                    action={
                      <Button asChild variant="outline" className={ROW_ACTION_CLASS}>
                        <Link href={CALENDARS_PATH}>{t("needs.reconnectAction")}</Link>
                      </Button>
                    }
                  />
                ))}
                {unreadable.map((c) => (
                  <NeedsRow
                    key={c.id}
                    id="unreadable"
                    title={t("needs.unreadable", { provider: c.title })}
                    subline={t("needs.unreadableHint", { account: c.subtitle })}
                    action={
                      <Button asChild variant="outline" className={ROW_ACTION_CLASS}>
                        <Link href={CALENDARS_PATH}>{t("needs.unreadableAction")}</Link>
                      </Button>
                    }
                  />
                ))}
                <SetupSteps steps={steps} />
                <OrganizationSteps steps={organizationRows} bookingPage={bookingPage} />
              </>
            }
            // Only a verified owner of the address sees who invited it where; anyone else gets a count.
            invitations={
              user.emailVerified
                ? invitations.map((i) => ({ id: i.id, teamName: i.teamName, inviterName: i.inviterName, until: until.format(i.expiresAt) }))
                : []
            }
            unverified={user.emailVerified ? 0 : invitations.length}
          />
          {bookingPage && <BookingPageLine url={bookingPage} />}
        </div>
        <ComingUp bookings={data.upcoming} prefs={prefs} now={now} />
      </div>
    </PageFrame>
  );
}
