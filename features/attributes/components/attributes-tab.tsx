import type { ReactNode } from "react";
import { MEMBER_ATTRIBUTES_SECTION, type TeamTabContext, teamTabHref } from "@/features/teams/components/team-tabs";
import { listAttributes } from "../server/service";
import { toDef } from "./attribute-draft";
import { NewAttributeSheet } from "./attribute-sheet";
import { AttributesList } from "./attributes-list";
import { ImportAttributesSheet } from "./import-sheet";

/** The section's own addresses: the list, its two sheets (`?attributes=new|import`), an attribute's page. */
const settingsHref = (teamId: string) => teamTabHref(teamId, "settings");
export const attributesHref = (teamId: string) => `${settingsHref(teamId)}#${MEMBER_ATTRIBUTES_SECTION}`;
export const newAttributeHref = (teamId: string) => `${settingsHref(teamId)}&attributes=new`;
export const importAttributesHref = (teamId: string) => `${settingsHref(teamId)}&attributes=import`;
export const attributeHref = (teamId: string, id: string) => `/teams/${teamId}/attributes/${encodeURIComponent(id)}`;

/**
 * Team page > Settings > Member attributes, for an admin and the team's managers alike (both may
 * change them; the service checks "manage"): the team's attributes as a table, a row opening the
 * attribute's own page. "+ Attribute" (a sheet) and the section's ⋮ (Import CSV, Export CSV) are on
 * its heading's line. Members' values are set from the Members tab (`MemberAttributesSheet`).
 */
export async function memberAttributesSection({ db, actor, team, query }: TeamTabContext): Promise<{ section: ReactNode; sheet?: ReactNode }> {
  const attributes = (await listAttributes(db, actor, team.id)).map(toDef);
  // Closing a sheet leaves the page where it was: no section in the address to scroll to.
  const closeHref = settingsHref(team.id);
  return {
    section: (
      <AttributesList
        teamId={team.id}
        attributes={attributes}
        hrefFor={(id) => attributeHref(team.id, id)}
        newHref={newAttributeHref(team.id)}
        importHref={importAttributesHref(team.id)}
      />
    ),
    sheet:
      query.attributes === "new" ? (
        <NewAttributeSheet teamId={team.id} closeHref={closeHref} />
      ) : query.attributes === "import" ? (
        <ImportAttributesSheet teamId={team.id} keys={attributes.map((a) => a.slug)} closeHref={closeHref} />
      ) : undefined,
  };
}
