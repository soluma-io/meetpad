import { getAuthStateVerificationIdentifier } from "@better-auth/core/utils/state";
import { google, microsoft } from "better-auth/social-providers";
import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/db/client";
import { verification } from "@/db/schema";
import type { Cipher } from "@/lib/crypto/encryption";
import type { Env } from "@/lib/env";
import type { SelfServe } from "@/lib/env-hosted";
import { randomToken } from "@/lib/ids";
import { signupCipher } from "./mail";

/**
 * Google and Microsoft on the sign-up host (ADR-0024), through the same provider code as an
 * organization's sign-in. They accept one fixed return address for the whole server, the sign-up
 * host's, so the answers to every organization's sign-ins arrive here too and are sent on.
 */

export type ProviderId = "google" | "microsoft";
export const isProvider = (id: string): id is ProviderId => id === "google" || id === "microsoft";

/** A provider that doesn't answer must not hold the page. */
export const PROVIDER_TIMEOUT_MS = 10_000;
const FLOW_TTL_MS = 10 * 60_000;

/** What the browser keeps, sealed, while it is at the provider. */
const flowSchema = z.object({
  provider: z.enum(["google", "microsoft"]),
  state: z.string(),
  verifier: z.string(),
  interval: z.enum(["monthly", "yearly"]),
  locale: z.string(),
  timeZone: z.string().nullable(),
  startedAt: z.number(),
});
export type Flow = z.infer<typeof flowSchema>;

type Deps = { env: Pick<Env, "oauth">; selfServe: SelfServe; cipher: Cipher; now?: number };

export const callbackUrl = (config: SelfServe, provider: ProviderId): string => `${config.url}/api/auth/callback/${provider}`;

function providerOf(id: ProviderId, env: Pick<Env, "oauth">) {
  const app = env.oauth[id];
  if (!app) return null;
  return id === "google" ? google({ ...app, prompt: "select_account" }) : microsoft({ ...app, prompt: "select_account", disableProfilePhoto: true });
}

/** Where to send the browser, and what it keeps meanwhile. Null: this provider isn't set up. */
export async function startProvider(id: ProviderId, input: Pick<Flow, "interval" | "locale" | "timeZone">, deps: Deps): Promise<{ url: string; cookie: string } | null> {
  const provider = providerOf(id, deps.env);
  if (!provider) return null;
  const flow: Flow = { provider: id, state: randomToken(), verifier: randomToken(48), ...input, startedAt: deps.now ?? Date.now() };
  const url = await provider.createAuthorizationURL({ state: flow.state, codeVerifier: flow.verifier, redirectURI: callbackUrl(deps.selfServe, id) });
  return { url: url.toString(), cookie: signupCipher(deps.cipher).encrypt(JSON.stringify(flow), "oauth") };
}

/** The flow this browser started, when `state` is the one it was given. */
export function openFlow(cookie: string | undefined, id: ProviderId, state: string | null, deps: Pick<Deps, "cipher" | "now">): Flow | null {
  if (!cookie || !state) return null;
  let flow: Flow;
  try {
    flow = flowSchema.parse(JSON.parse(signupCipher(deps.cipher).decrypt(cookie, "oauth")));
  } catch {
    return null;
  }
  return flow.provider === id && flow.state === state && flow.startedAt + FLOW_TTL_MS > (deps.now ?? Date.now()) ? flow : null;
}

export type ProviderPerson = { email: string; name: string; accountId: string; emailVerified: boolean };

/** Who signed in. Throws when the provider refuses, fails or takes too long. Null: it named no address. */
export async function finishProvider(flow: Flow, code: string, deps: Deps): Promise<ProviderPerson | null> {
  const provider = providerOf(flow.provider, deps.env);
  if (!provider) return null;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${flow.provider} took longer than ${PROVIDER_TIMEOUT_MS} ms`)), PROVIDER_TIMEOUT_MS);
  });
  const ask = async (): Promise<ProviderPerson | null> => {
    const tokens = await provider.validateAuthorizationCode({ code, codeVerifier: flow.verifier, redirectURI: callbackUrl(deps.selfServe, flow.provider) });
    // The ID token comes straight from the provider over TLS for our own client: its claims stand.
    const info = tokens && (await provider.getUserInfo(tokens));
    if (!info) return null;
    const claims = info.data as { sub?: string; oid?: string };
    const accountId = flow.provider === "google" ? claims.sub : claims.oid;
    const email = z.string().email().max(254).safeParse(info.user.email?.trim().toLowerCase());
    if (!accountId || !email.success) return null;
    return { email: email.data, name: info.user.name ?? "", accountId, emailVerified: info.user.emailVerified === true };
  };
  try {
    return await Promise.race([ask(), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The organization whose sign-in `state` belongs to: Better Auth keeps it in that organization's
 * `verification` row. Only looked up here; the organization's own host checks and spends it.
 */
export async function organizationOfState(db: Database, state: string | null, now = new Date()): Promise<string | null> {
  if (!state || state.length > 512) return null;
  const [row] = await db
    .select({ organizationId: verification.organizationId })
    .from(verification)
    .where(and(eq(verification.identifier, getAuthStateVerificationIdentifier(state)), gt(verification.expiresAt, now)))
    .limit(1);
  return row?.organizationId ?? null;
}
