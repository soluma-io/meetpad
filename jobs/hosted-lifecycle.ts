import type { Database } from "@/db/client";
import { deleteHostedOrganization, type HasLiveSubscription } from "@/features/hosted/server/delete";
import { type LifecycleDeps, recordDerivedSteps, sendDueStages, servedHostedOrganizations } from "@/features/hosted/server/lifecycle";
import { errorSummary, logger } from "@/lib/logger";

export type HostedLifecycleDeps = LifecycleDeps & {
  /** The owner's connection: the cron works across organizations. */
  db: Database;
  /** SELF_SERVE_URL is set and MULTI_TENANT is on: otherwise nobody signed an organization up. */
  enabled: boolean;
  hasLiveSubscription: HasLiveSubscription;
  /** Told after an organization is gone, so this process forgets its hosts. */
  onDeleted?: (organizationId: string) => void;
};

/**
 * Cron, every hour (ADR-0024): for each self-serve organization, sends the emails that are due,
 * records the steps of the funnel its rows show, and deletes it when its time is up. Each one is
 * handled on its own, so one that fails is logged and the others still get theirs; the next run
 * tries it again.
 */
export function createHostedLifecycleHandler(deps: HostedLifecycleDeps) {
  return async (): Promise<void> => {
    if (!deps.enabled) return;
    for (const organizationId of await servedHostedOrganizations(deps.db)) {
      try {
        const stages = await sendDueStages(deps.db, organizationId, deps);
        if (stages.length > 0) logger.info("hosted.lifecycle_sent", { organizationId, stages });
        await recordDerivedSteps(deps.db, organizationId);
        if ((await deleteHostedOrganization(deps.db, organizationId, deps)) === "deleted") deps.onDeleted?.(organizationId);
      } catch (error) {
        logger.error("hosted.lifecycle_failed", { organizationId, ...errorSummary(error) });
      }
    }
  };
}
