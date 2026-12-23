import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getDb } from "@/db/client";
import { toDef } from "@/features/attributes/components/attribute-draft";
import { AttributePage } from "@/features/attributes/components/attribute-page";
import { attributesHref } from "@/features/attributes/components/attributes-tab";
import { listAttributes } from "@/features/attributes/server/service";
import { sessionActor } from "@/features/teams/server/actor";
import { orNotFound } from "@/features/teams/server/load";
import { requireUser } from "@/lib/auth/session";
import { loadTeamPage } from "../../load";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("attributes.page");
  return { title: t("metaTitle") };
}

/**
 * One of a team's attributes, on its own page (rule 14). An admin (in the team or not) and the
 * team's managers open it; anyone else gets the 404 page, as on the team's page, and so does an
 * attribute that is not the team's. The path reads Administration / Teams / <team> / <attribute>
 * for an admin, Teams / <team> / <attribute> for a manager, the team linking to Member attributes
 * in its Settings.
 */
export default async function TeamAttributePage({ params }: PageProps<"/teams/[id]/attributes/[attributeId]">) {
  const { id, attributeId } = await params;
  const user = await requireUser();
  const db = getDb();
  const actor = sessionActor(user);
  const { team } = await orNotFound(loadTeamPage(db, actor, id));
  const attributes = await orNotFound(listAttributes(db, actor, id));
  const attribute = attributes.find((a) => a.id === attributeId);
  if (!attribute) notFound();
  const list = attributesHref(id);
  const crumbs = [{ label: team.name, href: list }];
  return <AttributePage key={attribute.id} teamId={id} attribute={toDef(attribute)} crumbs={crumbs} listHref={list} />;
}
