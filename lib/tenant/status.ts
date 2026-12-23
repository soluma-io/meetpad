import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { DEFAULT_ORGANIZATION_ID, organization } from "@/db/schema";
import { currentOrganization } from "@/db/tenant";
import { TtlCache } from "@/lib/ttl-cache";
import { SERVING_STATUS } from "./domains";
import { isMultiTenant } from "./mode";

/**
 * Whether an organization serves (ADR-0023, Stage 5): only an `active` one does. A suspended or
 * cancelled organization keeps its data, but its people can't sign in, its pages show a notice and
 * most of its jobs are dropped. A server with one organization never asks: it always serves.
 *
 * `db` must see the organization's row: the owner, or the app role working as that organization.
 * Without an organization (no request, no `runAsTenant`) there is nothing to refuse.
 */
export async function organizationServes(db: DbOrTx, organizationId?: string): Promise<boolean> {
  if (!isMultiTenant()) return true;
  const id = organizationId ?? (await currentOrganization());
  if (!id) return true;
  const [row] = await db.select({ status: organization.status }).from(organization).where(eq(organization.id, id));
  return row?.status === SERVING_STATUS;
}

/**
 * The name of a hosted organization (one of a server's several, ADR-0023) for a page to name it where a server with
 * one organization says "this server". Null on a server with one organization, and for a server's own organization
 * (`default`), which is the server.
 */
export async function hostedOrganizationName(db: DbOrTx): Promise<string | null> {
  if (!isMultiTenant()) return null;
  const id = await currentOrganization();
  if (!id || id === DEFAULT_ORGANIZATION_ID) return null;
  const [row] = await db.select({ name: organization.name }).from(organization).where(eq(organization.id, id));
  return row?.name ?? null;
}

/** The status cache of the job worker: one read per organization every few seconds, not per job. */
export const JOB_STATUS_TTL_MS = 15_000;

export class ServingCache {
  private readonly cache: TtlCache<boolean>;

  constructor(now: () => number = Date.now) {
    this.cache = new TtlCache<boolean>(JOB_STATUS_TTL_MS, 10_000, now);
  }

  /** `organizationId`, else the current one (the job's, inside `asJobOrganization`). */
  async serves(db: DbOrTx, organizationId?: string): Promise<boolean> {
    if (!isMultiTenant()) return true;
    const id = organizationId ?? (await currentOrganization());
    if (!id) return true;
    return this.cache.get(id, () => organizationServes(db, id));
  }

  clear(): void {
    this.cache.clear();
  }
}
