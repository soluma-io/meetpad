/**
 * The `/api/v1` envelope (API-006): `{ data, error, meta }` on every JSON answer, error codes as
 * stable strings, never an internal message. See docs/03-architecture/api-and-webhooks.md.
 */

export type ApiErrorCode =
  | "validation_failed"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "slot_unavailable"
  /** The organization takes no new bookings (ADR-0024). */
  | "booking_paused"
  | "idempotency_conflict"
  | "rate_limited"
  | "not_configured"
  | "integration_error"
  | "internal";

const STATUS: Record<ApiErrorCode, number> = {
  validation_failed: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  slot_unavailable: 409,
  booking_paused: 403,
  idempotency_conflict: 409,
  rate_limited: 429,
  not_configured: 501,
  integration_error: 502,
  internal: 500,
};

function requestIdOf(request?: Request): string {
  const id = request?.headers.get("x-request-id");
  return id && /^[A-Za-z0-9._-]{8,128}$/.test(id) ? id : crypto.randomUUID();
}

const baseHeaders = (extra?: HeadersInit) => {
  const headers = new Headers(extra);
  headers.set("cache-control", "no-store");
  return headers;
};

export function ok(request: Request | undefined, data: unknown, options: { status?: number; meta?: Record<string, unknown>; headers?: HeadersInit } = {}): Response {
  return Response.json(
    { data, error: null, meta: { ...options.meta, requestId: requestIdOf(request) } },
    { status: options.status ?? 200, headers: baseHeaders(options.headers) },
  );
}

export function fail(
  request: Request | undefined,
  code: ApiErrorCode,
  message: string,
  options: { details?: { path: string; issue: string }[]; headers?: HeadersInit } = {},
): Response {
  return Response.json(
    { data: null, error: { code, message, ...(options.details && { details: options.details }) }, meta: { requestId: requestIdOf(request) } },
    { status: STATUS[code], headers: baseHeaders(options.headers) },
  );
}

/** Zod issues as envelope details: the path and a short reason, never the input. */
export function issues(error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }): { path: string; issue: string }[] {
  return error.issues.slice(0, 20).map((i) => ({ path: i.path.map(String).join(".") || "(body)", issue: i.message.slice(0, 200) }));
}

/** A JSON body, or undefined when the body isn't JSON (empty bodies read as `{}`). */
export async function readJson(request: Request, maxBytes = 16 * 1024): Promise<unknown> {
  const text = await request.text();
  if (text.length > maxBytes) return undefined;
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
