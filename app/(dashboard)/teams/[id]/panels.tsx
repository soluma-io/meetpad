import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { ConfigSection } from "@/components/config-page";
import { PrimaryAction } from "@/components/shell/primary-action";
import { Button } from "@/components/ui/button";
import { memberAttributesSection } from "@/features/attributes/components/attributes-tab";
import { cachedExternalBusyFor } from "@/features/calendars/server/runtime";
import { EmbedSheet } from "@/features/embed/components/embed-sheet";
import { teamEventTypeTarget } from "@/features/embed/targets";
import { durationsOf } from "@/features/event-types/server/service";
import { MemberTimeOffMenu, memberTimeOffSheet } from "@/features/out-of-office/components/member-time-off";
import { timeOffManageable } from "@/features/out-of-office/server/service";
import { teamAvailabilityHref, teamSchedulesSection } from "@/features/schedules/components/team-schedules-tab";
import { AvailabilityGrid } from "@/features/teams/components/availability-grid";
import { NewTeamEventTypeAction } from "@/features/teams/components/new-team-event-type";
import { TeamTypeRows } from "@/features/teams/components/team-cards";
import { SlotSaveFooter } from "@/components/shell/save-footer";
import { TeamSettings } from "@/features/teams/components/team-settings";
import { TEAM_SETTINGS_FORM_ID, type TeamPanel, type TeamTabContext, teamTabHref } from "@/features/teams/components/team-tabs";
import { hostsSummary } from "@/features/teams/overview";
import { SCHEDULING_TYPES } from "@/features/teams/schemas";
import { deleteTeamAction, saveTeamLimitsAction, toggleTeamEventTypeAction, updateTeamAction } from "@/features/teams/server/actions";
import { teamAvailability } from "@/features/teams/server/availability";
import { listTeamEventTypes } from "@/features/teams/server/event-types";
import { WorkflowsPanel } from "@/features/workflows/components/workflows-panel";
import { knownDefaults } from "@/features/workflows/server/defaults";
import { listTeamWorkflows } from "@/features/workflows/server/service";
import { addDays, formatDate, localDateOf, parseDate, wallToUtc, weekdayOf } from "@/lib/availability/tz";
import { requestTime } from "@/lib/clock";

/** The team page's own tabs: Event types, Availability, Workflows and Settings. */

/** Event types: the team's event types (TEAM-004…008); "+ Event type" in the top bar picks the kind. */
export async function eventTypesTab({ db, actor, team, query, appUrl }: TeamTabContext): Promise<TeamPanel> {
  const [t, eventTypes] = await Promise.all([getTranslations("teams"), listTeamEventTypes(db, actor, team.id)]);
  const base = `/teams/${team.id}`;
  const embeds = new Map(
    eventTypes.map((et) => [
      et.id,
      teamEventTypeTarget(team.slug, { slug: et.slug, title: et.title, durations: durationsOf(et), schedulingType: et.schedulingType }),
    ]),
  );
  const embedParam = query.embed;
  const embedTarget = embedParam?.startsWith("teamEventType:") ? (embeds.get(embedParam.slice("teamEventType:".length)) ?? null) : null;
  const rows = eventTypes.map((et) => {
    const kind = et.schedulingType ?? "collective";
    const hosts = hostsSummary({ assignAll: et.assignAllTeamMembers, hosts: et.hosts, roundRobin: kind === "round_robin" });
    return {
      id: et.id,
      title: et.title,
      slug: et.slug,
      enabled: et.enabled,
      schedulingType: kind,
      hostsLine: hosts.key === "types.hostsAll" ? t(hosts.key) : t(hosts.key, hosts.values),
      noHosts: kind !== "managed" && et.hosts.length === 0 && !et.assignAllTeamMembers,
      embeddable: embeds.get(et.id) != null,
    };
  });
  return {
    content: (
      <TeamTypeRows
        teamId={team.id}
        teamSlug={team.slug}
        appUrl={appUrl}
        rows={rows}
        canManage
        toggle={toggleTeamEventTypeAction}
        embedBase={`${base}?embed=teamEventType:`}
      />
    ),
    actions: {
      "new-event-type": (
        <NewTeamEventTypeAction
          label={t("types.add")}
          kinds={SCHEDULING_TYPES.map((kind) => ({ href: `${base}/event-types/new?type=${kind}`, label: t(`kinds.${kind}`) }))}
        />
      ),
    },
    sheet: embedTarget ? <EmbedSheet target={embedTarget} closeHref={base} /> : undefined,
  };
}

/**
 * Availability: the team's own schedules, with their add button and sheet, then the members' availability,
 * with a member's time off in the sheet while the address asks for it.
 */
export async function availabilityTab(ctx: TeamTabContext): Promise<TeamPanel> {
  const [schedules, members] = await Promise.all([teamSchedulesSection(ctx), membersAvailability(ctx)]);
  return {
    ...schedules,
    content: (
      <div className="flex min-w-0 flex-col gap-8">
        {schedules.content}
        {members.content}
      </div>
    ),
    sheet: members.sheet ?? schedules.sheet,
  };
}

/**
 * Members' availability (TEAM-010): their working hours and busy time, a day or a week at a time, in the viewer's zone.
 * A member whose time off the viewer may manage (the service's rule: themself, or anyone in a team they manage; being an
 * administrator adds no one) has a ⋮ by their name, to their time off on this tab.
 */
async function membersAvailability({ db, actor, team, user, query }: TeamTabContext): Promise<{ content: ReactNode; sheet: ReactNode }> {
  const t = await getTranslations("teams.availability");
  const timeZone = user.timeZone;
  const view = query.view === "day" ? "day" : "week";
  let day = localDateOf(requestTime(), timeZone);
  if (query.date && /^\d{4}-\d{2}-\d{2}$/.test(query.date)) {
    try {
      day = parseDate(query.date);
    } catch {
      // keep today
    }
  }
  const first = view === "week" ? addDays(day, -((weekdayOf(day) + 6) % 7)) : day; // weeks start on Monday
  const days = view === "week" ? 7 : 1;
  const window = { start: wallToUtc(first, 0, timeZone), end: wallToUtc(addDays(first, days), 0, timeZone) };
  const members = await teamAvailability(db, actor, team.id, window, (userId) => cachedExternalBusyFor({ id: userId, timeZone }, ""));
  const manageable = await timeOffManageable(db, actor.id, members.map((m) => m.userId));
  // Paging keeps the New schedule sheet open when it is.
  const link = (d: string, v: string) => teamAvailabilityHref(team.id, { view: v, date: d, schedule: query.schedule === "new" ? "new" : undefined });
  const grid = { view: query.view, date: query.date };
  const timeOffPlace = (userId: string) => ({
    listHref: teamAvailabilityHref(team.id, { ...grid, timeOff: userId }),
    editBase: teamAvailabilityHref(team.id, { ...grid, timeOff: userId, entry: "" }),
    closeHref: teamAvailabilityHref(team.id, grid),
  });
  // Only a member of this team the viewer may manage: anyone else's address opens no sheet.
  const subject = members.find((m) => m.userId === query.timeOff && manageable.has(m.userId));
  const sheet = subject
    ? await memberTimeOffSheet(db, actor.id, subject.userId, query.entry, timeOffPlace(subject.userId), { now: requestTime(), weekStart: user.weekStart })
    : null;
  const segment = (v: "day" | "week", label: string) => (
    <Link
      aria-current={view === v ? "page" : undefined}
      href={link(formatDate(day), v)}
      scroll={false}
      className="flex h-7 items-center rounded-md px-2 text-sm text-muted-foreground hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:font-medium aria-[current=page]:text-foreground"
    >
      {label}
    </Link>
  );
  const content = (
    <ConfigSection
      id="members-availability"
      title={t("membersTitle")}
      description={t("intro", { team: team.name, zone: timeZone.replaceAll("_", " ") })}
    >
      <nav aria-label={t("period")} className="flex flex-wrap items-center gap-1">
        <Button asChild variant="outline" size="bar">
          <Link href={link(formatDate(addDays(first, -days)), view)} scroll={false}>
            <ChevronLeft aria-hidden />
            {t("previous")}
          </Link>
        </Button>
        <Button asChild variant="outline" size="bar">
          <Link href={link(formatDate(addDays(first, days)), view)} scroll={false}>
            {t("next")}
            <ChevronRight aria-hidden />
          </Link>
        </Button>
        <span className="ml-auto flex items-center gap-0.5">
          {segment("day", t("day"))}
          {segment("week", t("week"))}
        </span>
      </nav>
      <AvailabilityGrid
        members={members}
        firstDay={first}
        days={days}
        timeZone={timeZone}
        rowMenu={(m) => (manageable.has(m.userId) ? <MemberTimeOffMenu name={m.name} place={timeOffPlace(m.userId)} /> : null)}
      />
    </ConfigSection>
  );
  return { content, sheet };
}

/** Workflows (NTF-007): the team's automatic emails; "+ Workflow" in the top bar opens its sheet. */
export async function workflowsTab({ db, actor, team }: TeamTabContext): Promise<TeamPanel> {
  const [t, workflows] = await Promise.all([getTranslations("teams.page"), listTeamWorkflows(db, actor, team.id)]);
  return {
    content: (
      <WorkflowsPanel
        scope={{ kind: "team", id: team.id }}
        defaults={knownDefaults()}
        newInTopBar
        workflows={workflows.map(({ id, name, trigger, offsetMinutes, recipient, address, subject, body, enabled, isDefault }) => ({
          id,
          name,
          trigger,
          offsetMinutes,
          recipient,
          address,
          subject,
          body,
          enabled,
          isDefault,
        }))}
      />
    ),
    actions: {
      "new-workflow": <PrimaryAction href={`${teamTabHref(team.id, "workflows")}&workflow=new`} label={t("addWorkflow")} />,
    },
  };
}

/** Settings: an admin's identity, limits, member attributes, webhooks link and Danger zone; a manager's limits and member attributes. */
export async function settingsTab(ctx: TeamTabContext): Promise<TeamPanel> {
  const { viewer, team, appUrl } = ctx;
  const attributes = await memberAttributesSection(ctx);
  return {
    content: (
      <TeamSettings
        viewer={viewer}
        teamId={team.id}
        identity={{ name: team.name, slug: team.slug, logoUrl: team.logoUrl ?? "", brandColor: team.brandColor ?? "", isPrivate: team.isPrivate }}
        limits={{ bookingLimits: team.bookingLimits, durationLimits: team.durationLimits }}
        update={viewer.admin ? updateTeamAction.bind(null, team.id) : undefined}
        saveLimits={saveTeamLimitsAction.bind(null, team.id)}
        remove={viewer.admin ? deleteTeamAction.bind(null, team.id) : undefined}
        appUrl={appUrl}
        memberAttributes={attributes.section}
      />
    ),
    sheet: attributes.sheet,
    // Cancel goes where the top bar's back arrow goes: the Teams list.
    footer: <SlotSaveFooter formId={TEAM_SETTINGS_FORM_ID} cancelHref="/teams" />,
  };
}
