import { and, count, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import type { Database, Tx } from "@/db/client";
import { account, session, user } from "@/db/schema";
import { recordAudit } from "@/features/audit/server/record";
import { ADMIN_ROLE_LOCK } from "@/lib/auth/admin";
import { OIDC_PROVIDER_ID } from "@/lib/auth/oidc";
import { assertSeatAvailable, EntitlementError } from "@/lib/entitlements";

/**
 * Soluma (AUTH-007): the identity provider's accounts hook turns an account off or on by the
 * provider's subject (`sub`, the OIDC account row's accountId), the only key the provider and
 * this app share. Off: disabledAt set and every session deleted at once, as an admin's "disable"
 * does (features/admin-users/server/service.ts); apps stop acting for a disabled account
 * (lib/api/auth.ts). On: disabledAt cleared; the person signs in again. The last active admin is
 * never turned off, and on a server with several organizations an account is not turned on when
 * its organization's plan has no free seat (lib/entitlements.ts).
 */
export type SubjectResult =
  | { ok: true; found: number; changed: number; sessionsEnded: number }
  | { ok: false; reason: "LAST_ADMIN" | "SEAT_LIMIT" };

/** ADM-010: each account the provider turned off or on, by the system (no person acted here). */
async function recordChanges(tx: Tx, changed: { id: string; email: string }[], disabled: boolean): Promise<void> {
  for (const row of changed) {
    await recordAudit(tx, {
      action: disabled ? "user.disabled" : "user.enabled",
      actor: null,
      target: { type: "user", id: row.id, label: row.email },
      data: { via: "identity_provider" },
    });
  }
}

export async function setDisabledBySubject(db: Database, sub: string, disabled: boolean, now = new Date()): Promise<SubjectResult> {
  return db.transaction(async (tx) => {
    // The lock every change to who administers takes: the count of other administrators below holds.
    await tx.execute(ADMIN_ROLE_LOCK);
    const owners = await tx
      .select({ id: user.id, role: user.role, disabledAt: user.disabledAt })
      .from(account)
      .innerJoin(user, eq(user.id, account.userId))
      .where(and(eq(account.providerId, OIDC_PROVIDER_ID), eq(account.accountId, sub)))
      .for("update", { of: user });
    const ids = [...new Set(owners.map((o) => o.id))];
    if (!ids.length) return { ok: true, found: 0, changed: 0, sessionsEnded: 0 } as const;
    if (!disabled) {
      if (owners.some((o) => o.disabledAt)) {
        try {
          await assertSeatAvailable(tx);
        } catch (error) {
          if (error instanceof EntitlementError) return { ok: false, reason: "SEAT_LIMIT" } as const;
          throw error;
        }
      }
      const changed = await tx.update(user).set({ disabledAt: null }).where(and(inArray(user.id, ids), isNotNull(user.disabledAt))).returning({ id: user.id, email: user.email });
      await recordChanges(tx, changed, false);
      return { ok: true, found: ids.length, changed: changed.length, sessionsEnded: 0 } as const;
    }
    const admins = owners.filter((o) => o.role === "admin" && !o.disabledAt).map((o) => o.id);
    if (admins.length) {
      const [{ others }] = await tx
        .select({ others: count() })
        .from(user)
        .where(and(eq(user.role, "admin"), isNull(user.disabledAt), ...admins.map((id) => ne(user.id, id))));
      if (others === 0) return { ok: false, reason: "LAST_ADMIN" } as const;
    }
    const changed = await tx.update(user).set({ disabledAt: now }).where(and(inArray(user.id, ids), isNull(user.disabledAt))).returning({ id: user.id, email: user.email });
    await recordChanges(tx, changed, true);
    const ended = await tx.delete(session).where(inArray(session.userId, ids)).returning({ id: session.id });
    return { ok: true, found: ids.length, changed: changed.length, sessionsEnded: ended.length } as const;
  });
}
