import { getDb } from "@/db/client";
import { recordAppRequest } from "@/features/apps/server/service";
import { BookingFailure } from "@/features/bookings/server/core";
import { HOST_PAUSED } from "@/features/hosted/server/pause";
import type { TeamActor } from "@/features/teams/server/access";
import { DECISION_MESSAGES } from "@/features/bookings/server/decide";
import { type ApiCaller, authenticate, rateHeaders } from "@/lib/api/auth";
import type { ApiScope } from "@/lib/api/keys";
import { fail, ok } from "@/lib/api/respond";
import { getEnv } from "@/lib/env";
import { IntegrationError } from "@/lib/integrations/errors";
import { errorSummary, logger } from "@/lib/logger";
import { MeetingInputError, MeetingUnavailableError } from "./meetings";
import { organizationAppUrl } from "@/lib/tenant/origin";

/** Shared glue of the `/api/v1` route handlers: authentication, envelope, error mapping. */

/** `appUrl`: the base of the links in answers, the organization's origin (ADR-0023). */
export async function apiContext(caller?: ApiCaller) {
  const env = getEnv();
  return { appUrl: await organizationAppUrl(), meetingServerName: env.meetingServer?.name ?? null, username: caller?.user.username ?? null, now: Date.now() };
}

/**
 * The caller as the actor of a team check. It came through an app, so an admin counts as a
 * member who manages the teams they manage, never as an admin.
 */
export function actorOf(caller: ApiCaller): TeamActor {
  return { id: caller.user.id, role: caller.user.role, viaApp: caller.viaApp };
}

const READS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Logs a write an app made (any method but a read) with the answer's status; a failed log never fails the request. */
async function audit(request: Request, caller: ApiCaller, status: number): Promise<void> {
  if (READS.has(request.method)) return;
  try {
    await recordAppRequest(getDb(), { appId: caller.appId, userId: caller.user.id, method: request.method, path: new URL(request.url).pathname, status, now: Date.now() });
  } catch (error) {
    logger.error("api.audit_failed", errorSummary(error));
  }
}

export async function withCaller(request: Request, scope: ApiScope | null, handler: (caller: ApiCaller) => Promise<Response>): Promise<Response> {
  const caller = await authenticate(request, scope);
  if (caller instanceof Response) return caller;
  let response: Response;
  try {
    response = await handler(caller);
  } catch (error) {
    response = mapError(request, error);
  }
  await audit(request, caller, response.status);
  for (const [name, value] of Object.entries(rateHeaders(caller.rate))) response.headers.set(name, value);
  return response;
}

export function mapError(request: Request, error: unknown): Response {
  if (error instanceof MeetingInputError) return fail(request, "validation_failed", error.message);
  if (error instanceof MeetingUnavailableError) return fail(request, "not_configured", error.message);
  if (error instanceof BookingFailure && error.code === "SLOT_UNAVAILABLE") return fail(request, "slot_unavailable", "That time is no longer available.");
  if (error instanceof BookingFailure && error.code === "PAUSED") return fail(request, "booking_paused", HOST_PAUSED);
  if (error instanceof BookingFailure) return fail(request, "conflict", DECISION_MESSAGES[error.code] ?? "This booking can't be changed that way.");
  if (error instanceof IntegrationError) {
    logger.warn("api.integration_failed", errorSummary(error));
    return fail(request, "integration_error", "The video service could not be reached. Try again.");
  }
  logger.error("api.failed", errorSummary(error));
  return fail(request, "internal", "Something went wrong.");
}

export { fail, ok };
