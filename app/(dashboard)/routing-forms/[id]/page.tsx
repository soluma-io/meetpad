import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { getDb } from "@/db/client";
import { viewerPrefs } from "@/features/apps/components/viewer-time";
import { RoutingFormView } from "@/features/routing-forms/components/form-page";
import { loadOwnFormPage, orFormNotFound } from "@/features/routing-forms/server/page";
import { sessionActor } from "@/features/teams/server/actor";
import { requireUser } from "@/lib/auth/session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("routingForms.form");
  return { title: t("metaTitle") };
}

/**
 * A person's own routing form: Questions, Rules, Responses and Share. The top bar reads Routing
 * forms / the form. A team's form opens under its team, so here it is the 404 page.
 */
export default async function RoutingFormPage({ params, searchParams }: PageProps<"/routing-forms/[id]">) {
  const { id } = await params;
  const t = await getTranslations("routingForms.form");
  const user = await requireUser();
  const db = getDb();
  const { form, rows } = await orFormNotFound(loadOwnFormPage(db, sessionActor(user), id));
  return (
    <RoutingFormView
      db={db}
      form={form}
      rows={rows}
      place={{ crumbs: [], listHref: "/routing-forms" }}
      owner={t("ownerYou")}
      prefs={await viewerPrefs(db, user.id)}
      query={await searchParams}
    />
  );
}
