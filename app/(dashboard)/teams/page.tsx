import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page-header";
import { PageFrame } from "@/components/shell/page-frame";
import { PrimaryAction } from "@/components/shell/primary-action";
import { getDb } from "@/db/client";
import { NewTeamSheet } from "@/features/admin-teams/components/new-team-sheet";
import { TeamsList } from "@/features/admin-teams/components/teams-list";
import { listTeams, parseTeamFilter } from "@/features/admin-teams/server/list";
import { MemberTeamsList } from "@/features/teams/components/member-team-page";
import { listMyTeams } from "@/features/teams/server/service";
import { requireUser } from "@/lib/auth/session";
import { hostedOrganizationName } from "@/lib/tenant/status";
import { organizationAppUrl } from "@/lib/tenant/origin";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("adminTeams"))("title") };
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Teams (a sidebar place): an admin sees every team, searches them and makes one ("+ Team" opens the
 * side panel, `?sheet=new`); anyone else sees the teams they are in: those they manage with their
 * counts, then those they are only in, by name alone (TEAM-022). A row opens the team. Someone in no
 * team has no Teams place, and goes Home, as from a Settings section their role does not give them
 * (docs/04-development/app-map.md). A hosted organization is named in the list's line.
 */
export default async function TeamsPage({ searchParams }: PageProps<"/teams">) {
  const user = await requireUser();
  const params = await searchParams;
  const db = getDb();
  const t = await getTranslations("adminTeams");
  if (user.role !== "admin") {
    const mine = await listMyTeams(db, user.id);
    if (mine.length === 0) redirect("/home");
    const managed = mine.filter((team) => team.isManager).map((team) => team.id);
    const memberOf = mine.filter((team) => !team.isManager).map(({ id, name, slug, logoUrl }) => ({ id, name, slug, logoUrl }));
    const rows = managed.length ? await listTeams(db, { teamIds: managed }) : [];
    return (
      <PageFrame kind="list" header={<PageHeader />}>
        {managed.length > 0 && <TeamsList rows={rows} managed />}
        {memberOf.length > 0 && <MemberTeamsList rows={memberOf} alongside={managed.length > 0} />}
      </PageFrame>
    );
  }
  const filter = parseTeamFilter(params);
  const [rows, organization] = await Promise.all([listTeams(db, filter), hostedOrganizationName(db)]);
  const list = filter.query ? `/teams?${new URLSearchParams({ q: filter.query })}` : "/teams";
  const sheetHref = `${list}${filter.query ? "&" : "?"}sheet=new`;
  return (
    <PageFrame
      kind="list"
      header={<PageHeader actions={<PrimaryAction href={sheetHref} label={t("newTeamShort")} />} />}
      sheet={one(params.sheet) === "new" && <NewTeamSheet appUrl={await organizationAppUrl()} closeHref={list} />}
    >
      <TeamsList rows={rows} query={filter.query} organization={organization} />
    </PageFrame>
  );
}
