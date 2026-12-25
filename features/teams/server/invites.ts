import { and, asc, eq } from "drizzle-orm";
import type { Database } from "@/db/client";
import { type AuditSource, teamAuditSource } from "@/features/audit/server/source";
import { membership, team, teamInviteLink, user } from "@/db/schema";
import type { Cipher } from "@/lib/crypto/encryption";
import { hashToken, newId, randomToken } from "@/lib/ids";
import { hitAccountLimit } from "@/lib/auth/lockout";
import { parseInviteCsv } from "../invites";
import { TeamError } from "./access";
import { type TeamActor, requireTeamFor } from "./actor";
import { lockTeamTypes } from "./event-types";
import { personLabel, recordTeamEvent } from "./audit";
import { createInvitation, ensureScheduleFor, joinTeam } from "./service";
import { organizationAppUrl } from "@/lib/tenant/origin";

/**
 * TEAM-019: invitations from a CSV file and team invite links, both for admins. Whoever joins
 * through either is a team member; an admin marks managers afterwards.
 */

/** Rows a single admin can import per hour, across all their teams. */
export const BULK_INVITE_LIMIT = { windowMs: 3_600_000, max: 100 };
export const JOIN_LINK_LIMIT = { windowMs: 3_600_000, max: 10 };

export type ImportedInvite = { email: string; invitationId: string; teamName: string; inviterName: string };
export type FailedInvite = { line: number; email?: string; message: string };

/** A failed row's message when the person is in the team already: such a row is skipped, not an error. */
export const ALREADY_MEMBER_ROW = "Already a member";

/**
 * What a CSV upload did, for the Invite sheet: who was invited, which rows were skipped because
 * the person is already in the team, and which failed, each with its line; or why nothing was read.
 */
export type CsvInviteOutcome = {
  status: "idle" | "done" | "error";
  error?: "noFile" | "tooLarge" | "forbidden" | "notVerified" | "gone";
  invited: string[];
  skipped: { line: number; email: string; reason: string }[];
  errors: { line: number; email?: string; message: string }[];
};

export async function importInvitesCsv(
  db: Database,
  actor: TeamActor,
  teamId: string,
  csv: string,
  now: number,
): Promise<{ invited: ImportedInvite[]; failed: FailedInvite[] }> {
  await requireTeamFor(db, actor, teamId, "admin");
  const actorId = actor.id;
  const parsed = parseInviteCsv(csv);
  const invited: ImportedInvite[] = [];
  const failed: FailedInvite[] = [...parsed.errors];
  for (const row of parsed.rows) {
    try {
      const out = await createInvitation(db, actor, teamId, row, now, async () => {
        const limited = await hitAccountLimit(db, { key: `team-invite-bulk:${actorId}`, ...BULK_INVITE_LIMIT, now: new Date(now) });
        if (limited) throw new TeamError("RATE_LIMITED", "bulk");
      });
      invited.push({ email: row.email, ...out });
    } catch (error) {
      if (!(error instanceof TeamError)) throw error;
      const message = rowMessage(error);
      if (!message) throw error;
      failed.push({ line: row.line, email: row.email, message });
    }
  }
  failed.sort((a, b) => a.line - b.line);
  return { invited, failed };
}

function rowMessage(error: TeamError): string | null {
  if (error.code === "ALREADY_MEMBER") return ALREADY_MEMBER_ROW;
  if (error.code === "RATE_LIMITED") return error.detail === "bulk" ? "Too many invitations, try again later" : "Too many pending invitations";
  return null;
}

// ---------------------------------------------------------------------------- invite links

export type InviteLinkInput = { expiresInDays: number; maxUses: number | null };
export type InviteLinkRow = { id: string; url: string; expiresAt: Date; maxUses: number | null; uses: number; createdAt: Date };

/** `appUrl` defaults to the organization's origin (ADR-0023); callers without a configured environment (tests) pass it. */
const linkBase = async (appUrl?: string) => appUrl ?? (await organizationAppUrl());
const linkUrl = (token: string, base: string) => `${base}/join/${token}`;
/** The token is bound to its row id, so a ciphertext copied between rows won't decrypt. */
const aad = (id: string) => `team-invite-link:${id}`;

export async function createInviteLink(
  db: Database,
  cipher: Cipher,
  actor: TeamActor,
  teamId: string,
  input: InviteLinkInput,
  now: number,
  appUrl?: string,
): Promise<{ id: string; url: string }> {
  const { id: actorId } = await requireTeamFor(db, actor, teamId, "admin");
  const [creator] = await db.select({ verified: user.emailVerified }).from(user).where(eq(user.id, actorId));
  if (!creator?.verified) throw new TeamError("EMAIL_NOT_VERIFIED");
  const id = newId();
  const token = randomToken(32);
  const expiresAt = new Date(now + input.expiresInDays * 86_400_000);
  await db.transaction(async (tx) => {
    await tx.insert(teamInviteLink).values({
      id,
      teamId,
      tokenHash: hashToken(token),
      encryptedToken: cipher.encrypt(token, aad(id)),
      createdBy: actorId,
      expiresAt,
      maxUses: input.maxUses,
    });
    // ADM-010: the link's id and limits, never its token.
    await recordTeamEvent(tx, teamAuditSource(actor), "team.invite_link_created", { id: teamId }, { linkId: id, expiresAt: expiresAt.toISOString(), maxUses: input.maxUses });
  });
  return { id, url: linkUrl(token, await linkBase(appUrl)) };
}

export async function listInviteLinks(
  db: Database,
  cipher: Cipher,
  actor: TeamActor,
  teamId: string,
  appUrl?: string,
): Promise<InviteLinkRow[]> {
  await requireTeamFor(db, actor, teamId, "admin");
  const rows = await db.select().from(teamInviteLink).where(eq(teamInviteLink.teamId, teamId)).orderBy(asc(teamInviteLink.createdAt));
  const base = await linkBase(appUrl);
  return rows.map((r) => ({
    id: r.id,
    url: linkUrl(cipher.decrypt(r.encryptedToken, aad(r.id)), base),
    expiresAt: r.expiresAt,
    maxUses: r.maxUses,
    uses: r.uses,
    createdAt: r.createdAt,
  }));
}

export async function revokeInviteLink(db: Database, actor: TeamActor, teamId: string, id: string): Promise<void> {
  await requireTeamFor(db, actor, teamId, "admin");
  await db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(teamInviteLink)
      .where(and(eq(teamInviteLink.id, id), eq(teamInviteLink.teamId, teamId)))
      .returning({ id: teamInviteLink.id, uses: teamInviteLink.uses });
    if (!deleted) throw new TeamError("INVITATION_NOT_FOUND");
    await recordTeamEvent(tx, teamAuditSource(actor), "team.invite_link_revoked", { id: teamId }, { linkId: deleted.id, uses: deleted.uses });
  });
}

/**
 * A bearer link: whoever holds it and has a verified email joins, as a team member. Time-limited
 * and optionally capped in uses.
 */
export async function joinByLink(
  db: Database,
  joiner: { id: string; emailVerified: boolean },
  token: string,
  now: number,
  source?: AuditSource,
): Promise<{ teamId: string }> {
  if (await hitAccountLimit(db, { key: `team-join-link:${joiner.id}`, ...JOIN_LINK_LIMIT, now: new Date(now) })) throw new TeamError("RATE_LIMITED");
  const teamId = await db.transaction(async (tx) => {
    // The team's lock before the link's row, as a team's deletion takes them (its event types, then its links).
    const [seen] = await tx.select({ teamId: teamInviteLink.teamId }).from(teamInviteLink).where(eq(teamInviteLink.tokenHash, hashToken(token)));
    if (seen) await lockTeamTypes(tx, seen.teamId);
    const [link] = await tx.select().from(teamInviteLink).where(eq(teamInviteLink.tokenHash, hashToken(token))).for("update");
    if (!link || link.expiresAt.getTime() <= now || (link.maxUses !== null && link.uses >= link.maxUses)) throw new TeamError("INVITATION_NOT_FOUND");
    if (!joiner.emailVerified) throw new TeamError("EMAIL_NOT_VERIFIED");
    const [existing] = await tx
      .select({ userId: membership.userId })
      .from(membership)
      .where(and(eq(membership.teamId, link.teamId), eq(membership.userId, joiner.id)));
    if (existing) throw new TeamError("ALREADY_MEMBER");
    await joinTeam(tx, link.teamId, joiner.id);
    await tx.update(teamInviteLink).set({ uses: link.uses + 1 }).where(eq(teamInviteLink.id, link.id));
    await recordTeamEvent(tx, source ?? { actor: { id: joiner.id } }, "team.member_added", { id: link.teamId }, {
      userId: joiner.id,
      label: await personLabel(tx, joiner.id),
      isManager: false,
      via: "invite_link",
      linkId: link.id,
    });
    return link.teamId;
  });
  await ensureScheduleFor(db, joiner.id);
  return { teamId };
}

/** A token as invite links carry it (base64url); anything else is not looked up. */
const LINK_TOKEN = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * What the join page shows for a link: its team, whether the link still lets people in, and
 * whether the person is in the team already. A link that is used up or expired still names its
 * team, so the person whose join took its last use is told they joined; the page names the team to
 * anyone else only while the link is open. Null for a token that matches no link.
 */
export async function inviteLinkForJoin(
  db: Database,
  userId: string,
  token: string,
  now: number,
): Promise<{ teamId: string; teamName: string; open: boolean; member: boolean } | null> {
  if (!LINK_TOKEN.test(token)) return null;
  const [link] = await db
    .select({ teamId: team.id, teamName: team.name, expiresAt: teamInviteLink.expiresAt, maxUses: teamInviteLink.maxUses, uses: teamInviteLink.uses })
    .from(teamInviteLink)
    .innerJoin(team, eq(team.id, teamInviteLink.teamId))
    .where(eq(teamInviteLink.tokenHash, hashToken(token)));
  if (!link) return null;
  const [mine] = await db
    .select({ userId: membership.userId })
    .from(membership)
    .where(and(eq(membership.teamId, link.teamId), eq(membership.userId, userId)));
  const open = link.expiresAt.getTime() > now && (link.maxUses === null || link.uses < link.maxUses);
  return { teamId: link.teamId, teamName: link.teamName, open, member: Boolean(mine) };
}
