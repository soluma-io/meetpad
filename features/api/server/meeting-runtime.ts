import { getDb } from "@/db/client";
import { type IntegrationDeps, withCredential } from "@/features/calendars/server/credentials";
import { getIntegrationDeps } from "@/features/calendars/server/runtime";
import { zoomCredential } from "@/features/calendars/server/sync";
import { getEnv } from "@/lib/env";
import { IntegrationError } from "@/lib/integrations/errors";
import { createProviderFetch } from "@/lib/integrations/safe-fetch";
import type { ConferencingAdapter, ProviderContext } from "@/lib/integrations/types";
import type { MeetingDeps, ZoomRooms } from "./meetings";

/** API rooms (INT-018) on the person's connected Zoom, through the same adapter as bookings' Zoom meetings. */
export function zoomRooms(deps: IntegrationDeps): ZoomRooms {
  const withZoom = <T>(credentialId: string, fn: (zoom: ConferencingAdapter<unknown>, ctx: ProviderContext<unknown>) => Promise<T>) =>
    withCredential(deps, credentialId, (ctx, provider) => {
      if (!provider.conferencing) throw new IntegrationError("invalid", "This connection makes no meetings");
      return fn(provider.conferencing, ctx);
    });
  return {
    credentialFor: (userId) => zoomCredential(deps, userId),
    create: (credentialId, input) => withZoom(credentialId, (zoom, ctx) => zoom.createMeeting(ctx, input)),
    update: (credentialId, meetingId, input) => withZoom(credentialId, (zoom, ctx) => zoom.updateMeeting(ctx, meetingId, input)),
    remove: (credentialId, meetingId) => withZoom(credentialId, (zoom, ctx) => zoom.deleteMeeting(ctx, meetingId)),
  };
}

/** What the meetings routes run with: the site's meeting server (if any), Jitsi and the person's Zoom. */
export function apiMeetingDeps(): MeetingDeps {
  const env = getEnv();
  return { db: getDb(), server: env.meetingServer ?? null, fetch: createProviderFetch(), now: Date.now(), jitsiBaseUrl: env.JITSI_BASE_URL, zoom: zoomRooms(getIntegrationDeps()) };
}
