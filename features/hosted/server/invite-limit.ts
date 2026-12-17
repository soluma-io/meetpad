import type { Database } from "@/db/client";
import { hitAccountLimit, hitAddressLimit } from "@/lib/auth/lockout";
import { sha256 } from "@/lib/crypto/encryption";
import { isPaying } from "../state";
import { loadHostedAccount } from "./account";

/**
 * Anyone can start an organization, so its invitations are mail to strangers from this server's
 * sender until somebody pays for it (ADR-0024). Addresses a day: for one organization, and for one
 * address from all such organizations together.
 */
const DAY = 24 * 60 * 60_000;
export const TRIAL_INVITES = { windowMs: DAY, max: 50 };
export const TRIAL_INVITES_PER_ADDRESS = { windowMs: DAY, max: 3 };

/**
 * Counts one invitation to each address, and returns true when one of them is too many. Asked
 * before anything is saved or sent, on every way to invite. Never for an organization that pays or
 * did not sign itself up.
 */
export async function overTrialInvites(db: Database, emails: string[], now = new Date()): Promise<boolean> {
  const account = await loadHostedAccount(db);
  if (!account || isPaying(account.subscriptionStatus)) return false;
  for (const email of new Set(emails.map((address) => address.toLowerCase()))) {
    if (await hitAccountLimit(db, { key: "hosted-invites", ...TRIAL_INVITES, now })) return true;
    if (await hitAddressLimit(db, { key: `hosted-invite:${sha256(email)}`, ...TRIAL_INVITES_PER_ADDRESS, now })) return true;
  }
  return false;
}
