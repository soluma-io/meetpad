# Integrations

Adapter interfaces, registry, OAuth and credential handling, and provider notes for calendars, video and payments.

Last updated: 2026-12-07

Core code never imports a provider SDK directly. It talks to small interfaces defined in
`lib/integrations/types.ts` (calendar, video) and `lib/payments/types.ts` (payments,
[ADR-0016](../adr/0016-payments-adapter.md)), and looks providers up in a plain TypeScript map. Strategy rationale:
[ADR-0006](../adr/0006-caldav-first-calendar-strategy.md). Tables: `credential`,
`connected_calendar`, `destination_calendar`, `calendar_busy_cache`, `booking_reference`
([data-model.md](./data-model.md#integrations)).

## Adapter interfaces

```ts
// lib/integrations/types.ts (illustrative)
export interface ProviderContext {
  credential: DecryptedCredential;           // tokens or username/password, already decrypted
  saveCredential(next: DecryptedCredential): Promise<void>; // after token refresh
  fetch: SafeFetch;                           // timeouts, SSRF-safe for user-supplied URLs
  log: Logger;
}

export interface ExternalCalendar { externalId: string; name: string; color?: string; readOnly: boolean; primary?: boolean }
export interface BusyInterval { start: Date; end: Date; externalEventId?: string }
export interface CalendarEventInput {
  title: string; description: string; start: Date; end: Date; timeZone: string;
  organizer: { name: string; email: string };
  attendees: { name: string; email: string }[];
  location?: string; conference?: 'google_meet' | 'ms_teams';
  uid: string;                                // booking uid, used as iCal UID for idempotency
}
export interface CreatedEvent { externalEventId: string; meetingUrl?: string; meetingId?: string }

export interface CalendarAdapter {
  listCalendars(ctx: ProviderContext): Promise<ExternalCalendar[]>;
  getBusy(ctx: ProviderContext, calendarIds: string[], range: { start: Date; end: Date }): Promise<Record<string, BusyInterval[]>>;
  createEvent(ctx: ProviderContext, calendarId: string, e: CalendarEventInput): Promise<CreatedEvent>;
  updateEvent(ctx: ProviderContext, calendarId: string, externalEventId: string, e: CalendarEventInput): Promise<CreatedEvent>;
  deleteEvent(ctx: ProviderContext, calendarId: string, externalEventId: string): Promise<void>;
  watch?(ctx: ProviderContext, calendarId: string, callbackUrl: string): Promise<{ channelId: string; expiresAt: Date }>;
  unwatch?(ctx: ProviderContext, channelId: string): Promise<void>;
}

export interface ConferencingAdapter {
  createMeeting(ctx: ProviderContext, m: { title: string; start: Date; end: Date; uid: string }): Promise<{ url: string; meetingId: string; password?: string }>;
  updateMeeting?(ctx: ProviderContext, meetingId: string, m: { start: Date; end: Date }): Promise<void>;
  deleteMeeting(ctx: ProviderContext, meetingId: string): Promise<void>;
}

// Payment providers have their own contract in lib/payments/types.ts (ADR-0016); see
// "Stripe Checkout" below.

export interface ProviderDefinition {
  id: 'google' | 'microsoft' | 'caldav' | 'ics_feed' | 'zoom' | 'jitsi';
  name: string; icon: string;
  kinds: ('calendar' | 'conferencing')[];
  auth: { type: 'oauth2'; authorizeUrl: string; tokenUrl: string; scopes: string[] } | { type: 'basic' } | { type: 'url' } | { type: 'none' } | { type: 'api_key' };
  isConfigured(env: Env): boolean;            // hides providers without env vars
  calendar?: CalendarAdapter; conferencing?: ConferencingAdapter;
  credentialSchema: z.ZodType;                 // shape of the decrypted payload
}
```

Errors are normalized to `IntegrationError` with `kind: 'auth' | 'rate_limited' | 'not_found' | 'transient' | 'invalid'`.
`auth` marks `credential.invalid_at` and emails the user to reconnect; `transient` and
`rate_limited` are retried by pg-boss. The error carries the HTTP `status` and the provider's own
error code (`providerError`, OAuth's `error`); logs carry `kind`, `status` and `providerError`,
never a body or a token.

**A calendar that cannot be read (INT-012).** A busy read that fails for any other reason than
`auth` keeps failing closed (the window counts as busy, unless cached data at most 6 h old exists)
and starts a run of failed reads: `credential.unreadable_since`. A read that works clears it. Once
the run has lasted `UNREADABLE_AFTER_MS` (30 minutes, so a short outage raises nothing), the
owner sees it on Availability > Calendars (a banner and the row), in the sidebar's count, on Home,
and gets one email per run (`unreadable_told_at`, claimed by one conditional UPDATE so reads
failing together send it once). A team's Availability tab shows such blocked time at once as
"Calendar can't be read", with nothing about the calendar.

## Registry

```ts
// lib/integrations/registry.ts
import { google } from './google';
import { microsoft } from './microsoft';
import { caldav } from './caldav';
import { icsFeed } from './ics-feed';
import { zoom } from './zoom';
import { jitsi } from './jitsi';

export const providers = { google, microsoft, caldav, ics_feed: icsFeed, zoom, jitsi } as const satisfies Record<string, ProviderDefinition>;
export type ProviderId = keyof typeof providers;
export function getProvider(id: string): ProviderDefinition { /* throws on unknown id */ }
```

No code generation, no dynamic imports from user input, no per-app `config.json` scanning
(contrast with Cal.com's generated app-store registries in [../01-research/calcom.md](../01-research/calcom.md)).

## OAuth flow and token refresh

```mermaid
sequenceDiagram
  participant U as User (dashboard)
  participant SA as connectIntegration (Server Action)
  participant P as Provider (Google/MS/Zoom)
  participant CB as /api/integrations/[provider]/callback
  participant DB as Postgres
  U->>SA: Connect Google Calendar
  SA->>SA: requireUser, create state (random, bound to user id + PKCE verifier) in signed cookie
  SA-->>U: redirect to authorizeUrl (scopes, state, code_challenge, access_type=offline)
  U->>P: consent
  P-->>CB: code + state
  CB->>CB: verify state cookie and session user match
  CB->>P: exchange code (+ code_verifier)
  CB->>DB: INSERT credential (encrypted tokens), list calendars -> connected_calendar
  CB-->>U: redirect /availability/calendars
```

- Calendar OAuth is separate from login OAuth ([ADR-0004](../adr/0004-auth-better-auth.md)).
- Callback URL is `${APP_URL}/api/integrations/{provider}/callback`, computed at runtime.
- **Several organizations** ([ADR-0023](../adr/0023-many-organizations-in-one-server.md)): the
  member connects on the organization's own host, where the session and the state cookie live, but
  the providers return to the one URI registered on `APP_URL`. The `state` sent to the provider is
  therefore `{organization}.{sealed}`: the sealed part (the nonce, the origin the member started on,
  the provider and an expiry) is encrypted with the organization in the associated data, so it
  opens only with the organization its prefix names. The callback answers on any host
  (`proxy.ts`); on another host than that origin it redirects there with the query unchanged, but
  only when the origin's host belongs to that organization (no open redirect). On the right host it
  runs as the organization: it checks the session, the cookie (which holds the whole state) and the
  user, exchanges the code with the `APP_URL` redirect URI and returns to the organization's
  `/availability/calendars`. With one organization the state names `default` and nothing is
  redirected.
- **Refresh**: before each call, if `expires_at < now + 60 s`, refresh under a Postgres advisory
  lock keyed by credential id (prevents two workers refreshing and invalidating each other's
  rotating refresh tokens), then `saveCredential`. A refusal of the refresh token itself marks
  the credential invalid: `invalid_grant`, or `invalid_request` whose description names the
  token as invalid, expired or revoked (some providers answer so for a token they cannot read).
  A refusal of our own client or request (`invalid_client`, `unauthorized_client`,
  `unsupported_grant_type`, any other 4xx) is `invalid`: ours to fix, so nobody is told to
  reconnect (`tokenRefusalKind` in `lib/integrations/oauth.ts`). The token URL is the provider's `oauth.tokenUrl`, or, for a provider
  with `tokenEndpoint(env, fetch)`, one found at runtime (`resolveTokenEndpoint` in the registry;
  OIDC discovery for the sign-in provider's calendars).
- Scopes are minimal and listed per provider below.

## Credential encryption

- Algorithm: **AES-256-GCM** (Node `crypto`), random 12-byte IV per encryption, 16-byte tag.
- Stored as text `v1:<iv>:<tag>:<ciphertext>` (base64 parts) in `credential.encrypted_payload`.
- Key: `ENCRYPTION_KEY` (32 bytes, base64). Optional `ENCRYPTION_KEY_PREVIOUS` for rotation:
  decryption tries the current key, then the previous one. `node cli.js rotate-keys` re-encrypts
  every stored secret under the current key; after that the previous key can be removed.
- AAD (additional authenticated data) = `credential.id`, so ciphertext cannot be swapped between rows.
  Delegation keys (`delegation_credential.encrypted_payload`) are sealed the same way with their
  own row id, and `rotate-keys` re-encrypts them too.
- Decrypted payloads never leave the server, are never logged, and are validated with the
  provider's `credentialSchema`. Details in [security.md](./security.md#secrets-and-credential-encryption).

## Provider notes

### Google Calendar (M2)

- Google Calendar API v3 via `googleapis` or direct REST with `fetch`.
- Scopes: `calendar.readonly` (list, busy) and `calendar.events` (write). Request
  `access_type=offline` and `prompt=consent` to get a refresh token.
- Busy: `freebusy.query` for up to 50 calendars per request.
- Create: `events.insert` with `sendUpdates=none` (we send our own emails; configurable).
- **Google Meet**: pass `conferenceData.createRequest` with `conferenceSolutionKey.type = "hangoutsMeet"`
  and a unique `requestId` (booking uid), plus `conferenceDataVersion=1`; read the link from
  `hangoutLink`/`conferenceData.entryPoints`.
- Push (M5): `events.watch` channels expire (max ~1 month); `calendar.renew-watch` renews daily.
  Inbound notifications hit `/api/webhooks/google` and only invalidate the busy cache.

### Microsoft 365 / Outlook (M2)

- Microsoft Graph REST. Scopes: `offline_access`, `Calendars.ReadWrite`, `User.Read`
  (`OnlineMeetings.ReadWrite` only if needed for standalone meetings).
- Busy: `POST /me/calendar/getSchedule` or `calendarView` for selected calendars; treat
  `busy`, `oof`, `tentative` (configurable) and `workingElsewhere` (configurable) as busy.
- **Teams**: create the event with `isOnlineMeeting: true` and
  `onlineMeetingProvider: "teamsForBusiness"`; read `onlineMeeting.joinUrl`.
- Push (M5): Graph subscriptions on `/me/events`, renewed before expiry.
- Multi-tenant app registration; `MICROSOFT_TENANT_ID` defaults to `common`.

### CalDAV (M2) — tsdav

- `createDAVClient({ serverUrl, credentials: { username, password }, authMethod: 'Basic', defaultAccountType: 'caldav' })`.
- Presets: **iCloud** (`https://caldav.icloud.com`, Apple ID + app-specific password),
  **Fastmail** (`https://caldav.fastmail.com/dav/`, app password), **Nextcloud**
  (`https://host/remote.php/dav`, app password), generic URL.
- `listCalendars` = `fetchCalendars`, filtered to calendars supporting `VEVENT`.
- `getBusy` = `fetchCalendarObjects({ calendar, timeRange, expand: true })`, parse with an
  iCal parser, ignore `TRANSP:TRANSPARENT` and `STATUS:CANCELLED`, convert to UTC intervals.
  `freeBusyQuery` is not used because Google and Apple do not support it (tsdav docs).
- Write = `createCalendarObject({ calendar, filename: `${uid}.ics`, iCalString })` using the
  `ics` library; update/delete by object URL stored in `booking_reference`.
- User-supplied server URLs go through the SSRF-safe fetch (block private ranges unless
  `ALLOW_PRIVATE_NETWORK_INTEGRATIONS=true` for LAN Nextcloud installs).

### Calendars from the sign-in provider (INT-017)

- Provider `oidc_caldav`, shown as "{OIDC_NAME} calendar"; on when the OIDC sign-in provider is
  configured and `OIDC_CALDAV_URL` is set ([self-hosting](./self-hosting.md#calendars-from-the-sign-in-provider),
  [ADR-0009](../adr/0009-calendars-from-the-sign-in-provider.md)). `auth: "oauth2"`,
  `viaSignIn: true`, credential = the OAuth credential (`accessToken`, `refreshToken`,
  `expiresAt`, `scope`).
- **No connect flow of its own.** `lib/auth/oidc-tokens.ts` takes the tokens out of every write
  of Better Auth's `account` row for provider `oidc` (database hooks) and holds them for the
  request; after a successful sign-in (`hooks.after` on `/callback/oidc` with a new session) they
  go to `connectCalendarFromSignIn` (`features/calendars/server/sign-in.ts`), scheduled with Next's
  `after()` so the sign-in never waits. It calls `connectAccount` with `storeFirst`: an existing
  credential gets the new tokens (under the refresh lock) and loses its error state *before* the
  calendars are listed, because these are the newest tokens of a rotating pair; a new credential
  is created only once listing works. Label: the person's address at the first connection.
- **Single holder of the refresh token**: Better Auth's row keeps no access or refresh token, so
  its `/refresh-token`, `/get-access-token` and `/account-info` can't refresh behind the
  credential's back (a provider that detects reuse of a rotated refresh token, like Stalwart,
  revokes the whole grant).
- **Calendar adapter**: the CalDAV adapter (`davCalendar` in `caldav.ts`) with
  `Authorization: Bearer <access token>` instead of Basic. The server comes from the env at call
  time (`ProviderContext.env`), requests use the plain provider fetch (operator-configured URL,
  not user input) and are refused for any origin other than `OIDC_CALDAV_URL`'s.
- **Refresh**: `tokenEndpoint` reads `token_endpoint` from
  `{OIDC_ISSUER}/.well-known/openid-configuration` (cached per issuer for an hour, failures not
  cached, 5 s timeout; the document's `issuer` must match, and an https issuer needs an https
  token endpoint) and refreshes with the sign-in client (`client_secret_post`, like Better Auth's
  code exchange). Discovery failures are `transient`/`invalid`, never `auth`.
- **Removal sticks**: `disconnectAccount` sets `profile_settings.calendar_from_sign_in = false`
  in the same transaction; sign-ins then skip it, and a sign-in that was already connecting
  removes what it created. Availability > Calendars offers **Turn on** (sets it back, then signs in
  again) and, when nothing is connected after a sign-in, **Sign in again**.
- INT-012 applies unchanged; the email says that signing in again reconnects it (`signInWith`).
- Not verified against a live provider here: the integration tests drive a fake OIDC provider
  (rotating refresh tokens, reuse detection) and an in-memory CalDAV server that only accepts
  the provider's current access tokens (`tests/integration/oidc-caldav.int.test.ts`).

### Delegation credentials (INT-020)

Decision and trade-offs: [ADR-0021](../adr/0021-delegation-credentials.md). An admin adds one
delegation per provider and email domain (Settings > Integrations > Calendars); everyone whose
address is in the domain and proven gets a calendar connection made for them. Proven
(`addressProven` in `features/delegation/server/provision.ts`): the account is verified and not
disabled, and it has no sign-in account row (MeetPad's email links only), a password, Google, or a
SAML provider covering the domain. Microsoft and OIDC alone are not enough: their tenant or
organisation sets the address. An account that stops qualifying loses its delegated connections on
the next provisioning.

- **Table** `delegation_credential`: `provider` (`google`|`microsoft`), lower-case `domain`
  (unique per provider), `client_label` (service account email or app client ID, the only part ever
  shown), `encrypted_payload` (AAD = the row id), `enabled`, `last_checked_at`, `last_error`.
  A person's connection is a `credential` row with `delegation_credential_id` set (ON DELETE
  CASCADE), label = their address, payload `{"delegated":true}`: no token is stored.
- **Token sources** (`lib/integrations/delegation.ts`):
  - Google: the service account key (client email, private key, key id; parsed from the JSON key
    file, `type` must be `service_account`). `googleDelegatedToken` signs an RS256 JWT (`iss` =
    client email, `sub` = the person, `scope` = `GOOGLE_CALENDAR_SCOPES`, `aud` = the token URL,
    one hour) and posts it with `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer` to
    `https://oauth2.googleapis.com/token` (fixed; the file's `token_uri` is ignored).
  - Microsoft: tenant ID, client ID, client secret. `microsoftAppToken` uses the client
    credentials grant for `https://graph.microsoft.com/.default` at
    `login.microsoftonline.com/{tenant}/oauth2/v2.0/token`. The credential handed to the adapter
    carries `mailbox` (never stored), and the adapter calls `/users/{mailbox}/…` instead of `/me/…`.
  - `DelegatedTokenCache` (in memory, per process, at most 5 000 entries) keeps each token until 60
    seconds before it expires, keyed by delegation id, a hash of the sealed key and (Google) the
    person; concurrent callers share one request; failures are not cached.
- **One switch point**: `withCredential` (`features/calendars/server/credentials.ts`) sees
  `delegation_credential_id`, opens the delegation's key, refuses with an `auth` error when the
  delegation is off or gone, and gets the token from the cache instead of refreshing an OAuth
  payload. Every caller (busy times, sync, event writes, listing calendars) is unchanged.
- **Errors**: `DelegationAuthError` (kind `auth`) has a `target`. `person` (Google `invalid_grant`
  for an unknown user, Graph 404 for a missing mailbox) marks only that person's credential invalid.
  `delegation` (key rejected, `unauthorized_client`, wrong secret, Graph 401/403 on the calendar
  list) also writes `delegation_credential.last_error`. Delegated credentials never email the
  person. 5xx and 429 map to `transient` and `rate_limited` as elsewhere.
- **Provisioning** (`features/delegation/server/provision.ts`, queue `delegation.provision`): a
  `{delegationId}` job fans out one `{userId}` job per person in the domain
  (`lower(split_part(email,'@',2))`); a `{userId}` job runs `provisionPerson`: drop stale delegated
  rows (other address, other or deleted delegation), skip a delegation whose account the person
  connected themselves (same provider and address, any case), create or reuse the row, list
  calendars (`reconcileCalendars`), turn conflict checking on, set the primary writable calendar as
  destination only if there is none. Idempotent; transient errors rethrow for pg-boss retries.
  Triggers: add, turn on, new key, a passing **Check**, and Better Auth's user `create`/`update`
  hooks (`onUserChanged`, enqueued after the response when `needsProvisioning` says so).
- **Turn off / remove**: off marks every connection invalid with "Your organization turned this
  calendar connection off." and keeps calendars and choices; on clears it and provisions again.
  Remove deletes the row; the cascade removes credentials and calendars, then each person's
  destination is re-picked (`ensureDestination`).
- **Own OAuth wins**: connecting the same account with OAuth turns a delegated row into the
  person's own (`delegation_credential_id = NULL`), keeping its calendars. Delegated rows can't be
  disconnected by the person (`ConnectionError("DELEGATED")`).
- **Service** (`features/delegation/server/service.ts`): list, add (zod, key sealed, audit
  `delegation.added`), update (new key and/or enabled, audit `delegation.updated`), remove (audit
  `delegation.removed` with the people count), check (mint a fresh token for one address in the
  domain and list calendars; stores `last_checked_at` and `last_error`). Each takes an actor and
  throws `FORBIDDEN` unless it is an instance admin. Audit data never holds the key.
- Not verified against live providers here: the tests drive a fake Google token endpoint that
  checks the JWT signature with the service account's public key and a fake Microsoft tenant
  (`tests/integration/delegation.int.test.ts`, `lib/integrations/delegation.test.ts`).

### ICS feed, read-only (M2)

- User pastes a secret `.ics` URL (e.g. from a work calendar that cannot be connected).
- `getBusy` downloads (max 5 MB, 10 s timeout, SSRF-safe), expands recurrences in the window,
  caches for 15 min. No write support; cannot be a destination calendar.

### Zoom (M2)

- OAuth app (user-managed). Scopes: `meeting:write`, `meeting:read`, `user:read`.
- `createMeeting` = `POST /users/me/meetings` (type 2, scheduled), `deleteMeeting` on cancel,
  `updateMeeting` on reschedule.

### Jitsi and custom link (M1/M2)

- Jitsi needs no credential: meeting URL = `${JITSI_BASE_URL ?? 'https://meet.jit.si'}/${slug}-${random}`.
- "Link" location is a static URL entered by the host (Whereby room, own Jitsi, etc.).

### Own meeting server (INT-016)

- For operators who run their own video (e.g. LiveKit Meet) behind a small rooms API. Configured
  once per instance (`MEETING_SERVER_URL`, `MEETING_SERVER_SECRET`, `MEETING_SERVER_NAME`), so it
  needs no per-user credential; the location kind is `meeting_server` and is offered only when set.
- `booking.process` creates the room before the calendar event (like Zoom), so the link is in the
  event and the emails, and stores it as the booking's location. Reschedules `PATCH` the same room;
  cancellations `DELETE` it (404 counts as gone). References have `provider = "meeting_server"`
  and no credential.
- Contract, all with `Authorization: Bearer <secret>` and ISO 8601 UTC times:
  `POST /rooms {bookingUid, title, startTime, endTime, owner}` → `201/200 {id, url}` (idempotent per
  `bookingUid`); `PATCH /rooms/{id} {title, startTime, endTime, owner}` → `200`; `DELETE /rooms/{id}` → `204`.
  Only an http(s) `url` is accepted. 5xx and timeouts are retried; 401/403 are configuration errors.
- `owner` is the id of the organization the room is for (never its name), so the meeting server can
  limit the people in one organization's calls. It goes with every change too, so a room made
  before owners gets one when its booking moves. It is left out where the id is not 1 to 128
  letters, digits and `. _ : @ -`; a meeting server that predates owners ignores it.
- The URL is the operator's (often a private Docker network), so it uses the plain provider fetch,
  not the SSRF-safe one meant for user-supplied URLs.

### Stripe Checkout (PAY-001…005)

What was built ([ADR-0016](../adr/0016-payments-adapter.md)); the draft's per-user Stripe Connect,
`/api/webhooks/stripe` route and `payment.reconcile` job were not.

- **One account per instance.** `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET` (both or neither) win
  over the keys an administrator saves under **Settings > Payments** (`payment_settings`, sealed with
  `ENCRYPTION_KEY`). `features/payments/server/config.ts` (`loadPaymentConfig`) resolves it per
  request and per job. Stripe Connect (an account per user or team) is not built.
- **Adapter.** Payments have their own contract, `PaymentAdapter` in `lib/payments/types.ts`
  (`createCheckout`, `getCheckout`, `expireCheckout`, `parseWebhook`, `refund`, `keyMode`), not the
  per-credential `ProviderDefinition` above. `lib/payments/stripe.ts` implements it with plain
  `fetch` (no SDK), form-encoded, reading only fields stable across API versions. Errors are
  `PaymentProviderError` (`retryable` for network, 5xx and 429). `STRIPE_API_BASE` points it at
  stripe-mock or the E2E fake.
- **Flow.**
  1. The booker submits the form of a paid event type. The booking is inserted as
     `awaiting_payment` with active `booking_host` rows, so the slot is held. In the same
     transaction `holdForPayment` writes a `pending` `payment` row (`hold_until`, no checkout yet)
     and queues `payment.expire` at `hold_until` (`PAYMENT_HOLD_MINUTES`, default 15), so every hold
     ends even if the checkout never opens. No emails, calendar events or webhooks yet.
  2. `startCheckout` creates a Checkout Session (`mode=payment`, one line item with the event type's
     title and price, `customer_email`, `metadata[bookingUid|paymentId]`,
     `excluded_payment_method_types` for methods that settle days later (bank debits, US/NZ bank
     accounts, Boleto, OXXO, Konbini, Sofort, `customer_balance`), idempotency key
     `checkout:<paymentId>`, `success_url` = the booking page with `&paid=1`, `cancel_url` = the
     booking page) and records its id and URL on the row. The booker is redirected to Stripe. If
     Stripe refuses or can't be reached, the payment is `failed`, the booking is released at once
     and the form says "Payment couldn't be started".
  3. `POST /api/payments/stripe/webhook/{organization}` (ADR-0023: the path names the organization,
     whose own webhook secret is used) verifies `Stripe-Signature` over the raw body (HMAC-SHA256,
     300 s tolerance) and acts on:

     | Stripe event | MeetPad |
     |---|---|
     | `checkout.session.completed` (`payment_status=paid`) | Confirm: `accepted`, or `pending` when the host confirms bookings; then `booking.process` runs the usual effects and fires `BOOKING_PAID` |
     | `checkout.session.completed` (unpaid: a method that settles later) | Ignored; the hold stays until the result comes |
     | `checkout.session.async_payment_succeeded` | Confirm, as above |
     | `checkout.session.async_payment_failed` | Payment `failed`, slot released |
     | `checkout.session.expired` | Payment `expired`, slot released |
     | `charge.refunded` | Mirror a refund made in the Stripe dashboard (`refunded_amount`) |

     Replies: `200` once handled or ignored, `400` for a bad signature, `404` when payments are not
     configured. Duplicates are harmless (the payment row is locked and checked).
  4. `payment.expire` at the end of the hold asks Stripe for the session (a late or lost webhook
     still confirms; a checkout finished with a method that settles later is `processing` and keeps
     its hold until Stripe reports the outcome), expires it, asks again, and only then releases the booking: `cancelled` by
     `system`, no emails. The session's own `expires_at` is a minute after the hold, within the
     30 minutes to 24 hours Stripe accepts, so MeetPad (not Stripe) ends it; with a hold under 30
     minutes MeetPad expires the session early itself.
  5. A payment confirmed for a booking that is no longer `awaiting_payment` (released, or cancelled
     by the booker) is refunded in full.
- **Cancel, decline, refund.** `booking.process` for a cancelled or declined paid booking calls
  `decideRefund`: one transaction locks the payment, computes the amount (`lib/payments/money.ts`
  `refundAmount`: the event type's `refund_policy` for the booker's own cancellation; hosts,
  declines and the system always refund in full), raises `refunded_amount` to it and queues
  `payment.refund`. The job sends what Stripe hasn't refunded yet (`refunded_amount` −
  `provider_refunded_amount`) with the idempotency key `refund:<paymentId>:<refunded_amount>`, so a
  retry never refunds twice; a refund already made in the Stripe dashboard counts towards it. A
  booking cancelled before it was paid gets its checkout closed (`payment.expire` right away) and
  no emails.
- **Reschedule** moves the paid `payment` row to the new booking (`carryPayment`); nothing is
  charged again. A booking still `awaiting_payment` can't be rescheduled, only cancelled. Bookings a host makes for someone (REST API, booking any time) are never
  `awaiting_payment`.
- **Limits.** `PAYMENT_HOLD_MINUTES` 5–1380 (a Checkout Session lasts 24 h at most); one price for all durations; no seats or recurring bookings on paid event types;
  18 currencies with Stripe's minimum charge each (`CURRENCIES` in `lib/payments/money.ts`).
- **Tests.** `lib/payments/stripe.test.ts` (requests, signatures, event mapping),
  `lib/payments/money.test.ts`, `tests/integration/stripe-contract.int.test.ts` (every request
  against stripe-mock), `tests/integration/payments.int.test.ts` (the lifecycle against the
  in-memory fake in `tests/integration/fakes/stripe.ts`), `tests/e2e/payments.spec.ts` (the
  booking page against the same fake served by `tests/e2e/fake-stripe-server.ts`).

## Sync strategy

1. **On-demand free/busy** (M2): when slots are requested, fetch busy intervals for each
   `connected_calendar` with `check_conflicts = true` for the requested window, cache in
   `calendar_busy_cache` for 2 minutes. Parallel fetch with 4 s timeout; stale cache on timeout;
   fail closed if nothing cached ([availability-engine.md](./availability-engine.md#caching-strategy)).
2. **Write-through on booking**: after our own booking is written to the external calendar,
   the cache entry for that window is invalidated.
3. **Push** (M5, optional): Google watch channels and Graph subscriptions invalidate the cache
   immediately, allowing a longer TTL (15 min). Requires a public HTTPS `APP_URL`; disabled
   automatically otherwise.
4. **No full event mirroring.** We store busy intervals, not event titles (titles only appear in
   the owner-only troubleshooter, fetched live).

## M2 implementation notes

What was built, and where it differs from the draft above:

| Area | Implementation |
|---|---|
| Adapters | `lib/integrations/{google,microsoft,zoom,caldav}.ts`, plain `fetch` (no SDKs); registry is a typed map (`registry.ts`). `getBusy` also takes the host's time zone for floating/all-day values. |
| Google busy | `events.list` (`singleEvents=true`) instead of `freeBusy`, because event ids are needed to recognize our own events. Create uses a deterministic event id derived from the booking iCal UID (idempotent retries; 409 → read back). `sendUpdates=none`. All-day events are read in the host's zone; events the user declined don't block. |
| Microsoft | `calendarView` with `Prefer: outlook.timezone="UTC"`; `showAs` busy/oof/tentative/workingElsewhere/unknown block. **Events are created without attendees** (Outlook would send its own invitations); attendees are listed in the body. `transactionId` = iCal UID for idempotency. |
| CalDAV | `tsdav` with the SSRF-safe fetch injected; `calendar-query` + local expansion with `ical.js` (RRULE/EXDATE/RECURRENCE-ID, VTIMEZONE, IANA fallback, all-day in host zone). Objects are stored as `<uid>.ics` without `METHOD`; 412 on create → update. Recurrence expansion has a per-call budget and fails closed for what it can't expand. https is required unless private networks are allowed. Verified against Radicale (Testcontainers + E2E). |
| ICS feed | Read-only; validated on connect by parsing it. The feed URL is a secret: it lives only in the encrypted credential; the calendar row's `external_id` is the constant `feed`. Labels are `host · sha256(url)[0..8]`. |
| Connect | The credential is verified (calendar list) **before** anything is written, so a failed reconnect never replaces a working credential. One credential per (user, provider, label) — unique index + upsert. An empty calendar list from a provider never deletes existing calendars. |
| SSRF | User-supplied URLs (CalDAV, ICS) go through `createSafeFetch`: private/loopback/link-local/NAT64/6to4/documentation ranges blocked before the request **and again in the socket's DNS lookup** (undici `Agent`, defeats DNS rebinding); every redirect re-checked; `Authorization`/cookies dropped on cross-origin redirects; timeout and size cap. |
| Credentials | AES-256-GCM with **the row id as AAD** (`credential.encrypted_payload`), refresh under `pg_advisory_xact_lock('credential:<id>')`; an `auth` error marks `invalid_at`, emails the owner once, and the calendar is skipped (never fails closed); other failures fail closed and, after 30 minutes, are shown and emailed as "can't be read" (`unreadable_since`). |
| OAuth | `/api/integrations/[provider]/connect` → PKCE + state in an encrypted, HttpOnly, 10-minute cookie bound to the signed-in user → `/callback` verifies state/provider/user, exchanges the code, stores the credential. Microsoft endpoints use `MICROSOFT_TENANT_ID`. |
| Busy cache | `calendar_busy_cache` per calendar and exact window; any fresher row covering a smaller window is reused. Windows are snapped to whole UTC days (slot display is also clamped to now−1 day … now+2 years) so arbitrary client windows share entries. TTL 2 min (Google/Microsoft), 5 min (CalDAV/ICS); booking and holding accept at most 30 s old data. Stale data (≤ 6 h) on provider errors; **fail closed** (whole window busy) otherwise. Own events (by `booking_reference.external_id` or `<icalUid>@<APP_URL host>`) are filtered out. Pruned daily by the maintenance job. |
| Side effects | `booking.process` job, **enqueued inside the booking transaction** (`fromDrizzle(tx)`), runs calendar/meeting sync first and then queues the emails, so Meet/Teams/Zoom links are in the invitation. Cancellations enqueue the same job inside the cancelling transaction. The job is idempotent: existing references are reused or retried in place, reschedules adopt the references of the whole reschedule chain, transient provider errors throw so pg-boss retries (emails wait for the last attempt at most), email jobs get deterministic ids (no duplicates on retry), and a booking cancelled before or during the sync gets nothing created (or it is removed again). |
| Locations | `event_type_location` (EVT-008); Jitsi rooms are generated per booking (`JITSI_BASE_URL`); `phone_attendee` collects an E.164 number; Meet/Teams need the destination calendar of that provider, Zoom a connected Zoom account. |
| Hot path (NFR-001) | Slot display only: host/event type/schedule cached 10 s per process (cleared by the host's own saves in that process), external busy memoized 5 s, in-process per-IP limiter. Booking and holding always re-read everything. |

Not verified end to end: live Google, Microsoft and Zoom accounts (requires registered OAuth apps). Their request/response contracts are covered by `lib/integrations/providers.test.ts`, and the full sync logic by `tests/integration/calendars.int.test.ts` against in-memory fakes.

## Checklist: adding a new integration

1. Create `lib/integrations/<provider>/index.ts` exporting a `ProviderDefinition`.
2. Implement only the interfaces it supports; unit test against recorded HTTP fixtures (msw).
3. Define `credentialSchema` (Zod) and the auth type; add env vars to `lib/env.ts` (optional,
   provider hidden when missing) and to [self-hosting.md](./self-hosting.md#environment-variables).
4. Register it in `lib/integrations/registry.ts` (one line).
5. Add its location kind to `event_type_location.kind` enum if it is conferencing (migration).
6. Map provider errors to `IntegrationError` kinds; honor rate-limit headers.
7. Route all user-supplied URLs through `SafeFetch`.
8. Add icon (`public/integrations/<provider>.svg`), i18n strings (en, tr), setup docs in
   `docs/04-development/`.
9. Add an integration test (container or sandbox account) and an entry in the compatibility matrix.
10. Security review: scopes minimal, tokens encrypted, nothing logged.
