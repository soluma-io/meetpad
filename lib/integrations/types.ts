import type { z } from "zod";
import type { Env } from "@/lib/env";

/** Adapter contracts (INT-001, docs/03-architecture/integrations.md). Core code only uses these. */

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface ProviderContext<C> {
  credential: C;
  fetch: FetchLike;
  /** Persists a refreshed credential (OAuth token rotation). */
  saveCredential(next: C): Promise<void>;
  /**
   * Instance configuration, set by the integration layer. Read by providers whose server the
   * operator configures instead of storing it with the credential (INT-017).
   */
  env?: Env;
}

export interface ExternalCalendar {
  externalId: string;
  name: string;
  color?: string;
  readOnly: boolean;
  primary?: boolean;
}

/** Epoch ms, half-open. `externalEventId` lets us ignore events we created ourselves. */
export interface BusyInterval {
  start: number;
  end: number;
  externalEventId?: string;
}

export interface CalendarEventInput {
  /** Booking iCal UID: used for idempotent creates where the provider supports it. */
  uid: string;
  title: string;
  description: string;
  start: number;
  end: number;
  timeZone: string;
  organizer: { name: string; email: string };
  attendees: { name: string; email: string }[];
  location?: string;
  conference?: "google_meet" | "ms_teams";
  /** The calendar owner's language, for the words MeetPad adds to the event (Outlook's invitees line). */
  locale?: string;
}

export interface CreatedEvent {
  externalId: string;
  meetingUrl?: string;
}

export interface CalendarAdapter<C> {
  listCalendars(ctx: ProviderContext<C>): Promise<ExternalCalendar[]>;
  /** `timeZone` (the host's) is used for floating and all-day values. */
  getBusy(
    ctx: ProviderContext<C>,
    calendarIds: string[],
    range: { start: number; end: number; timeZone: string },
  ): Promise<Record<string, BusyInterval[]>>;
  createEvent?(ctx: ProviderContext<C>, calendarId: string, event: CalendarEventInput): Promise<CreatedEvent>;
  updateEvent?(ctx: ProviderContext<C>, calendarId: string, externalId: string, event: CalendarEventInput): Promise<CreatedEvent>;
  deleteEvent?(ctx: ProviderContext<C>, calendarId: string, externalId: string): Promise<void>;
}

export interface MeetingInput {
  uid: string;
  title: string;
  start: number;
  end: number;
}

export interface ConferencingAdapter<C> {
  createMeeting(ctx: ProviderContext<C>, meeting: MeetingInput): Promise<{ meetingId: string; url: string }>;
  updateMeeting(ctx: ProviderContext<C>, meetingId: string, meeting: MeetingInput): Promise<void>;
  deleteMeeting(ctx: ProviderContext<C>, meetingId: string): Promise<void>;
}

/** Payment providers have their own adapter contract: lib/payments/types.ts (ADR-0016). */

export type OAuthConfig = {
  authorizeUrl: string;
  tokenUrl: string;
  scopes: string[];
  /** Extra authorize params, e.g. Google's access_type=offline. */
  authorizeParams?: Record<string, string>;
  /** "body" (client_id/secret in the form) or "basic" (HTTP Basic, e.g. Zoom). */
  clientAuth: "body" | "basic";
  /** Fetches the account label (email) after the token exchange. */
  accountLabel(fetch: FetchLike, accessToken: string): Promise<string>;
};

export type OAuthCredential = {
  accessToken: string;
  refreshToken?: string;
  /** Epoch ms. */
  expiresAt: number;
  scope?: string;
  /**
   * Delegated access (INT-020): the person whose calendars an app-only token reads, so Microsoft
   * Graph is called on `/users/{mailbox}` instead of `/me`. Never stored; Google's delegated token
   * already acts as the person.
   */
  mailbox?: string;
};

/** Where and how a refresh token is exchanged. */
export type TokenEndpoint = Pick<OAuthConfig, "tokenUrl" | "clientAuth">;

export type ProviderId = "google" | "microsoft" | "caldav" | "ics_feed" | "zoom" | "oidc_caldav";

export interface ProviderDefinition<C = unknown> {
  id: ProviderId;
  name: string;
  /** Name shown to people when it depends on the instance's configuration; else `name`. */
  displayName?(env: Env): string;
  auth: "oauth2" | "caldav" | "ics_url";
  oauth?: OAuthConfig;
  /**
   * Token endpoint that is only known at runtime (e.g. from OpenID Connect discovery). Providers
   * without it refresh at `oauth.tokenUrl`.
   */
  tokenEndpoint?(env: Env, fetch: FetchLike): Promise<TokenEndpoint>;
  /**
   * Connected by signing in, with the sign-in's tokens (INT-017): not offered under "Connect", and
   * signing in again reconnects it.
   */
  viaSignIn?: boolean;
  /** Env holding the OAuth client, or null when the provider is not configured (INT-013). */
  client?(env: Env): { clientId: string; clientSecret: string } | null;
  /** Admin hint shown when the provider is not configured. */
  configureHint?: string;
  credentialSchema: z.ZodType<C>;
  calendar?: CalendarAdapter<C>;
  conferencing?: ConferencingAdapter<C>;
}
