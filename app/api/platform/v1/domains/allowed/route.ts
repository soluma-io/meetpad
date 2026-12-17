import { ALLOWED_LIMIT, isAllowedDomain, WindowLimiter } from "@/features/domains/server/allowed";
import { clientIp } from "@/lib/security/public-limits";
import { domainDirectory } from "@/lib/tenant/domains";
import { selfServe } from "@/lib/tenant/front-door";
import { isMultiTenant } from "@/lib/tenant/mode";

export const dynamic = "force-dynamic";

const limiter = new WindowLimiter(ALLOWED_LIMIT);

const answer = (status: number, text: string, extra: Record<string, string> = {}) =>
  new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...extra } });

/**
 * GET /api/platform/v1/domains/allowed?domain={host} (ADR-0023, Stage 7): the reverse proxy's
 * on-demand TLS `ask`. 200 for a host this server serves (an organization's subdomain, or its
 * verified custom domain, while the organization is active); 404 for any other; 429 when one client
 * that came through the proxy asks too often (the proxy's own questions are never limited). No
 * token: the proxy can't send one, and the answer only says what DNS and the certificate logs
 * already show. Like the rest of the platform API, it exists only with
 * MULTI_TENANT, and only on a host that serves no organization (the proxy calls the app directly).
 */
export async function GET(request: Request) {
  if (!isMultiTenant()) return answer(404, "Not found");
  // Only questions with a client address count: the proxy's own `ask` (no X-Forwarded-For) is never
  // refused, or a flood of made-up names in TLS handshakes would deny certificates to real hosts.
  // Those questions cost one cached directory lookup each.
  const client = request.headers.has("x-forwarded-for") ? clientIp(request.headers) : "unknown";
  if (client !== "unknown" && limiter.hit(client)) return answer(429, "Too many requests", { "retry-after": "60" });
  const domain = new URL(request.url).searchParams.get("domain");
  const directory = domainDirectory();
  const allowed = await isAllowedDomain(domain, {
    organizationFor: (host) => directory.organizationFor(host),
    isServing: (organizationId) => directory.isServing(organizationId),
    frontDoor: selfServe()?.host,
  });
  return allowed ? answer(200, "OK") : answer(404, "Not found");
}
