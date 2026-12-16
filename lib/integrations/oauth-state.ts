import { z } from "zod";
import { ORGANIZATION_ID_PATTERN } from "@/db/schema/organization";
import type { Cipher } from "@/lib/crypto/encryption";

/**
 * OAuth "connect" state kept in an encrypted, short-lived cookie (docs/03-architecture/integrations.md):
 * binds the redirect to the signed-in user, the provider and the PKCE verifier (CSRF + code
 * injection protection).
 */

export const OAUTH_COOKIE = "meetpad_oauth";
export const OAUTH_STATE_TTL_MS = 10 * 60_000;
const AAD = "meetpad:oauth-state";

const stateSchema = z.object({
  state: z.string().min(16),
  verifier: z.string().min(43),
  provider: z.string(),
  userId: z.string(),
  expiresAt: z.number(),
});
export type OAuthState = z.infer<typeof stateSchema>;

/** The raw state cookie in a `Cookie` header. */
export function oauthCookieFrom(header: string | null): string | undefined {
  const pair = header?.split(/;\s*/).find((c) => c.startsWith(`${OAUTH_COOKIE}=`));
  return pair?.slice(OAUTH_COOKIE.length + 1);
}

export const sealOAuthState = (cipher: Cipher, value: OAuthState) => cipher.encrypt(JSON.stringify(value), AAD);

const open = (cipher: Cipher, cookie: string): string => cipher.decrypt(cookie, AAD);

export type StateCheck =
  | { ok: true; state: OAuthState }
  | { ok: false; reason: "missing" | "tampered" | "expired" | "mismatch" };

/** Verifies the cookie against the callback's `state`, provider and the current session user. */
export function checkOAuthState(
  cipher: Cipher,
  cookie: string | undefined,
  expected: { state: string | null; provider: string; userId: string | undefined; now: number },
): StateCheck {
  if (!cookie) return { ok: false, reason: "missing" };
  let parsed: OAuthState;
  try {
    parsed = stateSchema.parse(JSON.parse(open(cipher, cookie)));
  } catch {
    return { ok: false, reason: "tampered" };
  }
  if (parsed.expiresAt < expected.now) return { ok: false, reason: "expired" };
  if (!expected.state || parsed.state !== expected.state || parsed.provider !== expected.provider || parsed.userId !== expected.userId) {
    return { ok: false, reason: "mismatch" };
  }
  return { ok: true, state: parsed };
}

/**
 * The `state` parameter sent to the provider (ADR-0023): `{organization}.{sealed}`. The providers
 * know one redirect URI, on the server's own address, while each organization signs in on its own
 * host. The callback reads the organization from the prefix and opens the sealed part with that
 * organization's key (the organization is in the associated data, so a changed prefix doesn't
 * open), then sends the browser back to `origin`, the host the member started on, where the
 * session and the state cookie are.
 */
const RETURN_AAD = "meetpad:oauth-return";

const returnSchema = z.object({
  nonce: z.string().min(16),
  origin: z.string(),
  provider: z.string(),
  exp: z.number(),
  /** Started from the welcome steps: back there, not to Calendars. A fixed choice, never an address. */
  from: z.literal("welcome").optional(),
});
export type OAuthReturn = z.infer<typeof returnSchema>;
export type OpenedReturn = OAuthReturn & { organizationId: string };

export function sealReturnState(cipher: Cipher, organizationId: string, value: OAuthReturn): string {
  return `${organizationId}.${cipher.forOrganization(organizationId).encrypt(JSON.stringify(value), RETURN_AAD)}`;
}

/** The return state sealed by the organization it names, or null (malformed, tampered, expired). */
export function openReturnState(cipher: Cipher, state: string | null, now: number): OpenedReturn | null {
  const dot = state?.indexOf(".") ?? -1;
  if (!state || dot < 0) return null;
  const organizationId = state.slice(0, dot);
  if (!ORGANIZATION_ID_PATTERN.test(organizationId)) return null;
  let parsed: OAuthReturn;
  try {
    parsed = returnSchema.parse(JSON.parse(cipher.forOrganization(organizationId).decrypt(state.slice(dot + 1), RETURN_AAD)));
  } catch {
    return null;
  }
  return parsed.exp < now ? null : { organizationId, ...parsed };
}
