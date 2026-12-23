import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getDb } from "@/db/client";
import { EmbedSheet } from "@/features/embed/components/embed-sheet";
import { teamTarget } from "@/features/embed/targets";
import { teamFormsTab } from "@/features/routing-forms/components/team-forms-tab";
import { membersTab } from "@/features/teams/components/members-tab";
import { MemberTeamPage } from "@/features/teams/components/member-team-page";
import { JoinLine, TeamPageView } from "@/features/teams/components/team-cards";
import { movedTabHref, showsJoinLine, tabFrom, type TeamPanel, type TeamTabContext, type TeamTabId, teamTabs } from "@/features/teams/components/team-tabs";
import { addMemberAction } from "@/features/teams/server/actions";
import { sessionActor } from "@/features/teams/server/actor";
import { orNotFound } from "@/features/teams/server/load";
import { getMemberTeamView, teamRoleOf } from "@/features/teams/server/member-view";
import { requireUser } from "@/lib/auth/session";
import { isValidTimeZone } from "@/lib/availability/tz";
import { loadTeamPage } from "./load";
import { availabilityTab, eventTypesTab, settingsTab, workflowsTab } from "./panels";
import { organizationAppUrl } from "@/lib/tenant/origin";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("teams.meta");
  return { title: t("team") };
}

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Each tab's loader. Members and Routing forms live with their features. */
const LOADERS: Record<TeamTabId, (ctx: TeamTabContext) => Promise<TeamPanel>> = {
  "event-types": eventTypesTab,
  members: membersTab,
  availability: availabilityTab,
  "routing-forms": teamFormsTab,
  workflows: workflowsTab,
  settings: settingsTab,
};

/**
 * Loaded only when asked for: it reads every member's calendars. Opening it from another tab
 * asks the server for the page again.
 */
const ON_REQUEST: readonly TeamTabId[] = ["availability"];

/**
 * A team's page (rules 13 and 14), for an admin (in the team or not) and the team's managers:
 * six tabs, `?tab=`, Event types first. A team member who does not manage it gets the member's page
 * instead (TEAM-022: read only, no tabs, built from a read that holds only what they may see). Someone
 * not in the team gets the 404 page. Every tab checks again on the server. An address
 * with the name of a tab that was folded into another goes to that one, once the person may open the page.
 */
export default async function TeamPage({ params, searchParams }: PageProps<"/teams/[id]">) {
  const { id } = await params;
  const raw = await searchParams;
  const query = Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, first(value)]));
  const user = await requireUser();
  const db = getDb();
  const actor = sessionActor(user);
  if (actor.role !== "admin" && (await teamRoleOf(db, user.id, id)) === "member") {
    const [view, memberAppUrl] = await Promise.all([orNotFound(getMemberTeamView(db, actor, id)), organizationAppUrl()]);
    return <MemberTeamPage view={view} appUrl={memberAppUrl} selfId={user.id} />;
  }
  const { team, viewer } = await orNotFound(loadTeamPage(db, actor, id));
  const moved = movedTabHref(id, query);
  if (moved) redirect(moved);
  const appUrl = await organizationAppUrl();
  const ctx: TeamTabContext = {
    db,
    actor,
    viewer,
    team,
    user: { id: user.id, timeZone: user.timeZone && isValidTimeZone(user.timeZone) ? user.timeZone : "UTC", weekStart: user.weekStart ?? 1 },
    query,
    appUrl,
  };
  const requested = tabFrom(query.tab);
  const tabs = teamTabs(viewer).filter((tab) => !ON_REQUEST.includes(tab) || tab === requested);
  const panels = Object.fromEntries(await Promise.all(tabs.map(async (tab) => [tab, await orNotFound(LOADERS[tab](ctx))] as const)));

  const teamEmbed = teamTarget({ slug: team.slug, name: team.name });
  const closeEmbed = new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => e[0] !== "embed" && e[1] !== undefined));
  const sheet =
    query.embed === `team:${id}` && teamEmbed ? (
      <EmbedSheet target={teamEmbed} closeHref={closeEmbed.size ? `/teams/${id}?${closeEmbed}` : `/teams/${id}`} />
    ) : undefined;

  return (
    <TeamPageView
      name={team.name}
      viewer={viewer}
      panels={panels}
      menu={{ teamId: id, publicUrl: `${appUrl}/team/${team.slug}`, embeddable: teamEmbed != null, ...(viewer.inTeam && !viewer.admin && { leave: { teamName: team.name } }) }}
      sheet={sheet}
      join={showsJoinLine(viewer) ? <JoinLine selfId={user.id} add={addMemberAction.bind(null, id)} /> : undefined}
    />
  );
}
