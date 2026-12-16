import { createHash } from "node:crypto";
import { and, eq, isNull, lt } from "drizzle-orm";
import type { Database } from "@/db/client";
import { apiIdempotency } from "@/db/schema";
import { newId } from "@/lib/ids";
import type { ApiCaller } from "./auth";
import { fail } from "./respond";

/**
 * `Idempotency-Key` (API-011). A replay with the same key and body returns the stored answer for
 * 24 hours; the same key with another body, or while the first request still runs, is refused.
 * A key belongs to the app and the person it acts for.
 */

export const IDEMPOTENCY_LEASE_MS = 60_000;
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_KEY = 255;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

/** SHA-256 of the JSON with object keys sorted recursively. */
export const requestHash = (body: unknown): string => createHash("sha256").update(JSON.stringify(canonical(body) ?? null)).digest("hex");

type Run = (ctx: { key: string; hash: string }) => Promise<Response>;

async function claim(db: Database, userId: string, appId: string | null, route: string, key: string, hash: string, now: number): Promise<string | null> {
  const id = newId();
  const inserted = await db
    .insert(apiIdempotency)
    .values({ id, userId, appId, key, route, requestHash: hash, expiresAt: new Date(now + IDEMPOTENCY_LEASE_MS), createdAt: new Date(now) })
    .onConflictDoNothing()
    .returning({ id: apiIdempotency.id });
  return inserted.length === 1 ? id : null;
}

type Stored = { data?: unknown; error?: unknown };

export async function withIdempotency(
  db: Database,
  request: Request,
  caller: ApiCaller,
  body: unknown,
  run: Run,
  opts: { required: boolean; now: number },
): Promise<Response> {
  const key = request.headers.get("idempotency-key")?.trim();
  const hash = requestHash(body);
  if (!key) {
    if (opts.required) return fail(request, "validation_failed", "The Idempotency-Key header is required.");
    return run({ key: "", hash });
  }
  if (key.length > MAX_KEY) return fail(request, "validation_failed", "The Idempotency-Key header must be at most 255 characters.");

  const route = `${request.method} ${new URL(request.url).pathname}`;
  const userId = caller.user.id;
  // Keys are per app and person: two apps acting for one person never see each other's answers.
  const appId = caller.appId ?? null;
  const where = and(
    eq(apiIdempotency.userId, userId),
    appId ? eq(apiIdempotency.appId, appId) : isNull(apiIdempotency.appId),
    eq(apiIdempotency.route, route),
    eq(apiIdempotency.key, key),
  );

  let claimId = await claim(db, userId, appId, route, key, hash, opts.now);
  if (!claimId) {
    const [existing] = await db.select().from(apiIdempotency).where(where);
    if (existing && existing.expiresAt.getTime() <= opts.now) {
      // Expired, finished or abandoned in flight (the process died holding the lease): claim once more.
      await db.delete(apiIdempotency).where(eq(apiIdempotency.id, existing.id));
      claimId = await claim(db, userId, appId, route, key, hash, opts.now);
    } else if (existing) {
      if (existing.requestHash !== hash) return fail(request, "idempotency_conflict", "This Idempotency-Key was used with a different request.");
      if (existing.status === null) return fail(request, "idempotency_conflict", "A request with this Idempotency-Key is still being processed.");
      const stored = (existing.response ?? {}) as Stored;
      return Response.json(
        { data: stored.data ?? null, error: stored.error ?? null, meta: { requestId: crypto.randomUUID() } },
        { status: existing.status, headers: { "cache-control": "no-store", "Idempotent-Replayed": "true" } },
      );
    }
    if (!claimId) return fail(request, "idempotency_conflict", "A request with this Idempotency-Key is still being processed.");
  }

  let response: Response;
  try {
    response = await run({ key, hash });
  } catch (error) {
    await db.delete(apiIdempotency).where(eq(apiIdempotency.id, claimId));
    throw error;
  }
  const envelope = (await response
    .clone()
    .json()
    .catch(() => null)) as Stored | null;
  // Not kept: what a retry may well get through, once the server is back, the limit is over or the pause (ADR-0024) ends.
  const paused = (envelope?.error as { code?: string } | null | undefined)?.code === "booking_paused";
  if (response.status >= 500 || response.status === 429 || paused) {
    await db.delete(apiIdempotency).where(eq(apiIdempotency.id, claimId));
    return response;
  }
  await db
    .update(apiIdempotency)
    .set({ status: response.status, response: { data: envelope?.data ?? null, error: envelope?.error ?? null }, expiresAt: new Date(opts.now + IDEMPOTENCY_TTL_MS) })
    .where(eq(apiIdempotency.id, claimId));
  return response;
}

/** Deletes expired rows; the maintenance job calls it. */
export async function pruneIdempotency(db: Database, now: number): Promise<number> {
  const rows = await db.delete(apiIdempotency).where(lt(apiIdempotency.expiresAt, new Date(now))).returning({ id: apiIdempotency.id });
  return rows.length;
}
