import { and, asc, count, eq, ilike, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { eventType, membership, team, user } from "@/db/schema";

/**
 * Administration / Teams (rule 14): every team on the server, whether or not the admin is in it,
 * with how many people are in it, who manages it and how many event types it has.
 */

export type AdminTeamFilter = {
  query?: string;
  /** Only these teams (a manager's list of the teams they manage). */
  teamIds?: readonly string[];
};

export type AdminTeamRow = {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  isPrivate: boolean;
  members: number;
  /** The managers' names, A to Z. */
  managers: string[];
  /** The team's own event types; members' managed copies are theirs and not counted. */
  eventTypes: number;
};

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** `?q=`: the search, trimmed and at most 100 characters. */
export function parseTeamFilter(params: Record<string, string | string[] | undefined>): AdminTeamFilter {
  return { query: one(params.q)?.trim().slice(0, 100) || undefined };
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

/** The first teams by name, as id and name only (the command menu's rows for an admin). */
export function firstTeamNames(db: Database, limit: number): Promise<{ id: string; name: string }[]> {
  return db.select({ id: team.id, name: team.name }).from(team).orderBy(asc(sql`lower(${team.name})`), asc(team.id)).limit(limit);
}

/** The list's query: one row per team, people and event types counted in grouped subqueries. */
export function teamsQuery(db: Database, filter: AdminTeamFilter) {
  const people = db
    .select({
      teamId: membership.teamId,
      members: count().as("members"),
      managers: sql<string[]>`array_agg(${user.name} order by lower(${user.name}), ${user.id}) filter (where ${membership.isManager})`.as("managers"),
    })
    .from(membership)
    .innerJoin(user, eq(user.id, membership.userId))
    .groupBy(membership.teamId)
    .as("people");
  const types = db
    .select({ teamId: eventType.teamId, eventTypes: count().as("event_types") })
    .from(eventType)
    .where(and(isNotNull(eventType.teamId), isNull(eventType.parentId)))
    .groupBy(eventType.teamId)
    .as("types");
  const query = filter.query?.trim();
  const pattern = query ? `%${escapeLike(query)}%` : undefined;
  return db
    .select({
      id: team.id,
      name: team.name,
      slug: team.slug,
      logoUrl: team.logoUrl,
      isPrivate: team.isPrivate,
      members: people.members,
      managers: people.managers,
      eventTypes: types.eventTypes,
    })
    .from(team)
    .leftJoin(people, eq(people.teamId, team.id))
    .leftJoin(types, eq(types.teamId, team.id))
    .where(and(
      pattern ? or(ilike(team.name, pattern), ilike(team.slug, pattern)) : undefined,
      filter.teamIds ? inArray(team.id, [...filter.teamIds]) : undefined,
    ))
    .orderBy(sql`lower(${team.name})`, team.id);
}

type QueryRow = Omit<AdminTeamRow, "members" | "managers" | "eventTypes"> & {
  members: number | null;
  managers: string[] | null;
  eventTypes: number | null;
};

/** A team nobody is in has no grouped row: zero members, no managers, no event types. */
export function toRow(r: QueryRow): AdminTeamRow {
  return { ...r, members: Number(r.members ?? 0), managers: r.managers ?? [], eventTypes: Number(r.eventTypes ?? 0) };
}

export async function listTeams(db: Database, filter: AdminTeamFilter): Promise<AdminTeamRow[]> {
  return (await teamsQuery(db, filter)).map(toRow);
}
