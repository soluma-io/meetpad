import { and, asc, eq, ilike, isNull, notExists, or } from "drizzle-orm";
import { MailPlus } from "lucide-react";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { PrimaryAction } from "@/components/shell/primary-action";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { Database } from "@/db/client";
import { membership, user as userTable } from "@/db/schema";
import type { AttributeDef } from "@/features/attributes/components/attribute-draft";
import { memberAttributeData } from "@/features/attributes/components/member-attributes";
import { MemberAttributesSheet, MemberAttributeValues } from "@/features/attributes/components/member-values";
import type { MemberValues } from "@/features/attributes/schemas";
import { type Cipher, cipherFromEnv } from "@/lib/crypto/encryption";
import { requestTime } from "@/lib/clock";
import { getEnv } from "@/lib/env";
import { addMemberAction, cancelInvitationAction, inviteMemberAction, removeMemberAction, setManagerAction } from "../server/actions";
import type { TeamActor } from "../server/actor";
import { createInviteLinkAction, importInvitesCsvAction, revokeInviteLinkAction } from "../server/invite-actions";
import { listInviteLinks } from "../server/invites";
import { listInvitations, listMembers } from "../server/service";
import { InvitationsList } from "./invitations-list";
import { InviteLinks } from "./invite-links";
import { addedSeatBill } from "@/features/billing/server/seat-note";
import { InviteSheet } from "./invite-sheet";
import { AddMemberSheet, type Candidate, MembersPanel } from "./members-panel";
import type { MemberView } from "./members-table";
import { type TeamPanel, type TeamTabContext, teamTabHref, type TeamViewer } from "./team-tabs";

/**
 * The team page's Members tab (rules 2, 13 and 14). Everyone who opens the page (admins and the
 * team's managers) sees the table: Name, Email, Manager and the members' attribute values, and
 * sets those values. An admin decides who is in the team: "+ Member" in the top bar, Invite in its ⋮,
 * Make manager, Not a manager and Remove in a row's ⋮, and under the table the pending email
 * invitations and the invite links. Every action is checked again on the server.
 */

/** What the tab shows a viewer; the admin's parts are empty for a manager and never loaded for one. */
export type MembersData = {
  members: Omit<MemberView, "attributes">[];
  attributes: AttributeDef[];
  valuesByMember: Record<string, MemberValues>;
  invitations: { id: string; email: string; expiresAt: Date }[];
  links: { id: string; url: string; expiresAt: Date; createdAt: Date; uses: number; maxUses: number | null }[];
  /**
   * Accounts an admin can add: active, not in the team, by name, matching `find` when given. Only
   * loaded while Add member is open; `capped` when there are more than the list holds.
   */
  candidates: Candidate[];
  capped: boolean;
};

export const MAX_CANDIDATES = 200;
const escapeLike = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Active accounts that are not in the team, for Add member: at most `MAX_CANDIDATES`, and whether more match. */
async function candidatesFor(db: Database, teamId: string, find: string): Promise<{ candidates: Candidate[]; capped: boolean }> {
  const pattern = find ? `%${escapeLike(find)}%` : undefined;
  const rows = await db
    .select({ id: userTable.id, name: userTable.name, email: userTable.email })
    .from(userTable)
    .where(
      and(
        isNull(userTable.disabledAt),
        pattern ? or(ilike(userTable.name, pattern), ilike(userTable.email, pattern)) : undefined,
        notExists(db.select({ one: membership.userId }).from(membership).where(and(eq(membership.teamId, teamId), eq(membership.userId, userTable.id)))),
      ),
    )
    .orderBy(asc(userTable.name), asc(userTable.email))
    .limit(MAX_CANDIDATES + 1);
  return { candidates: rows.slice(0, MAX_CANDIDATES), capped: rows.length > MAX_CANDIDATES };
}

export async function loadMembers(
  db: Database,
  actor: TeamActor,
  viewer: TeamViewer,
  teamId: string,
  options: { cipher: Cipher; appUrl: string; candidates?: boolean; find?: string },
): Promise<MembersData> {
  const [people, { attributes, valuesByMember }] = await Promise.all([listMembers(db, actor, teamId), memberAttributeData(db, actor, teamId)]);
  const members = people.map((p) => ({ userId: p.userId, name: p.name, email: p.email, image: p.image, isManager: p.isManager }));
  if (!viewer.admin) return { members, attributes, valuesByMember, invitations: [], links: [], candidates: [], capped: false };
  const [invitations, links, { candidates, capped }] = await Promise.all([
    listInvitations(db, actor, teamId),
    listInviteLinks(db, options.cipher, actor, teamId, options.appUrl),
    options.candidates ? candidatesFor(db, teamId, options.find?.trim() ?? "") : { candidates: [], capped: false },
  ]);
  return {
    members,
    attributes,
    valuesByMember,
    invitations: invitations.map((i) => ({ id: i.id, email: i.email, expiresAt: i.expiresAt })),
    links: links.map((l) => ({ id: l.id, url: l.url, expiresAt: l.expiresAt, createdAt: l.createdAt, uses: l.uses, maxUses: l.maxUses })),
    candidates,
    capped,
  };
}

/** A link's state: open, past its expiry, or out of uses. */
export function linkState(link: { expiresAt: Date; uses: number; maxUses: number | null }, now: number): "open" | "expired" | "used-up" {
  if (link.expiresAt.getTime() <= now) return "expired";
  if (link.maxUses !== null && link.uses >= link.maxUses) return "used-up";
  return "open";
}

const WAYS = ["email", "link", "csv"] as const;
const wayFrom = (value: string | undefined) => WAYS.find((w) => w === value) ?? "email";

export async function membersTab({ db, actor, viewer, team, user, query, appUrl }: TeamTabContext): Promise<TeamPanel> {
  const addOpen = viewer.admin && query.sheet === "add";
  const [t, locale, data] = await Promise.all([
    getTranslations("teamMembers.tab"),
    getLocale(),
    loadMembers(db, actor, viewer, team.id, { cipher: cipherFromEnv(getEnv()), appUrl, candidates: addOpen, find: query.find }),
  ]);
  const date = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: user.timeZone });
  const now = requestTime();
  const tabHref = teamTabHref(team.id, "members");
  const hasAttributes = data.attributes.length > 0;

  const content = (
    <>
      <section aria-labelledby="members-heading" className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id="members-heading" className="text-sm font-semibold">
            {t("title")}
          </h2>
          <p className="text-sm text-muted-foreground">{viewer.admin ? t("descriptionAdmin") : t("descriptionManager")}</p>
        </div>
        <MembersPanel
          teamName={team.name}
          members={data.members.map((m) => ({
            ...m,
            attributes: <MemberAttributeValues attributes={data.attributes} values={data.valuesByMember[m.userId] ?? []} />,
          }))}
          selfId={user.id}
          attributesHref={hasAttributes ? `${tabHref}&memberAttributes=` : undefined}
          actions={viewer.admin ? { setManager: setManagerAction.bind(null, team.id), remove: removeMemberAction.bind(null, team.id) } : undefined}
        />
      </section>
      {viewer.admin && (
        <>
          <InvitationsList
            invitations={data.invitations.map((i) => ({ id: i.id, email: i.email, until: date.format(i.expiresAt) }))}
            cancel={cancelInvitationAction.bind(null, team.id)}
          />
          <InviteLinks
            links={data.links.map((l) => ({
              id: l.id,
              url: l.url,
              expires: date.format(l.expiresAt),
              created: date.format(l.createdAt),
              uses: l.uses,
              maxUses: l.maxUses,
              state: linkState(l, now),
            }))}
            revoke={revokeInviteLinkAction.bind(null, team.id)}
          />
        </>
      )}
    </>
  );

  const actions: TeamPanel["actions"] = viewer.admin
    ? { "add-member": <PrimaryAction href={`${tabHref}&sheet=add`} label={t("add")} /> }
    : undefined;
  // Inviting by email, link or file opens its own sheet from the team's ⋮.
  const menuItems = viewer.admin ? (
    <DropdownMenuItem asChild>
      <Link href={`${tabHref}&sheet=invite`} scroll={false}>
        <MailPlus aria-hidden />
        {t("invite")}
      </Link>
    </DropdownMenuItem>
  ) : undefined;

  let sheet: TeamPanel["sheet"];
  const editing = hasAttributes && query.memberAttributes ? data.members.find((m) => m.userId === query.memberAttributes) : undefined;
  if (addOpen) {
    sheet = (
      <AddMemberSheet
        candidates={data.candidates}
        capped={data.capped}
        find={query.find ?? ""}
        findHref={`${tabHref}&sheet=add&find=`}
        add={addMemberAction.bind(null, team.id)}
        closeHref={tabHref}
      />
    );
  } else if (viewer.admin && query.sheet === "invite") {
    sheet = (
      <InviteSheet
        how={wayFrom(query.how)}
        wayHref={`${tabHref}&sheet=invite&how=`}
        closeHref={tabHref}
        bill={await addedSeatBill(db, { mayOpenBilling: viewer.admin, locale: await getLocale(), timeZone: user.timeZone })}
        actions={{
          email: inviteMemberAction.bind(null, team.id),
          link: createInviteLinkAction.bind(null, team.id),
          csv: importInvitesCsvAction.bind(null, team.id),
        }}
      />
    );
  } else if (editing) {
    sheet = (
      <MemberAttributesSheet
        key={editing.userId}
        teamId={team.id}
        member={{ id: editing.userId, name: editing.name }}
        attributes={data.attributes}
        values={data.valuesByMember[editing.userId] ?? []}
        closeHref={tabHref}
      />
    );
  }

  return { content, actions, menuItems, sheet };
}
