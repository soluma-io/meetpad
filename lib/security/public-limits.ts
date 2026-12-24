import { getDb } from "@/db/client";
import { currentOrganizationNow } from "@/db/tenant";
import { hitAccountLimit, hitAddressLimit } from "@/lib/auth/lockout";
import { sha256 } from "@/lib/crypto/encryption";
import { getEnv } from "@/lib/env";
import { resolveClientIp } from "./client-ip";

/**
 * Rate limits for unauthenticated booking endpoints (docs/03-architecture/security.md).
 * Counters live in the shared `rate_limit` table (no Redis) and are pruned by the maintenance job.
 */
export const PUBLIC_LIMITS = {
  slots: { windowMs: 60_000, max: 60 },
  hold: { windowMs: 60_000, max: 30 },
  book: { windowMs: 60_000, max: 10 },
  bookPerEmail: { windowMs: 60 * 60_000, max: 10 },
  /** Emails to an address listed as a guest; separate so nobody can burn someone's own quota. */
  bookAsGuest: { windowMs: 60 * 60_000, max: 10 },
  cancel: { windowMs: 60_000, max: 10 },
  routing: { windowMs: 60_000, max: 20 },
  /** Per routing form, across all clients: caps how fast anyone can fill a form's responses. */
  routingForm: { windowMs: 60 * 60_000, max: 500 },
  /** API-013: starting an app connection, and the app's polls (one every 2 s is plenty). */
  /** EVT-022: booker email codes, per address and per client. */
  bookerCode: { windowMs: 3_600_000, max: 5 },
  bookerCodeIp: { windowMs: 3_600_000, max: 20 },
  connect: { windowMs: 60_000, max: 10 },
  /**
   * ADR-0024, the sign-up host: emails per address and per client, code tries and new
   * organizations per client, and the address check while typing. Counted for the whole server.
   */
  signupEmail: { windowMs: 60 * 60_000, max: 5 },
  signupClient: { windowMs: 60 * 60_000, max: 20 },
  signupCode: { windowMs: 15 * 60_000, max: 30 },
  signupCreate: { windowMs: 60 * 60_000, max: 10 },
  signupSlug: { windowMs: 60_000, max: 60 },
  connectPoll: { windowMs: 60_000, max: 60 },
  /**
   * BKG-017: the times "+ Booking" asks for, per signed-in person. The sheet asks once for each type, duration and
   * week or month shown: twice a second for a whole minute is more than anyone clicks.
   */
  hostSlots: { windowMs: 60_000, max: 120 },
} as const;

export type PublicLimit = keyof typeof PUBLIC_LIMITS;

/**
 * A client address's allowance across every organization of the server, as a multiple of one
 * organization's (ADR-0023). Each organization counts its own hits; this server-wide count stops a
 * client from multiplying its allowance over many organizations' hosts. With one organization the
 * per-organization limit is always reached first, so nothing changes there.
 */
export const SERVER_WIDE_FACTOR = 4;

/**
 * Client IP: the right-most X-Forwarded-For hop that is not one of our trusted proxies, the same
 * resolution Better Auth uses, so a client can't choose its own apparent address.
 */
export function clientIp(headers: Headers): string {
  // Every hop trusted (e.g. a local Docker network): key on the nearest hop rather than one
  // shared "unknown" bucket that any single client could exhaust for everyone.
  if (!headers.has("x-forwarded-for")) return "unknown";
  return resolveClientIp(headers, getEnv().TRUSTED_PROXIES) ?? "unknown";
}

const localBuckets = new Map<string, { windowStart: number; count: number }>();
const LOCAL_BUCKET_LIMIT = 50_000;

/**
 * In-process fixed-window limiter for the read-only slot endpoint: no database write on the
 * hottest path (NFR-001). With several replicas the effective limit is per replica, which is
 * fine for reads; everything that writes uses the shared database limiter below.
 */
function hitLocal(key: string, windowMs: number, max: number, now: number): boolean {
  const bucket = localBuckets.get(key);
  if (!bucket || now - bucket.windowStart >= windowMs) {
    if (localBuckets.size >= LOCAL_BUCKET_LIMIT) localBuckets.clear();
    localBuckets.set(key, { windowStart: now, count: 1 });
    return false;
  }
  bucket.count += 1;
  return bucket.count > max;
}

/**
 * In-process limit for `subject` (a client address) on `kind`: per organization, and across the
 * server's organizations at SERVER_WIDE_FACTOR times that.
 */
export function overLocalLimit(kind: PublicLimit, subject: string, now = Date.now()): boolean {
  const { windowMs, max } = PUBLIC_LIMITS[kind];
  const key = `${kind}:${subject.toLowerCase()}`;
  const own = hitLocal(`${currentOrganizationNow() ?? ""}\u0000${key}`, windowMs, max, now);
  const serverWide = hitLocal(`*\u0000${key}`, windowMs, max * SERVER_WIDE_FACTOR, now);
  return own || serverWide;
}

/**
 * Counts one hit and returns true when `subject` is over the limit for `kind`. The counter belongs
 * to the current organization (`rate_limit` is under row-level security).
 */
export async function overLimit(kind: PublicLimit, subject: string): Promise<boolean> {
  return hitAccountLimit(getDb(), { key: `pub:${kind}:${subject.toLowerCase()}`, ...PUBLIC_LIMITS[kind] });
}

/**
 * `overLimit` for a client address: counted in the current organization and, as abuse protection,
 * across every organization on the server (SERVER_WIDE_FACTOR times the allowance). The server-wide
 * counter keeps only a hash of the address.
 */
export async function overAddressLimit(kind: PublicLimit, address: string): Promise<boolean> {
  const { windowMs, max } = PUBLIC_LIMITS[kind];
  const own = await overLimit(kind, address);
  const serverWide = await hitAddressLimit(getDb(), { key: `pub:${kind}:${sha256(address.toLowerCase())}`, windowMs, max: max * SERVER_WIDE_FACTOR });
  return own || serverWide;
}

/**
 * A limit on the sign-up host (ADR-0024), which has no organization to count for: one counter for
 * the server, keyed by a hash of the address or client.
 */
export async function overServerLimit(kind: PublicLimit, subject: string): Promise<boolean> {
  return hitAddressLimit(getDb(), { key: `pub:${kind}:${sha256(subject.toLowerCase())}`, ...PUBLIC_LIMITS[kind] });
}
