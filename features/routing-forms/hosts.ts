import { eq } from "drizzle-orm";
import { allQueries } from "@/db/all-queries";
import type { DbOrTx } from "@/db/client";
import { eventTypeHost } from "@/db/schema";
import type { AttributeFilter } from "@/db/schema/attributes";
import type { RouteHostFilter, RoutingAnswers, RoutingRule } from "@/db/schema/routing";
import { type AttributeCatalog, filterMatches, type MemberAttributes, resolveOptions, weightFor } from "@/features/attributes/match";
import { loadCatalog, loadMemberAttributes } from "@/features/attributes/server/service";

/** Attribute routing (RTE-007, ADR-0015): which hosts of a team event type a route leaves. */

export type RoutedHost = { userId: string; weight: number | null };
export type RoutedHosts = { hosts: RoutedHost[]; usedFallback: boolean; queueKey: string | null };

/**
 * Pure. Applies the route's `filter` to the hosts' attributes and the form answers (a host with
 * no attribute values counts as an empty member); when that leaves nobody, applies `fallback`.
 * With `weightAttributeId` each host carries its weight on that attribute, for the options the
 * answer resolved to, and the result names the virtual queue (route plus attribute value).
 */
export function routeHosts(input: {
  formId: string;
  ruleId: string;
  filter: RouteHostFilter;
  hosts: { userId: string }[];
  members: Map<string, MemberAttributes>;
  catalog: AttributeCatalog;
  answers: RoutingAnswers;
}): RoutedHosts {
  const none: MemberAttributes = new Map();
  const apply = (filter: AttributeFilter) => input.hosts.filter((h) => filterMatches(filter, input.members.get(h.userId) ?? none, input.catalog, input.answers));
  let applied = input.filter.filter;
  let matched = apply(applied);
  let usedFallback = false;
  if (matched.length === 0 && input.filter.fallback) {
    applied = input.filter.fallback;
    matched = apply(applied);
    usedFallback = true;
  }
  const attributeId = input.filter.weightAttributeId;
  if (!attributeId) return { hosts: matched.map((h) => ({ userId: h.userId, weight: null })), usedFallback, queueKey: null };

  const named = applied.conditions.filter((c) => c.attributeId === attributeId);
  const resolved = new Set<string>();
  if (named.length === 0) for (const id of input.catalog.get(attributeId)?.options.keys() ?? []) resolved.add(id);
  else for (const c of named) for (const id of resolveOptions(c, input.catalog, input.answers)) resolved.add(id);
  const hosts = matched.map((h): RoutedHost => ({ userId: h.userId, weight: weightFor(input.members.get(h.userId) ?? none, attributeId, resolved) }));
  const base = `${input.formId}:${input.ruleId}`;
  return { hosts, usedFallback, queueKey: named.length > 0 && resolved.size === 1 ? `${base}:${[...resolved][0]}` : base };
}

/** I/O: the event type's host rows and their attributes, then `routeHosts`. */
export async function loadRoutedHosts(
  db: DbOrTx,
  form: { id: string; teamId: string | null },
  rule: Pick<RoutingRule, "id" | "action" | "hostFilter">,
  answers: RoutingAnswers,
): Promise<RoutedHosts | null> {
  if (!form.teamId || !rule.hostFilter || rule.action.kind !== "event_type") return null;
  const hosts = await db.select({ userId: eventTypeHost.userId }).from(eventTypeHost).where(eq(eventTypeHost.eventTypeId, rule.action.eventTypeId));
  const teamId = form.teamId;
  const [catalog, members] = await allQueries(db, [
    () => loadCatalog(db, teamId),
    () => loadMemberAttributes(db, teamId, hosts.map((h) => h.userId)),
  ]);
  return routeHosts({ formId: form.id, ruleId: rule.id, filter: rule.hostFilter, hosts, members, catalog, answers });
}
