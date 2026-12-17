import { and, count, eq, gt, isNull, or, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { hostedAccount, organization, organizationDomain, signup, type SignupRow, user } from "@/db/schema";
import { recordFunnel } from "@/features/hosted/server/funnel";
import { DAY_MS } from "@/features/hosted/state";
import { type PlatformDeps, PlatformError, provisionOrganization } from "@/features/platform/server/organizations";
import { EMAIL_CODE_MAX_ATTEMPTS, EMAIL_CODE_TTL_MS, emailCodeMatches, hashEmailCode, newEmailCode } from "@/lib/crypto/email-code";
import type { SelfServe } from "@/lib/env-hosted";
import { hashToken, newId, randomToken } from "@/lib/ids";
import { logger } from "@/lib/logger";
import type { Interval, Plan } from "../terms";
import { slugProblem } from "../slug";

/**
 * Signing an organization up (ADR-0024). A person part-way through is a `signup` row, found by a
 * random token only their browser holds; it must prove its address before it can do anything. Every
 * function here runs on the owner's connection: the sign-up host has no organization, and the app's
 * own role can't read the table at all.
 */

export const SIGNUP_TTL_MS = DAY_MS;
/** How long the browser that made an organization can still be let into it without an email link. */
const AFTER_CREATION_MS = 60 * 60_000;
/** Self-serve organizations one address may administer. */
export const MAX_TRIALS = 3;

const scopeOf = (row: Pick<SignupRow, "id" | "email">): string => `signup:${row.id}:${row.email}`;

export type StartInput = {
  email: string;
  plan: Plan;
  interval: Interval;
  locale: string;
  timeZone?: string | null;
  name?: string;
  /** Google or Microsoft signed them in; `emailVerified`: it vouches for the address, so no code is needed. */
  provider?: { id: "google" | "microsoft"; accountId: string; emailVerified: boolean };
};

/** A new sign-up. `code` is null when the provider already proved the address; the caller emails it otherwise. */
export async function startSignup(db: Database, input: StartInput, now = Date.now()): Promise<{ token: string; row: SignupRow; code: string | null }> {
  const id = newId();
  const email = input.email.trim().toLowerCase();
  const token = randomToken();
  const code = input.provider?.emailVerified ? null : newEmailCode();
  const [row] = await db
    .insert(signup)
    .values({
      id,
      tokenHash: hashToken(token),
      email,
      name: input.name?.trim().slice(0, 100) ?? "",
      ...(code ? { codeHash: hashEmailCode(scopeOf({ id, email }), code), codeExpiresAt: new Date(now + EMAIL_CODE_TTL_MS) } : { verifiedAt: new Date(now) }),
      provider: input.provider?.id ?? null,
      providerAccountId: input.provider?.accountId ?? null,
      plan: input.plan,
      interval: input.interval,
      locale: input.locale,
      timeZone: input.timeZone ?? null,
      createdAt: new Date(now),
      expiresAt: new Date(now + SIGNUP_TTL_MS),
    })
    .returning();
  // People who never finish have no organization to keep a funnel row in: the log has them.
  logger.info("funnel.signup", { step: "signup_started", signupId: id, via: input.provider?.id ?? "email", plan: input.plan, interval: input.interval });
  if (!code) logger.info("funnel.signup", { step: "email_verified", signupId: id });
  return { token, row, code };
}

/** The sign-up a browser's token names, or null once it expired. */
export async function findSignup(db: Database, token: string | null | undefined, now = Date.now()): Promise<SignupRow | null> {
  if (!token || token.length > 256) return null;
  const [row] = await db
    .select()
    .from(signup)
    .where(and(eq(signup.tokenHash, hashToken(token)), gt(signup.expiresAt, new Date(now))));
  return row ?? null;
}

/** A fresh code in place of the last one; null when the address is proven already. */
export async function renewSignupCode(db: Database, id: string, now = Date.now()): Promise<{ email: string; code: string } | null> {
  const [row] = await db.select().from(signup).where(eq(signup.id, id));
  if (!row) return null;
  const code = newEmailCode();
  const renewed = await db
    .update(signup)
    .set({ codeHash: hashEmailCode(scopeOf(row), code), codeExpiresAt: new Date(now + EMAIL_CODE_TTL_MS), codeAttempts: 0 })
    .where(and(eq(signup.id, id), isNull(signup.verifiedAt)))
    .returning({ id: signup.id });
  return renewed.length ? { email: row.email, code } : null;
}

export type CodeResult = "verified" | "wrong" | "expired";

/**
 * Proves the address. Every try counts, and after the fifth even the right code is refused, so the
 * row is locked while it is compared: two tries at once are two tries.
 */
export async function verifySignupCode(db: Database, id: string, code: string, now = Date.now()): Promise<CodeResult> {
  const result = await db.transaction(async (tx): Promise<CodeResult> => {
    const [row] = await tx.select().from(signup).where(eq(signup.id, id)).for("update");
    if (!row) return "expired";
    if (row.verifiedAt) return "verified"; // the form sent twice
    if (!row.codeHash || !row.codeExpiresAt || row.codeExpiresAt.getTime() <= now || row.codeAttempts >= EMAIL_CODE_MAX_ATTEMPTS) return "expired";
    if (emailCodeMatches(scopeOf(row), code, row.codeHash)) {
      await tx.update(signup).set({ verifiedAt: new Date(now), codeHash: null, codeExpiresAt: null }).where(eq(signup.id, id));
      return "verified";
    }
    await tx.update(signup).set({ codeAttempts: row.codeAttempts + 1 }).where(eq(signup.id, id));
    return "wrong";
  });
  if (result === "verified") logger.info("funnel.signup", { step: "email_verified", signupId: id });
  return result;
}

/** Whether `{slug}.{base domain}` is free. Someone may still take it first: creating decides. */
export async function slugAvailable(db: Database, slug: string, baseDomain: string): Promise<boolean> {
  const [[organizations], [hosts]] = await Promise.all([
    db.select({ n: count() }).from(organization).where(or(eq(organization.id, slug), eq(organization.slug, slug))),
    db.select({ n: count() }).from(organizationDomain).where(eq(organizationDomain.host, `${slug}.${baseDomain}`)),
  ]);
  return organizations.n === 0 && hosts.n === 0;
}

export type CreateInput = { personName: string; organizationName: string; slug: string };
export type CreateFailure = "taken" | "reserved" | "too_many" | "unproven";
export class SignupError extends Error {
  constructor(readonly code: CreateFailure) {
    super(code);
    this.name = "SignupError";
  }
}
/** This sign-up became an organization while we were making another: ours rolls back. */
class AlreadyCreated extends Error {}

const isUniqueViolation = (error: unknown): boolean => {
  for (let at: unknown = error; at instanceof Error; at = at.cause) if ((at as { code?: unknown }).code === "23505") return true;
  return false;
};

/**
 * The organization, its administrator and its trial. The sign-up row is marked with the organization
 * in the transaction that makes it, and that mark is what makes a repeat safe: a second submit, one
 * at the same moment, or one after the answer was lost, all go on to the same organization.
 */
export async function createOrganization(
  db: Database,
  signupId: string,
  input: CreateInput,
  deps: { platform: PlatformDeps; selfServe: SelfServe; now?: number },
): Promise<{ organizationId: string; created: boolean }> {
  const now = deps.now ?? Date.now();
  const { selfServe } = deps;
  const read = async (): Promise<SignupRow | undefined> => (await db.select().from(signup).where(eq(signup.id, signupId)))[0];
  const row = await read();
  if (!row?.verifiedAt || row.expiresAt.getTime() <= now) throw new SignupError("unproven");
  if (row.organizationId) return { organizationId: row.organizationId, created: false };
  if (slugProblem(input.slug)) throw new SignupError("reserved");

  try {
    const made = await provisionOrganization(
      db,
      {
        slug: input.slug,
        name: input.organizationName,
        firstAdminEmail: row.email,
        plan: row.plan,
        offer: selfServe.offer,
        host: `${input.slug}.${selfServe.baseDomain}`,
        owner: {
          name: input.personName,
          locale: row.locale,
          ...(row.timeZone && { timeZone: row.timeZone }),
          ...(row.provider && row.providerAccountId && { provider: { id: row.provider as "google" | "microsoft", accountId: row.providerAccountId } }),
        },
        trial: { endsAt: new Date(now + selfServe.trialDays * DAY_MS), plan: row.plan, interval: row.interval as Interval },
      },
      {
        ...deps.platform,
        now: () => now,
        within: async (tx) => {
          // One at a time for each address, so the count below includes what others just made.
          await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`signup:${row.email}`}))`);
          const marked = await tx
            .update(signup)
            .set({ organizationId: input.slug, expiresAt: new Date(now + AFTER_CREATION_MS) })
            .where(and(eq(signup.id, signupId), isNull(signup.organizationId)))
            .returning({ id: signup.id });
          if (marked.length === 0) throw new AlreadyCreated();
          const [{ n }] = await tx
            .select({ n: count() })
            .from(hostedAccount)
            .innerJoin(user, eq(user.organizationId, hostedAccount.organizationId))
            .where(and(eq(user.email, row.email), eq(user.role, "admin")));
          if (n > MAX_TRIALS) throw new SignupError("too_many");
          await recordFunnel(tx, input.slug, "signup_started", row.createdAt);
          await recordFunnel(tx, input.slug, "email_verified", row.verifiedAt ?? row.createdAt);
        },
      },
    );
    logger.info("signup.organization_created", { organizationId: made.id });
    return { organizationId: made.id, created: true };
  } catch (error) {
    // Whatever went wrong, an organization this sign-up already has is the answer.
    const after = await read();
    if (after?.organizationId) return { organizationId: after.organizationId, created: false };
    if ((error instanceof PlatformError && error.code === "conflict") || isUniqueViolation(error)) throw new SignupError("taken");
    throw error;
  }
}

/** The sign-up's way out of a wrong address, or back to the start. */
export async function dropSignup(db: Database, id: string): Promise<void> {
  await db.delete(signup).where(and(eq(signup.id, id), isNull(signup.organizationId)));
}

export type SignInPlace = { organizationId: string; name: string };

/**
 * The organizations an address can sign in to: active ones, where it has a working account whose
 * address is proven, so nobody can put their organization's name into a stranger's inbox.
 */
export async function signInPlaces(db: Database, address: string): Promise<SignInPlace[]> {
  return db
    .select({ organizationId: organization.id, name: organization.name })
    .from(user)
    .innerJoin(organization, eq(organization.id, user.organizationId))
    .where(and(eq(user.email, address.trim().toLowerCase()), eq(user.emailVerified, true), isNull(user.disabledAt), eq(organization.status, "active")))
    .orderBy(organization.name)
    .limit(20);
}

/** The organization behind an address typed as `acme`, `acme.meetpad.app` or a whole link, when it is active. */
export async function organizationAt(db: Database, typed: string, baseDomain: string): Promise<string | null> {
  const bare = typed.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/:?#].*$/, "");
  const host = bare.includes(".") ? bare : `${bare}.${baseDomain}`;
  if (!/^[a-z0-9.-]{1,253}$/.test(host)) return null;
  const [row] = await db
    .select({ id: organization.id })
    .from(organizationDomain)
    .innerJoin(organization, eq(organization.id, organizationDomain.organizationId))
    .where(and(eq(organizationDomain.host, host), eq(organization.status, "active")));
  return row?.id ?? null;
}
