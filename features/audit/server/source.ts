import type { TeamActor } from "@/features/teams/server/access";
import { resolveClientIp } from "@/lib/security/client-ip";
import { type AuditActor, actorLabel } from "./record";

/**
 * Who did something and from where (ADM-010, ADR-0017): what every audit write site passes on. A
 * server action builds one with `requestAuditSource` (request.ts); a service that can also be
 * reached without a request (the API, a job) records the bare actor id.
 */
export type AuditSource = {
  actor: AuditActor | null;
  ip?: string | null;
  userAgent?: string | null;
  /** The change came through an installed app acting for the actor (API-013). */
  viaApp?: boolean;
};

type Person = { id: string; name?: string | null; email?: string | null };

const USER_AGENT_MAX = 500;

/** The actor snapshot of a signed-in person: their id and `Name <email>`. */
export const auditActorOf = (user: Person, impersonatorId: string | null = null): AuditActor => ({
  id: user.id,
  label: actorLabel(user),
  impersonatorId,
});

/** A source from a person and the request's headers (client address per TRUSTED_PROXIES). */
export function auditSourceOf(
  user: Person,
  headers: Headers | null | undefined,
  trustedProxies: readonly string[],
  impersonatorId: string | null = null,
): AuditSource {
  return {
    actor: auditActorOf(user, impersonatorId),
    ip: resolveClientIp(headers, trustedProxies),
    userAgent: headers?.get("user-agent")?.slice(0, USER_AGENT_MAX) ?? null,
  };
}

/** The actor, address and user agent fields of `recordAudit`'s input. */
export const sourceFields = (source: AuditSource | null | undefined) => ({
  actor: source?.actor ?? null,
  ip: source?.ip ?? null,
  userAgent: source?.userAgent ?? null,
});

/** The operator's command line (`cli`): no person, the user agent "cli". */
export const CLI_AUDIT_SOURCE: AuditSource = { actor: null, ip: null, userAgent: "cli" };

/** A team or webhook service's source: the one the action attached, else the bare actor id. */
export const teamAuditSource = (actor: TeamActor): AuditSource =>
  actor.source ?? { actor: { id: actor.id }, ip: null, userAgent: null, ...(actor.viaApp && { viaApp: true }) };
