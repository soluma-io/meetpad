import type { HostedAccountRow } from "@/db/schema/hosted";

export const DAY_MS = 24 * 60 * 60_000;

/**
 * Where a self-serve organization stands (ADR-0024). Computed from its row each time, never stored,
 * so the pause, the banner, the emails and the deletion can't disagree.
 * - `active`: a subscription pays for it (or billing is off and nothing ever ends);
 * - `trial`: `daysLeft` is rounded up, so the last day reads 1;
 * - `paused`: booking pages stop; `deleteAt` is null when data is kept for good. The days its data
 *   is kept count from the email about the pause, not from the pause: after billing was switched on
 *   late, or no worker ran, the whole time is still ahead.
 */
export type HostedState =
  | { kind: "active" }
  | { kind: "trial"; endsAt: number; daysLeft: number }
  | { kind: "paused"; since: number; deleteAt: number | null };

export type HostedTerms = {
  /** Days from the pause to the deletion; 0 keeps the data. */
  retentionDays: number;
  /** Whether a subscription can be bought here. Without it nobody is paused for not paying. */
  billing: boolean;
};

/** Stripe still collects for these; `past_due` is a failed payment Stripe is trying again. */
const PAYING = new Set(["active", "trialing", "past_due"]);

export const isPaying = (status: string | null): boolean => status !== null && PAYING.has(status);

export function hostedState(
  account: Pick<HostedAccountRow, "trialEndsAt" | "subscriptionStatus" | "endedAt" | "pausedNoticeAt">,
  terms: HostedTerms,
  now: number,
): HostedState {
  if (isPaying(account.subscriptionStatus)) return { kind: "active" };
  const trialEnd = account.trialEndsAt.getTime();
  if (now < trialEnd) return { kind: "trial", endsAt: trialEnd, daysLeft: Math.ceil((trialEnd - now) / DAY_MS) };
  if (!terms.billing) return { kind: "active" };
  const since = Math.max(trialEnd, account.endedAt?.getTime() ?? 0);
  const told = Math.max(since, account.pausedNoticeAt?.getTime() ?? now);
  return { kind: "paused", since, deleteAt: terms.retentionDays > 0 ? told + terms.retentionDays * DAY_MS : null };
}
