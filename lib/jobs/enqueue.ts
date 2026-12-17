import type { Job, PgBoss, SendOptions } from "pg-boss";
import { ownerDatabaseUrl } from "@/db/client";
import { DEFAULT_ORGANIZATION_ID } from "@/db/schema/organization";
import { requireOrganization, runAsTenant } from "@/db/tenant";
import { getEnv } from "@/lib/env";
import { getProducer } from "./boss";
import { QUEUES, type QueueKey, type QueuePayload } from "./queues";

/**
 * Every job carries the organization it was queued for (ADR-0023), next to its validated payload.
 * The worker runs the job as that organization (`asJobOrganization`), so its queries see only that
 * organization's rows, and the jobs it queues in turn carry it too.
 */
export const JOB_ORGANIZATION = "organizationId";

/**
 * Typed enqueue. Payloads are validated before they reach the queue so a bad producer fails at
 * the call site, not later in the worker. Pass `options.db` (pg-boss `fromDrizzle(tx, sql)`) to
 * enqueue inside the caller's transaction. The job gets the current organization (`runAsTenant`,
 * or the request's host); on a server with several organizations, queueing without one fails.
 */
export async function enqueueWith<K extends QueueKey>(
  boss: PgBoss,
  key: K,
  payload: QueuePayload<K>,
  options: SendOptions = {},
): Promise<string | null> {
  const queue = QUEUES[key];
  const data = queue.schema.parse(payload);
  const organizationId = await requireOrganization();
  return boss.send(queue.name, { ...data, [JOB_ORGANIZATION]: organizationId }, options);
}

export async function enqueue<K extends QueueKey>(
  key: K,
  payload: QueuePayload<K>,
  options?: SendOptions,
): Promise<string | null> {
  const boss = await getProducer(ownerDatabaseUrl(getEnv()));
  return enqueueWith(boss, key, payload, options);
}

/** Queues the sign-up host's own mail (ADR-0024), which belongs to no organization and so carries none. */
export async function enqueueSignupEmail(payload: QueuePayload<"signupEmail">): Promise<void> {
  const boss = await getProducer(ownerDatabaseUrl(getEnv()));
  await boss.send(QUEUES.signupEmail.name, QUEUES.signupEmail.schema.parse(payload));
}

/**
 * The organization a job was queued for. Jobs queued before organizations existed (an upgrade
 * with jobs still waiting, such as reminders days ahead) carry none: they all belong to `default`.
 */
export function jobOrganization(job: Pick<Job<unknown>, "data">): string {
  const value = (job.data as Record<string, unknown> | null | undefined)?.[JOB_ORGANIZATION];
  return typeof value === "string" && value ? value : DEFAULT_ORGANIZATION_ID;
}

/** A job's own payload, without the organization `enqueueWith` added (for strict schemas). */
export function withoutOrganization(data: unknown): unknown {
  if (!data || typeof data !== "object") return data;
  const { [JOB_ORGANIZATION]: _organization, ...rest } = data as Record<string, unknown>;
  return rest;
}

/**
 * Wraps a pg-boss handler so it runs as its jobs' organization. Every queue takes one job at a
 * time (batchSize 1); a batch that mixes organizations is refused rather than run as one of them.
 */
export function asJobOrganization<J extends Pick<Job<unknown>, "data">, R>(handler: (jobs: J[]) => Promise<R>): (jobs: J[]) => Promise<R> {
  return async (jobs) => {
    const organizations = new Set(jobs.map(jobOrganization));
    if (organizations.size > 1) throw new Error("A job batch mixes organizations; queues run one job at a time");
    const [organizationId = DEFAULT_ORGANIZATION_ID] = organizations;
    return runAsTenant(organizationId, () => handler(jobs));
  };
}
