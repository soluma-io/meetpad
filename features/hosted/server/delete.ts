import { eq, sql } from "drizzle-orm";
import type { Database, Tx } from "@/db/client";
import { hostedAccount, organization } from "@/db/schema";
import { DEFAULT_ORGANIZATION_ID } from "@/db/schema/organization";
import { JOB_ORGANIZATION } from "@/lib/jobs/enqueue";
import { errorSummary, logger } from "@/lib/logger";
import type { HostedTerms } from "../state";
import { forgetHosted } from "./account";
import { deletionDue, lockHostedAccount } from "./lifecycle";

/**
 * Deletes a self-serve organization that never paid, or stopped paying, once its data has been kept
 * as long as promised (ADR-0024). This can't be undone, so every reason to keep it is checked here,
 * whatever the caller checked: `default` and an organization without a `hosted_account` row are
 * never deleted, nor is one that is suspended, pays, is not paused long enough, or heard about it
 * less than two days ago.
 */

/** Whether a customer has a subscription Stripe still collects for, or a Checkout that can still be paid, asked from Stripe itself. Throws when Stripe can't be asked. */
export type HasLiveSubscription = (customerId: string) => Promise<boolean>;

export type DeleteDeps = {
  terms: HostedTerms;
  hasLiveSubscription: HasLiveSubscription;
  now?: () => number;
};

/** Deletes the jobs queued for the organization, so none runs (or mails anyone) after it is gone. */
async function deleteJobs(tx: Tx, organizationId: string): Promise<void> {
  const { rows } = await tx.execute<{ there: boolean }>(sql`SELECT to_regclass('pgboss.job') IS NOT NULL AS there`);
  if (rows[0].there) await tx.execute(sql`DELETE FROM pgboss.job WHERE data->>${JOB_ORGANIZATION} = ${organizationId}`);
}

/** Stripe's answer wins over the row: a webhook may have been lost. An organization is kept when Stripe can't say. */
async function paysAccordingToStripe(organizationId: string, customerId: string, deps: DeleteDeps): Promise<boolean> {
  try {
    if (!(await deps.hasLiveSubscription(customerId))) return false;
    logger.warn("hosted.deletion_kept_subscribed", { organizationId });
  } catch (error) {
    logger.warn("hosted.deletion_kept_unknown", { organizationId, ...errorSummary(error) });
  }
  return true;
}

/**
 * Deletes the organization with every row it has, its audit log and its queued jobs, or keeps it.
 * `ownerDb` connects as the owner: the app role may neither delete an organization nor touch the
 * audit log. Stripe is asked before the transaction, so no lock waits for it; the transaction then
 * judges the locked row again, and keeps the organization if its customer or Checkout changed.
 */
export async function deleteHostedOrganization(ownerDb: Database, organizationId: string, deps: DeleteDeps): Promise<"deleted" | "kept"> {
  if (organizationId === DEFAULT_ORGANIZATION_ID) return "kept";
  const now = deps.now ?? Date.now;
  const [before] = await ownerDb
    .select({ account: hostedAccount, servedSince: organization.statusChangedAt })
    .from(hostedAccount)
    .innerJoin(organization, eq(organization.id, hostedAccount.organizationId))
    .where(eq(hostedAccount.organizationId, organizationId));
  if (!before || !deletionDue(before.account, deps.terms, now(), before.servedSince)) return "kept";
  const { customerId, checkoutSessionId } = before.account;
  if (customerId && (await paysAccordingToStripe(organizationId, customerId, deps))) return "kept";

  const deleted = await ownerDb.transaction(async (tx) => {
    const locked = await lockHostedAccount(tx, organizationId, { organizationToo: true });
    if (!locked || locked.org.status !== "active") return false;
    const { account, org } = locked;
    if (account.customerId !== customerId || account.checkoutSessionId !== checkoutSessionId) return false;
    if (!deletionDue(account, deps.terms, now(), org.servedSince)) return false;
    await deleteJobs(tx, organizationId);
    // Lets the audit log's rows go with the rest, this organization's only (migration 0048).
    await tx.execute(sql`SELECT set_config('app.audit_delete_organization', ${organizationId}, true)`);
    await tx.delete(organization).where(eq(organization.id, organizationId));
    return true;
  });
  if (!deleted) return "kept";
  forgetHosted(organizationId);
  logger.info("hosted.organization_deleted", { organizationId });
  return "deleted";
}
