/**
 * Every action the audit log records (ADM-010, ADR-0017). Add a name here before writing it, so
 * the viewer's filter and the translations know it.
 */
export const AUDIT_ACTIONS = [
  "auth.sign_in",
  "auth.sign_in_failed",
  "auth.sign_out",
  "auth.two_factor_enabled",
  "auth.two_factor_disabled",
  "auth.two_factor_reset",
  "user.role_changed",
  "user.disabled",
  "user.enabled",
  "user.deleted",
  "user.invited",
  "user.invitation_renewed",
  "user.invitation_revoked",
  "user.invitation_accepted",
  "team.created",
  "team.updated",
  "team.deleted",
  "team.member_added",
  "team.member_removed",
  "team.member_left",
  "team.manager_changed",
  "team.invite_link_created",
  "team.invite_link_revoked",
  "app.created",
  "app.rotated",
  "app.revoked",
  "app.updated",
  "webhook.created",
  "webhook.updated",
  "webhook.deleted",
  "instance.settings_changed",
  "booking.reassigned",
  "ooo.created_by_admin",
  "ooo.updated_by_admin",
  "ooo.deleted_by_admin",
  "blocklist.added",
  "blocklist.removed",
  "booking.blocked",
  "impersonation.consent_changed",
  "impersonation.started",
  "impersonation.stopped",
  "impersonation.write",
  "sso.provider_added",
  "sso.provider_updated",
  "sso.provider_removed",
  "domain.added",
  "domain.verified",
  "domain.unverified",
  "domain.primary_changed",
  "domain.removed",
  "delegation.added",
  "delegation.updated",
  "delegation.removed",
  "payment.checkout_close_failed",
  "payment.refund_failed",
  "payment.amount_mismatch",
  "payment.reviewed",
  "billing.checkout_opened",
  "billing.started",
  "billing.changed",
  "billing.ended",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** The part before the dot: `auth`, `user`, `team`, … The viewer filters by it. */
export type AuditCategory = AuditAction extends `${infer C}.${string}` ? C : never;

export const categoryOf = (action: string): string => action.split(".")[0] ?? action;

/** Every category, in the order of AUDIT_ACTIONS. */
export const AUDIT_CATEGORIES = [...new Set(AUDIT_ACTIONS.map(categoryOf))] as AuditCategory[];

export const isAuditAction = (value: string): value is AuditAction => (AUDIT_ACTIONS as readonly string[]).includes(value);
export const isAuditCategory = (value: string): value is AuditCategory => (AUDIT_CATEGORIES as readonly string[]).includes(value);
