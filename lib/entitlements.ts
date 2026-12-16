import { and, count, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { organization, user } from "@/db/schema";
import { currentOrganization } from "@/db/tenant";
import { isMultiTenant } from "@/lib/tenant/mode";

/**
 * The entitlements seam (ADR-0023, Stage 5). It bills nobody (that is features/billing, ADR-0024, for
 * organizations that signed themselves up): on a hosted server the control
 * plane's plan sets an organization's limits through the platform API, and this module is the one
 * place that reads them. A server with one organization (no MULTI_TENANT) has no limits at all, so
 * self-hosters keep "no team or paid restriction". A limit of null means none.
 *
 * Checked at three points: creating an account (seats), sending an SMS (the daily cap), and adding a
 * custom domain.
 */
export type Entitlements = {
  seatLimit: number | null;
  smsDailyLimit: number | null;
  customDomains: boolean;
};

export const NO_LIMITS: Readonly<Entitlements> = Object.freeze({ seatLimit: null, smsDailyLimit: null, customDomains: true });

export type Entitlement = "seats" | "custom_domains";

/** A limit of the organization's plan stops the action. */
export class EntitlementError extends Error {
  constructor(
    readonly entitlement: Entitlement,
    message: string,
  ) {
    super(message);
    this.name = "EntitlementError";
  }
}

async function organizationOf(organizationId: string | undefined): Promise<string> {
  const id = organizationId ?? (await currentOrganization());
  if (!id) throw new Error("No organization for this work");
  return id;
}

/**
 * The organization's limits: `organizationId`, else the current organization. `db` must see that
 * organization's row: the owner, or the app role working as that organization.
 */
export async function entitlementsFor(db: DbOrTx, organizationId?: string): Promise<Entitlements> {
  if (!isMultiTenant()) return NO_LIMITS;
  const id = await organizationOf(organizationId);
  const [row] = await db
    .select({ seatLimit: organization.seatLimit, smsDailyLimit: organization.smsDailyLimit, customDomains: organization.customDomains })
    .from(organization)
    .where(eq(organization.id, id));
  if (!row) throw new Error(`No organization ${id}`);
  return { seatLimit: row.seatLimit, smsDailyLimit: row.smsDailyLimit, customDomains: row.customDomains ?? true };
}

/** Accounts that take a seat: every account of the organization that is not disabled. */
export async function usedSeats(db: DbOrTx, organizationId: string): Promise<number> {
  const [{ value }] = await db
    .select({ value: count() })
    .from(user)
    .where(and(eq(user.organizationId, organizationId), isNull(user.disabledAt)));
  return value;
}

/**
 * Seats: refuses one more account (a new one, or one enabled again) when the plan's seats are all
 * taken. Two sign-ups at the same moment can both pass; the control plane sees the count.
 */
export async function assertSeatAvailable(db: DbOrTx, organizationId?: string): Promise<void> {
  if (!isMultiTenant()) return;
  const id = await organizationOf(organizationId);
  const { seatLimit } = await entitlementsFor(db, id);
  if (seatLimit === null) return;
  if ((await usedSeats(db, id)) >= seatLimit) {
    throw new EntitlementError("seats", "This organization has no free seats. Its administrator can free one or add seats to the plan.");
  }
}

/** SMS: the day's cap for the organization, the server's own cap or the plan's, whichever is lower. */
export function smsDailyCap(serverCap: number, entitlements: Pick<Entitlements, "smsDailyLimit">): number {
  return entitlements.smsDailyLimit === null ? serverCap : Math.min(serverCap, entitlements.smsDailyLimit);
}

/** Custom domains: refused when the organization's plan doesn't include them. */
export async function assertCustomDomainAllowed(db: DbOrTx, organizationId: string): Promise<void> {
  if (!(await entitlementsFor(db, organizationId)).customDomains) {
    throw new EntitlementError("custom_domains", "This organization's plan does not include custom domains.");
  }
}
