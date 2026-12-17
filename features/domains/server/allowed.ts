import { normalizeHost } from "@/lib/tenant/domains";

/**
 * The reverse proxy's on-demand TLS check (ADR-0023, Stage 7): before it asks a certificate
 * authority for a certificate for a host it has never seen, the proxy (Caddy's `on_demand_tls ask`)
 * asks MeetPad whether the host is one of its own. 200 means yes: the host people sign up on
 * (SELF_SERVE_URL), a subdomain of the server's organizations, or a custom domain that is verified, of an organization that is active. Anything
 * else is 404, so nobody gets certificates issued for names MeetPad doesn't serve.
 *
 * It is cheap: the answer comes from the process's domain directory (cached a minute for a known
 * host, a few seconds for an unknown one), and a fixed window caps the questions per client, so a
 * flood of made-up names through the proxy costs little.
 */

export type AllowedDeps = {
  /** The organization a host serves (custom domains once verified), or null. */
  organizationFor: (host: string) => Promise<string | null>;
  isServing: (organizationId: string) => Promise<boolean>;
  /** The host where people sign an organization up (ADR-0024); it serves no organization. */
  frontDoor?: string | null;
};

/** Whether `domain` (the proxy's `?domain=`) may get a certificate. */
export async function isAllowedDomain(domain: string | null, deps: AllowedDeps): Promise<boolean> {
  if (!domain || domain.length > 253) return false;
  const host = normalizeHost(domain);
  // Exactly a host name: no port, no trailing dot, no upper case the proxy wouldn't send anyway.
  if (!host || host !== domain.trim().toLowerCase()) return false;
  if (host === deps.frontDoor) return true;
  const organizationId = await deps.organizationFor(host);
  return organizationId !== null && (await deps.isServing(organizationId));
}

/** Questions per client address in a window; a proxy asks once per new host, then caches. */
export const ALLOWED_LIMIT = { windowMs: 60_000, max: 300 };

/** A small in-process fixed-window limiter (one per process; the proxy usually asks one replica). */
export class WindowLimiter {
  private readonly buckets = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit: { windowMs: number; max: number },
    private readonly maxKeys = 10_000,
  ) {}

  /** Counts one question from `key`; true when it is over the limit. */
  hit(key: string, now = Date.now()): boolean {
    const bucket = this.buckets.get(key);
    if (!bucket || now - bucket.start >= this.limit.windowMs) {
      if (this.buckets.size >= this.maxKeys) this.buckets.clear();
      this.buckets.set(key, { start: now, count: 1 });
      return false;
    }
    bucket.count += 1;
    return bucket.count > this.limit.max;
  }
}
