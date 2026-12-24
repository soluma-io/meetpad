import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { getDb } from "@/db/client";
import { viewerPrefs } from "@/features/apps/components/viewer-time";
import { RoutingFormView } from "@/features/routing-forms/components/form-page";
import { teamEditorPlace } from "@/features/schedules/components/team-schedules-tab";
import { loadTeamFormPage, orFormNotFound } from "@/features/routing-forms/server/page";
import { sessionActor } from "@/features/teams/server/actor";
import { requireUser } from "@/lib/auth/session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("routingForms.form");
  return { title: t("metaTitle") };
}

/**
 * A team's routing form, under its team: the same page as one's own form, with the panel on Teams
 * and the top bar reading Teams / <team> / the form. For an admin or one of the team's managers;
 * anyone else, and a form of another team, gets the 404 page.
 */
export default async function TeamRoutingFormPage({ params, searchParams }: PageProps<"/teams/[id]/routing-forms/[formId]">) {
  const { id, formId } = await params;
  const user = await requireUser();
  const db = getDb();
  const { team, form, rows } = await orFormNotFound(loadTeamFormPage(db, sessionActor(user), id, formId));
  return (
    <RoutingFormView
      db={db}
      form={form}
      rows={rows}
      place={teamEditorPlace(team, "routing-forms")}
      owner={team.name}
      prefs={await viewerPrefs(db, user.id)}
      query={await searchParams}
    />
  );
}
