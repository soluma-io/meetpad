import { eq } from "drizzle-orm";
import type { Database, DbOrTx } from "@/db/client";
import { hostedAccount, type HostedAccountRow } from "@/db/schema";
import { currentOrganization, isMultiTenant } from "@/db/tenant";
import { getEnv, type Env } from "@/lib/env";
import { TtlCache } from "@/lib/ttl-cache";
import { hostedState, type HostedState, type HostedTerms } from "../state";

/**
 * A self-serve organization's account (ADR-0024). Read as the organization itself, or on the
 * owner's connection with the organization named. Null for every other organization, and always on
 * a server without self-serve, which is never even asked.
 */

/** The terms `hostedState` judges by. */
export const hostedTerms = (env: Pick<Env, "selfServe" | "billing">): HostedTerms => ({
  retentionDays: env.selfServe?.retentionDays ?? 0,
  billing: Boolean(env.billing?.stripe),
});

export async function loadHostedAccount(db: DbOrTx, organizationId?: string): Promise<HostedAccountRow | null> {
  if (!isMultiTenant() || !getEnv().selfServe) return null;
  const id = organizationId ?? (await currentOrganization());
  if (!id) return null;
  const [row] = await db.select().from(hostedAccount).where(eq(hostedAccount.organizationId, id));
  return row ?? null;
}

/** Where the current organization stands, or null when it did not sign itself up. */
export async function currentHostedState(db: DbOrTx, now = Date.now()): Promise<{ account: HostedAccountRow; state: HostedState } | null> {
  const account = await loadHostedAccount(db);
  return account && { account, state: hostedState(account, hostedTerms(getEnv()), now) };
}

const PAUSE_TTL_MS = 15_000;
const globalForHosted = globalThis as unknown as { __meetpadHosted?: TtlCache<HostedAccountRow | null> };
const accounts = (globalForHosted.__meetpadHosted ??= new TtlCache<HostedAccountRow | null>(PAUSE_TTL_MS, 10_000));

/**
 * Whether the current organization takes no new bookings: its trial or plan is over. Asked on
 * every public page, so the row is cached for 15 seconds; the state itself is judged each time.
 */
export async function bookingPaused(db: Database, now = Date.now()): Promise<boolean> {
  if (!isMultiTenant() || !getEnv().selfServe) return false;
  const id = await currentOrganization();
  if (!id) return false;
  const account = await accounts.get(id, () => loadHostedAccount(db, id));
  return account !== null && hostedState(account, hostedTerms(getEnv()), now).kind === "paused";
}

/** After a change to its row: this process reads it again at once, the others within 15 seconds. */
export const forgetHosted = (organizationId: string): void => accounts.forget(organizationId);

/** Test helper. */
export const clearHostedCache = (): void => accounts.clear();
