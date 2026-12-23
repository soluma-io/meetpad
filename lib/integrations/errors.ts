/**
 * Provider errors normalized for callers (docs/03-architecture/integrations.md):
 * "auth" marks the credential invalid (INT-012); "transient" / "rate_limited" may be retried.
 */
export type IntegrationErrorKind = "auth" | "rate_limited" | "not_found" | "transient" | "invalid";

export class IntegrationError extends Error {
  constructor(
    public readonly kind: IntegrationErrorKind,
    message: string,
    public readonly status?: number,
    /** The provider's own error code (OAuth's `error`, e.g. invalid_grant), when it gave one. */
    public readonly providerError?: string,
  ) {
    super(message);
    this.name = "IntegrationError";
  }
}

/** What a log line may say about a failed provider call: its kind, HTTP status and the provider's error code. Never a body or a token. */
export function integrationFailure(error: unknown): Record<string, string | number> {
  if (!(error instanceof IntegrationError)) return {};
  return {
    kind: error.kind,
    ...(error.status !== undefined && { status: error.status }),
    ...(error.providerError && { providerError: error.providerError }),
  };
}

export function kindForStatus(status: number): IntegrationErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 404 || status === 410) return "not_found";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "transient";
  return "invalid";
}

/** Throws a normalized error for non-2xx responses; the body is never included (may hold PII). */
export async function ensureOk(response: Response, what: string): Promise<Response> {
  if (response.ok) return response;
  await response.body?.cancel().catch(() => undefined);
  throw new IntegrationError(kindForStatus(response.status), `${what} failed with HTTP ${response.status}`, response.status);
}

/** Maps network failures (DNS, timeouts, refused connections) to "transient". */
export function toIntegrationError(error: unknown, what: string): IntegrationError {
  if (error instanceof IntegrationError) return error;
  const name = error instanceof Error ? error.name : "Error";
  return new IntegrationError("transient", `${what} failed (${name})`);
}

/**
 * An `auth` failure of a delegated credential (INT-020), with whom it concerns: the delegation
 * itself (the key, the app or its grants: the admin fixes it) or one person (not in the domain or
 * the tenant, no mailbox). Either way the person's credential stops being used.
 */
export class DelegationAuthError extends IntegrationError {
  constructor(
    public readonly target: "delegation" | "person",
    message: string,
    status?: number,
  ) {
    super("auth", message, status);
    this.name = "DelegationAuthError";
  }
}
