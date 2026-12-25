import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database, DbOrTx } from "@/db/client";
import { attribute, attributeOption, membership, memberAttribute, team, user } from "@/db/schema";
import { TeamError } from "@/features/teams/server/access";
import { type TeamActor, requireTeamFor } from "@/features/teams/server/actor";
import { beforeAttributesChange } from "@/features/teams/server/event-types";
import { newId } from "@/lib/ids";
import { attributesToCsv, parseAttributesCsv } from "../csv";
import type { AttributeCatalog, MemberAttributes } from "../match";
import type { AttributeInput, MemberValues } from "../schemas";

/** Team member attributes (TEAM-022, ADR-0015). Admins and the team's managers; routing reads through the loaders. */

export type AttributeErrorCode = "NOT_FOUND" | "SLUG_TAKEN" | "TYPE_IN_USE" | "INVALID";

export class AttributeError extends Error {
  constructor(
    public readonly code: AttributeErrorCode,
    public readonly path?: string,
  ) {
    super(code);
    this.name = "AttributeError";
  }
}

export type AttributeRow = typeof attribute.$inferSelect;
export type AttributeView = AttributeRow & { options: { id: string; value: string }[] };

const isSelect = (type: AttributeRow["type"]) => type === "single_select" || type === "multi_select";

async function viewsOf(db: DbOrTx, teamId: string): Promise<AttributeView[]> {
  const attributes = await db.select().from(attribute).where(eq(attribute.teamId, teamId)).orderBy(asc(attribute.position), asc(attribute.createdAt), asc(attribute.id));
  if (!attributes.length) return [];
  const options = await db
    .select()
    .from(attributeOption)
    .where(inArray(attributeOption.attributeId, attributes.map((a) => a.id)))
    .orderBy(asc(attributeOption.position), asc(attributeOption.id));
  return attributes.map((a) => ({
    ...a,
    options: options.filter((o) => o.attributeId === a.id).map((o) => ({ id: o.id, value: o.value })),
  }));
}

export async function listAttributes(db: Database, actor: TeamActor, teamId: string): Promise<AttributeView[]> {
  await requireTeamFor(db, actor, teamId, "manage");
  return viewsOf(db, teamId);
}

export async function saveAttribute(
  db: Database,
  actor: TeamActor,
  teamId: string,
  id: string | null,
  input: AttributeInput,
): Promise<string> {
  await requireTeamFor(db, actor, teamId, "manage");
  try {
    return await db.transaction(async (tx) => {
      // The team's lock first (a new attribute changes nobody's values, so it needs none).
      const assign = id === null ? null : await beforeAttributesChange(tx, teamId);
      let attributeId = id;
      if (id === null) {
        attributeId = newId();
        const [{ next }] = await tx
          .select({ next: sql<number>`coalesce(max(${attribute.position}), -1) + 1` })
          .from(attribute)
          .where(eq(attribute.teamId, teamId));
        await tx.insert(attribute).values({ id: attributeId, teamId, name: input.name, slug: input.slug, type: input.type, position: Number(next) });
      } else {
        const [row] = await tx.select().from(attribute).where(and(eq(attribute.id, id), eq(attribute.teamId, teamId))).for("update");
        if (!row) throw new AttributeError("NOT_FOUND");
        if (row.type !== input.type) {
          const [used] = await tx.select({ id: memberAttribute.id }).from(memberAttribute).where(eq(memberAttribute.attributeId, id)).limit(1);
          if (used) throw new AttributeError("TYPE_IN_USE");
        }
        await tx.update(attribute).set({ name: input.name, slug: input.slug, type: input.type }).where(eq(attribute.id, id));
      }

      const existing = await tx.select().from(attributeOption).where(eq(attributeOption.attributeId, attributeId as string));
      const claimed = new Set<string>();
      const plan = input.options.map((o, position) => {
        const byId = o.id ? existing.find((e) => e.id === o.id && !claimed.has(e.id)) : undefined;
        const match = byId ?? (o.id ? undefined : existing.find((e) => !claimed.has(e.id) && e.value.toLowerCase() === o.value.toLowerCase()));
        if (match) claimed.add(match.id);
        return { id: match?.id ?? newId(), existing: Boolean(match), value: o.value, position };
      });
      const gone = existing.filter((e) => !claimed.has(e.id)).map((e) => e.id);
      if (gone.length) await tx.delete(attributeOption).where(inArray(attributeOption.id, gone));
      for (const p of plan) {
        if (p.existing) await tx.update(attributeOption).set({ value: p.value, position: p.position }).where(eq(attributeOption.id, p.id));
        else await tx.insert(attributeOption).values({ id: p.id, attributeId: attributeId as string, value: p.value, position: p.position });
      }
      // A removed option takes members' values with it, which can make a managed type's filter match them.
      await assign?.();
      return attributeId as string;
    });
  } catch (error) {
    if (isUniqueViolation(error, "attribute_team_slug_idx")) throw new AttributeError("SLUG_TAKEN");
    if (isUniqueViolation(error, "attribute_option_value_idx")) throw new AttributeError("INVALID", "options");
    throw error;
  }
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
  for (let e: unknown = error; e && typeof e === "object"; e = (e as { cause?: unknown }).cause) {
    const err = e as { code?: string; constraint?: string; constraint_name?: string };
    if (err.code === "23505" && (err.constraint ?? err.constraint_name) === constraint) return true;
  }
  return false;
}

export async function deleteAttribute(db: Database, actor: TeamActor, teamId: string, id: string): Promise<void> {
  await requireTeamFor(db, actor, teamId, "manage");
  await db.transaction(async (tx) => {
    const assign = await beforeAttributesChange(tx, teamId);
    const deleted = await tx.delete(attribute).where(and(eq(attribute.id, id), eq(attribute.teamId, teamId))).returning({ id: attribute.id });
    if (!deleted.length) throw new AttributeError("NOT_FOUND");
    // A filter's condition on it no longer holds ("is not one of" then holds for everyone).
    await assign();
  });
}

/** Internal reader for routing and managed types: the team's attributes and their options. */
export async function loadCatalog(db: DbOrTx, teamId: string): Promise<AttributeCatalog> {
  const catalog: AttributeCatalog = new Map();
  for (const a of await viewsOf(db, teamId)) catalog.set(a.id, { type: a.type, options: new Map(a.options.map((o) => [o.id, o.value])) });
  return catalog;
}

type ValueRow = { userId: string; attributeId: string; optionId: string | null; value: string | null; weight: number | null };

async function valueRows(db: DbOrTx, teamId: string, userIds?: string[]): Promise<ValueRow[]> {
  if (userIds && userIds.length === 0) return [];
  return db
    .select({ userId: memberAttribute.userId, attributeId: memberAttribute.attributeId, optionId: memberAttribute.optionId, value: memberAttribute.value, weight: memberAttribute.weight })
    .from(memberAttribute)
    .where(and(eq(memberAttribute.teamId, teamId), userIds ? inArray(memberAttribute.userId, userIds) : undefined));
}

/** Internal reader: values per member, with no names or emails. Members without values are absent. */
export async function loadMemberAttributes(db: DbOrTx, teamId: string, userIds?: string[]): Promise<Map<string, MemberAttributes>> {
  const out = new Map<string, MemberAttributes>();
  for (const r of await valueRows(db, teamId, userIds)) {
    let member = out.get(r.userId);
    if (!member) out.set(r.userId, (member = new Map()));
    let entry = member.get(r.attributeId);
    if (!entry) member.set(r.attributeId, (entry = { optionIds: [], value: null, weights: new Map() }));
    if (r.optionId) {
      entry.optionIds.push(r.optionId);
      entry.weights.set(r.optionId, r.weight);
    } else entry.value = r.value;
  }
  return out;
}

export async function listMemberAttributes(
  db: Database,
  actor: TeamActor,
  teamId: string,
): Promise<{ userId: string; name: string; email: string; values: MemberValues }[]> {
  await requireTeamFor(db, actor, teamId, "manage");
  return membersWithValues(db, teamId);
}

async function membersWithValues(db: DbOrTx, teamId: string) {
  const members = await db
    .select({ userId: membership.userId, name: user.name, email: user.email })
    .from(membership)
    .innerJoin(user, eq(user.id, membership.userId))
    .where(eq(membership.teamId, teamId))
    .orderBy(asc(user.name), asc(user.id));
  const rows = await valueRows(db, teamId);
  return members.map((m) => ({
    ...m,
    values: rows.filter((r) => r.userId === m.userId).map((r): MemberValues[number] => ({ attributeId: r.attributeId, optionId: r.optionId, value: r.value, weight: r.weight })),
  }));
}

/** Checks one member's values against the catalog; throws `AttributeError("INVALID", attributeId)`. */
function validateValues(catalog: AttributeCatalog, values: MemberValues): void {
  const seen = new Set<string>();
  const perAttribute = new Map<string, number>();
  for (const v of values) {
    const entry = catalog.get(v.attributeId);
    if (!entry) throw new AttributeError("INVALID", v.attributeId);
    if (isSelect(entry.type)) {
      if (v.optionId === null || v.value !== null || !entry.options.has(v.optionId)) throw new AttributeError("INVALID", v.attributeId);
      const key = `${v.attributeId}:${v.optionId}`;
      if (seen.has(key)) throw new AttributeError("INVALID", v.attributeId);
      seen.add(key);
      const count = (perAttribute.get(v.attributeId) ?? 0) + 1;
      perAttribute.set(v.attributeId, count);
      if (entry.type === "single_select" && count > 1) throw new AttributeError("INVALID", v.attributeId);
    } else {
      if (v.optionId !== null || v.weight !== null || v.value === null || v.value === "") throw new AttributeError("INVALID", v.attributeId);
      if (entry.type === "number" && !Number.isFinite(Number(v.value))) throw new AttributeError("INVALID", v.attributeId);
      if (perAttribute.has(v.attributeId)) throw new AttributeError("INVALID", v.attributeId);
      perAttribute.set(v.attributeId, 1);
    }
  }
}

/** Replaces a member's values; `only` limits the replacement to those attributes. */
async function replaceValues(tx: DbOrTx, teamId: string, userId: string, values: MemberValues, only?: string[]): Promise<void> {
  const scope = only ?? undefined;
  await tx
    .delete(memberAttribute)
    .where(and(eq(memberAttribute.teamId, teamId), eq(memberAttribute.userId, userId), scope ? inArray(memberAttribute.attributeId, scope) : undefined));
  if (values.length) {
    await tx.insert(memberAttribute).values(
      values.map((v) => ({ id: newId(), teamId, userId, attributeId: v.attributeId, optionId: v.optionId, value: v.optionId ? null : v.value, weight: v.optionId ? v.weight : null })),
    );
  }
}

async function requireMember(db: DbOrTx, teamId: string, userId: string): Promise<void> {
  const [m] = await db.select({ userId: membership.userId }).from(membership).where(and(eq(membership.teamId, teamId), eq(membership.userId, userId)));
  if (!m) throw new TeamError("MEMBER_NOT_FOUND");
}

export async function setMemberAttributes(
  db: Database,
  actor: TeamActor,
  teamId: string,
  userId: string,
  values: MemberValues,
): Promise<void> {
  await requireTeamFor(db, actor, teamId, "manage");
  await db.transaction(async (tx) => {
    // The team's lock first: the member can't leave between this check and the copy they may be given.
    const assign = await beforeAttributesChange(tx, teamId);
    await requireMember(tx, teamId, userId);
    validateValues(await loadCatalog(tx, teamId), values);
    await replaceValues(tx, teamId, userId, values);
    // "Every team member who matches the filter gets a copy": also one who comes to match now.
    await assign();
  });
}

export async function exportAttributesCsv(
  db: Database,
  actor: TeamActor,
  teamId: string,
): Promise<{ filename: string; csv: string }> {
  await requireTeamFor(db, actor, teamId, "manage");
  const [attributes, members, [t]] = await Promise.all([
    viewsOf(db, teamId),
    membersWithValues(db, teamId),
    db.select({ slug: team.slug }).from(team).where(eq(team.id, teamId)),
  ]);
  return { filename: `attributes-${t?.slug ?? "team"}.csv`, csv: attributesToCsv(attributes, members) };
}

export async function importAttributesCsv(
  db: Database,
  actor: TeamActor,
  teamId: string,
  csv: string,
): Promise<{ updated: number; failed: { line: number; message: string }[] }> {
  await requireTeamFor(db, actor, teamId, "manage");
  const attributes = await viewsOf(db, teamId);
  const parsed = parseAttributesCsv(csv, attributes);
  const failed = [...parsed.errors];

  let updated = 0;
  await db.transaction(async (tx) => {
    const assign = await beforeAttributesChange(tx, teamId);
    // Read under the team's lock: someone removed meanwhile is "not a member", never a failed import.
    const members = await tx
      .select({ userId: membership.userId, email: user.email })
      .from(membership)
      .innerJoin(user, eq(user.id, membership.userId))
      .where(eq(membership.teamId, teamId));
    const byEmail = new Map(members.map((m) => [m.email.toLowerCase(), m.userId]));
    const catalog = await loadCatalog(tx, teamId);
    for (const row of parsed.rows) {
      const userId = byEmail.get(row.email);
      if (!userId) {
        failed.push({ line: row.line, message: "Not a member of this team" });
        continue;
      }
      try {
        validateValues(catalog, row.values);
      } catch (error) {
        if (!(error instanceof AttributeError)) throw error;
        failed.push({ line: row.line, message: "Invalid value." });
        continue;
      }
      await replaceValues(tx, teamId, userId, row.values, [...new Set([...row.values.map((v) => v.attributeId), ...row.cleared])]);
      updated++;
    }
    if (updated) await assign();
  });
  return { updated, failed: failed.sort((a, b) => a.line - b.line) };
}
