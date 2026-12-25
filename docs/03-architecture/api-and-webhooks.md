# API and webhooks

Public REST API `/api/v1`, apps that act for a person, versioning and envelope conventions,
outgoing webhooks and embed events.

Last updated: 2026-12-07

> **Status:** the REST API, apps, webhooks, signatures, delivery log and embed events described
> below are shipped. The booking pages use two internal, unversioned endpoints
> (`/api/public/slots`, `/api/public/captcha`) and Server Actions; they are not a stable API.

## Who calls the API

Only **apps** call `/api/v1`. An administrator installs an app in **Administration > Integrations >
Apps** with a name and its scopes. The app then acts for one person per request, named in the
`Meetpad-Act-As` header, with that person's rights as a member and as the manager of the teams they
manage, and **never with admin rights**, even when the person is an admin. There are no personal
API keys, no connect flow and no OAuth consent.

Route handlers (`app/api/v1/**/route.ts`) are thin: authenticate, check the scope, validate (Zod),
then call the same `features/*/server/*` services the UI's Server Actions use, which make every
permission check ([system-overview.md](./system-overview.md#module-boundaries-and-dependency-rules)).
Code: `app/api/v1/**`, `features/api/server/*`, `lib/api/*`, `features/apps/server/*`.

## Apps and acting for a person

**Install.** The admin names the app and ticks its scopes (none is preselected). MeetPad shows the
secret once, as `mp_app_<appId>_<secret>`, where the secret is 32 random bytes in base64url. Only
its SHA-256 is stored (`app.secret_hash`). Secrets issued before 0.21 start with `lc_app_` and are
still accepted.

**Change.** On the app's page the admin can rename it and tick or untick scopes (at least one
stays). The scopes are read from `app` on every request, so a change applies from the app's next
request with the same secret; a revoked app cannot be changed. Each change is in the audit log as
`app.updated` with the old and new values.

**A request** carries two headers:

```text
Authorization: Bearer mp_app_<appId>_<secret>
Meetpad-Act-As: <the person's OIDC subject, or the verified email address of their account>
```

The older header name `LibreCal-Act-As` from before the project was renamed to MeetPad is still
accepted.

`findCaller` in `lib/api/auth.ts` matches the token's shape, loads the app by id, compares hashes
in constant time and refuses a revoked app. It then resolves the person: an OIDC subject is matched
only against the single sign-on provider's accounts (never across social providers), and an email
address only against an account whose email is verified. The audience is every active account.

| Case | Answer |
|---|---|
| No `Meetpad-Act-As` header | 400, `error.code` `validation_failed`, `error.reason` `act_as_required` |
| Unknown person, a value matching more than one account, or a disabled account | 403, `error.code` `forbidden`, `error.reason` `not_in_app_audience` (one body for all, so callers can't list accounts) |
| Unknown, revoked or rotated secret | 401 `unauthorized` |
| The app lacks the operation's scope | 403 `forbidden` |
| Otherwise | the request runs as that person, with the app's scopes, with member and manager rights only |

**Never admin.** The caller carries a `viaApp` mark. Team checks, admin checks and the webhook
service treat an acted-for admin as a member who manages the teams they manage, so one leaked
secret never becomes admin. Operations that need an admin (creating, renaming or deleting a team,
adding or removing members, making managers, invitations) answer 403 through an app: they are
UI-only in practice.

**Rotate and revoke.** **Rotate secret** issues a new secret and invalidates the old one at once,
with no grace period. **Revoke** stops the app for good. Disabling an account stops every app
acting for it.

**Audit.** `app_usage.last_used_at` (per app and person) is written when the stored value is more
than 60 s old; each person's **Settings > Integrations** shows it. Every write through an app (any method
but GET, HEAD and OPTIONS) that reaches its handler adds an `app_request` row: app, person, method,
path, status and time. The app's page lists the latest 100; the maintenance job deletes rows older
than 90 days. Requests refused before the handler (401, 400, 403 for a scope, 429) are not logged.

`GET /api/v1/me` answers who the request acts for, with the app's name and scopes.

### What an integrator changes (from personal keys and the connect flow)

Anything that used `/settings/connect`, `POST /api/v1/connect` or a personal key changes like this:

1. Drop the connect flow: no `POST /api/v1/connect`, no `/api/v1/connect/poll`, no
   `/settings/connect/<token>` link, and no per-person key capture. `DELETE /api/v1/me/key` is
   gone; disconnecting is the admin's **Revoke**.
2. Take the app secret from configuration: the server's admin installs the app in MeetPad and
   enters the secret in the integrator's server-side settings. The secret can act for every
   active account, so it lives in a server-side proxy, never in a browser.
3. Send `Authorization: Bearer <secret>` and `Meetpad-Act-As: <OIDC sub, or verified email>` on
   every request.
4. Handle 400 `act_as_required`, 403 `not_in_app_audience`, and 401 (revoked or rotated).
5. Stop using the scopes `teams:write`, `webhooks:read` and `webhooks:write` and the
   `/api/v1/webhooks` routes. Webhooks are set up by an admin in the UI.

### Scopes

| Scope | Allows |
|---|---|
| `profile:read` | `GET /me`: name, email, username, time zone, booking page |
| `event_types:read` | the person's event types, and team event types they host |
| `event_types:write` | create, change and delete their event types, and the event types of teams they manage (hosts too) |
| `links:write` | one-time booking links on their own event types |
| `bookings:read` | bookings they host |
| `bookings:write` | confirm, reject, cancel, ask for a new time, mark no-shows, reassign (to team members) |
| `bookings:create` | book, reschedule, reserve and release times, change a location, add guests |
| `meetings:write` | meeting rooms (on the own meeting server, the person's Zoom or Jitsi) |
| `schedules:read` / `schedules:write` | schedules, out-of-office entries, booking limits; and the limits of teams they manage |
| `slots:read` | open times on event types they can book |
| `teams:members:read` | the teams they manage, with members, managers and team event types |
| `teams:read` | the bookings of teams they manage |
| `routing_forms:read` | their routing forms and responses, and those of teams they manage |
| `workflows:read` | their workflows |

Removed in 0.11: `teams:write`, `webhooks:read`, `webhooks:write`.

## Operations

The OpenAPI document (`/api/v1/openapi.json`, below) describes every operation with its body and
answers. In short:

| Area | Operations | Scope |
|---|---|---|
| Me | `GET /me`; `GET, PUT /me/booking-limits` | `profile:read`; `schedules:read` / `schedules:write` |
| Event types | `GET, POST /event-types`; `GET, PATCH, DELETE /event-types/{id}`; `POST /event-types/{id}/one-time-links` | `event_types:read` / `event_types:write`; `links:write` |
| Schedules | `GET, POST /schedules`; `GET, PATCH, DELETE /schedules/{id}` | `schedules:read` / `schedules:write` |
| Out of office | `GET, POST /ooo`; `PATCH, DELETE /ooo/{id}`. `subjectId` acts for a member of a team the person manages. Days are the subject's, in their profile time zone: an entry that ends before today is `validation_failed`; an entry may start on a day already over (an absence recorded late), and a change may move its first day to another such day; a change keeps a last day already over only unchanged (a notes-only change to an ended entry saves). A change that sends the days back as they are keeps the stored instants | `schedules:read` / `schedules:write` |
| Slots | `GET /slots`; `POST /slots/reservations`; `DELETE /slots/reservations/{uid}` | `slots:read`; `bookings:create` |
| Bookings | `GET /bookings` (`from`, `to`, `status`, `updatedSince`, `limit`, `cursor`); `GET /bookings/{uid}` | `bookings:read` |
| | `POST /bookings` (`Idempotency-Key`); `POST /bookings/{uid}/reschedule`, `/guests`; `PATCH /bookings/{uid}/location` | `bookings:create` |
| | `POST /bookings/{uid}/confirm`, `/reject`, `/cancel`, `/reschedule-request`, `/no-show`, `/reassign` | `bookings:write` |
| Meetings | `GET, POST /meetings`; `GET, PATCH, DELETE /meetings/{id}` | `meetings:write` |
| Teams | `GET /teams` (the teams the person manages); `GET /teams/{id}`, `/teams/{id}/memberships` | `teams:members:read` |
| | `PATCH /teams/{id}`: a manager may send the limits; any other field is the team's identity and needs an admin | `schedules:write` |
| | `POST /teams`, `DELETE /teams/{id}`, `GET, POST /teams/{id}/invitations`, `DELETE /teams/{id}/invitations/{id}`, `PATCH, DELETE /teams/{id}/memberships/{userId}` | admin only: 403 through an app |
| Team event types | `GET /teams/{id}/event-types`, `GET .../{eventTypeId}` (managers, or a host for the ones they host); `POST`, `PATCH`, `DELETE`, `PUT .../hosts` (managers; hosts must be in the team; on a managed type they are the members who get a copy, and one already on its address is a `conflict`) | `teams:members:read`; `event_types:write` |
| Team bookings | `GET /teams/{id}/bookings` (`member` narrows to one host) | `teams:read` |
| Routing forms | `GET /routing-forms`, `/routing-forms/{id}`, `/routing-forms/{id}/responses` | `routing_forms:read` |
| Workflows | `GET /workflows` | `workflows:read` |

Removed in 0.11: `POST /connect`, `POST /connect/poll`, `DELETE /me/key`, and every
`/webhooks` route (list, create, read, change, delete, deliveries, redeliver, ping).
Memberships and invitations no longer carry `role`; memberships carry `isManager`.

### Meeting rooms (INT-018)

`POST /api/v1/meetings` makes a room on a video service and keeps it in `api_meeting`. The service
is the own meeting server (INT-016) when one is set up, else the person's connected Zoom, else Jitsi
(`JITSI_BASE_URL`); an app may ask for one with `kind` (`meeting_server`, `zoom`, `jitsi`), and gets
501 `not_configured` when the site can't make that kind. The meeting server gets the booking uid
`api_<id>` (it gives the same room back for the same uid); Zoom makes the meeting with the person's
credential; a Jitsi room is only a link, `<JITSI_BASE_URL>/room-<random>`. The answer is
`{id, url, title, start, end, kind, label, createdAt}`: `label` is the service by name
(`MEETING_SERVER_NAME` for the own server). Google Meet and Teams rooms are not offered: they would
put an event in the person's Google or Microsoft calendar.

Rooms last at most 24 hours and may start up to 15 minutes in the past; at most 200 open rooms per
person. Rooms of bookings stay with their bookings and are not reachable here. Moving or cancelling
a room moves or cancels it on its service first; a Zoom room whose connection is gone (the person
disconnected Zoom) is moved or cancelled here alone. A meeting server room after the server was
removed answers 501 `not_configured`. When the service is unreachable the answer is 502
`integration_error`. The room is made before its row: if the row can't be written, the room is
taken back; if the process dies in between, the room on the meeting server or Zoom stays unused.

### The booking header (INT-019)

Every email about a booking (scheduled, requested, rejected, cancelled, reschedule requested) has
`X-Meetpad-Booking: <uid>`. An app with `bookings:read`, acting for the host, reads the booking
with `GET /api/v1/bookings/{uid}`. The same uid is also sent as `X-OpenCalendar-Booking`, the
header's name from before the project was renamed. That name is deprecated: read `X-Meetpad-Booking`.

### A booking's calendar event

Every booking the API returns (`GET /bookings`, `GET /bookings/{uid}`, team bookings and the
answers of the booking actions) has `calendarUid`: the iCalendar UID of its event in the host's
Google and CalDAV calendars and in the `.ics` files of its emails (so also in the calendars of
attendees who add the invitation). An app that shows both a person's calendar and their bookings
matches the two on this value; it needs no knowledge of the server's host. A Microsoft 365
calendar is the exception: Graph gives the event its own UID (MeetPad sends its own only as the
create's `transactionId`), so `calendarUid` does not match events there. The UID is the
server's, the same for every organization (`ICAL_UID_DOMAIN`, else `APP_URL`'s host; ADR-0023).
A booking moved to another time keeps its UID, so the booking it replaced (cancelled,
`rescheduled: true`) carries the same one: match the booking that is not cancelled.

## Versioning policy

- Major version in the URL: `/api/v1`. A `/api/v2` is only created for breaking changes, and
  `v1` then stays supported for at least **12 months** with `Deprecation` and `Sunset` headers.
- Within `v1`, changes are **additive only**: new endpoints, new optional request fields, new
  response fields, new enum values in documented open enums (clients must ignore unknown
  fields and tolerate unknown enum values).
- Webhook payloads follow the same rule and carry `"version": 1` (a number, see below).
- Changes are recorded in `CHANGELOG.md` under an "API" heading.
- The rule holds from 1.0. Before it, a minor release may still break `v1` and says so in its
  release notes: 0.11 replaced personal keys and the connect flow with apps, and removed the
  webhook routes and three scopes (above).

## Envelope, pagination and errors

Every JSON response uses `{ data, error, meta }`:

```json
{ "data": [ { "uid": "bk_3F9...", "status": "accepted" } ],
  "error": null,
  "meta": { "nextCursor": "eyJpZCI6...", "limit": 50, "requestId": "req_01J..." } }
```

```json
{ "data": null,
  "error": { "code": "slot_unavailable", "message": "The selected time is no longer available.",
             "details": [ { "path": "start", "issue": "taken" } ] },
  "meta": { "requestId": "req_01J..." } }
```

- **Pagination**: cursor-based (`?limit=50&cursor=...`, max 100), cursor is an opaque base64 of
  `(sort_key, id)`. No offset pagination.
- **Times**: ISO 8601 UTC with `Z` in responses; requests accept any offset. Time zones are IANA names.
- **Error codes** (stable strings) with HTTP status: `validation_failed` 400, `unauthorized` 401,
  `forbidden` 403, `booking_paused` 403, `not_found` 404, `slot_unavailable` 409, `idempotency_conflict` 409,
  `rate_limited` 429, `integration_error` 502, `internal` 500. Internal messages are never leaked.
- `booking_paused`: the organization takes no new bookings until billing is added (hosted self-serve,
  ADR-0024). Creating and rescheduling a booking, asking the attendee for a new time, the open times
  and slot reservations answer it. Reading, cancelling, confirming and declining bookings still work. It is not
  kept for an `Idempotency-Key`, so the same request goes through once booking is open again.
- `Idempotency-Key` on POST creates: same key + same body returns the original response for 24 h;
  same key + different body returns `idempotency_conflict`.

## Rate limiting

- `/api/v1` counts per app and person: 120 requests a minute for each pair, so one busy person
  doesn't slow an app down for everyone else.
- The public booking pages' endpoints are limited per IP (and per attendee email for bookings).
- Responses include `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`; 429 adds `Retry-After`.

## OpenAPI

- Request/response schemas are Zod schemas in `features/*/schemas.ts`. A registry built with
  `@asteasolutions/zod-to-openapi` (or Zod 4's native JSON Schema output) produces
  `openapi.json` at build time; it is also served at `/api/v1/openapi.json` and rendered at `/docs/api`.
- CI fails if the generated spec changes in a non-additive way without a version bump
  (spec diff with `oasdiff`).

## Webhooks

Code: `features/webhooks` (payload schema, signing, scoped queries, service, emitters,
`webhook.deliver` worker). Only admins create, change, test and delete webhooks, in
**Administration > Integrations > Webhooks** (`/admin/integrations`, one page per webhook at
`/admin/integrations/webhooks/{id}`). There is no webhook API. Every service call checks for an
admin who is not acting through an app. Each person's **Settings > Integrations** lists, read only, the
active webhooks that receive their bookings (scope and address host only).

### Triggers

| Trigger | Fired when |
|---|---|
| `BOOKING_CREATED` | Booking accepted (no confirmation needed, or host accepted it) |
| `BOOKING_REQUESTED` | Booking created that needs host confirmation |
| `BOOKING_REJECTED` | Host declines a requested booking |
| `BOOKING_RESCHEDULED` | Booking moved (the new booking; payload includes `rescheduledFromUid`) |
| `BOOKING_CANCELLED` | Cancelled by attendee, host or system |
| `BOOKING_REASSIGNED` | A round-robin booking moved to another host |
| `BOOKING_NO_SHOW_UPDATED` | Attendee or host no-show flag changed |
| `LOCATION_UPDATED` | A booking's location changed; the payload carries the previous one |
| `MEETING_STARTED` | Delayed job at the booking's start time |
| `MEETING_ENDED` | Delayed job at the booking's end time (skipped if cancelled/moved) |
| `OOO_CREATED` | An out-of-office entry was created |
| `FORM_SUBMITTED` | Routing form response stored (`submitResponse`, after the response row exists) |
| `FORM_SUBMITTED_NO_EVENT` | A routing form sent the visitor to an event type, but no booking followed |
| `ROUTING_FORM_FALLBACK_HIT` | A response matched no rule and used the fallback |
| `BOOKING_PAID` | A paid booking's payment was confirmed (PAY-005). Fires next to `BOOKING_CREATED` (or `BOOKING_REQUESTED` when the host confirms bookings); the payload's `payment.status` is `paid` |
| `PING` | **Send test** on the webhook's page (only to that webhook) |

### Scopes

A webhook has exactly one scope (the check `webhook_one_scope` allows at most one of
`instance_wide`, `team_id` and `event_type_id`; with none, it is a person's):

| Scope | Columns | Fires for |
|---|---|---|
| Organization | `instance_wide = true` | Every booking, every routing form response and every out-of-office entry |
| Team | `team_id` | Bookings of the team's event types and of managed copies whose template belongs to the team, responses to the team's routing forms, and out-of-office entries of its members |
| Person | `owner_user_id` only | Bookings of the person's own (non-team) event types, responses to their own routing forms, and their out-of-office entries |
| Event type | `event_type_id` | Bookings of that event type and, for a managed template, of its copies (no form events) |

A booking of a team event type never reaches the host's person-scope webhooks, only the team's. A
managed copy is the member's own event type, so their person-scope webhooks fire for it too, next
to the team's. Each webhook lists the triggers it wants; paused webhooks (`active = false`) receive
nothing except **Send test**. Workflow steps of kind `webhook` post booking data to a URL as well,
so only admins create or change them.

### Payload (version 1)

Every delivery is a JSON `POST` with this envelope. The Zod schema in
`features/webhooks/payload.ts` (`webhookEnvelopeSchema`) is the source of truth.

```json
{
  "version": 1,
  "id": "3f0c2a4e-8a51-4c52-9d0e-1f6f3b2d9c11",
  "trigger": "BOOKING_CREATED",
  "createdAt": "2026-10-05T12:00:03.000Z",
  "payload": {
    "booking": {
      "uid": "hTq3...",
      "title": "Intro call between Deniz and Ada",
      "status": "accepted",
      "start": "2026-10-07T13:00:00.000Z",
      "end": "2026-10-07T13:30:00.000Z",
      "timeZone": "Europe/Istanbul",
      "location": { "kind": "google_meet", "value": "https://meet.google.com/..." },
      "responses": { "company": "Acme" },
      "utm": { "utm_source": "newsletter" },
      "noShow": { "host": false },
      "eventType": { "id": "…", "slug": "intro-call", "title": "Intro call" },
      "organizer": { "name": "Deniz", "email": "deniz@example.com", "timeZone": "Europe/Istanbul", "username": "deniz" },
      "attendees": [
        { "name": "Ada", "email": "ada@example.com", "timeZone": "Europe/London", "locale": "en", "noShow": false, "isGuest": false }
      ]
    }
  }
}
```

| Field | Type | Notes |
|---|---|---|
| `version` | `1` | Payload version; breaking changes get a new version (per subscription `payloadVersion`). |
| `id` | string | Delivery id, also sent as `X-Meetpad-Delivery`. Stable across retries: de-duplicate on it. |
| `trigger` | string | One of the triggers above. |
| `createdAt` | ISO 8601 | When the event was emitted. |
| `payload.booking.status` | `accepted` \| `pending` \| `awaiting_payment` \| `cancelled` \| `rejected` | Webhooks fire only once a paid booking is paid, so `awaiting_payment` is rare in deliveries. |
| `payload.booking.location` | `{ kind, value }` \| `null` | `kind` is the location type (`link`, `in_person`, `phone`, `google_meet`, `zoom`, …); `value` may be `null`. |
| `payload.booking.responses` | object | Booking question answers by question key (string, string[], boolean or number). |
| `payload.booking.utm` | object \| `null` | `utm_*` parameters from the booking page. |
| `payload.booking.rescheduledFromUid` | string, optional | Present on the new booking of a reschedule. |
| `payload.booking.cancellation` | `{ by, reason }`, optional | Present when `status` is `cancelled`; `by` is `attendee`, `host`, `system` or `null`. |
| `payload.booking.rejectionReason` | string, optional | Present when `status` is `rejected` and a reason was given. |
| `payload.booking.payment` | object, optional | Present for bookings of paid event types (PAY-005): `{ amount, currency, status, refundedAmount }`. `amount` and `refundedAmount` are integers in minor units (cents), `currency` is ISO 4217 upper case, `status` is `pending`, `paid`, `partially_refunded`, `refunded`, `expired` or `failed`. |

A paid booking's deliveries carry its payment, for example after a booker's late cancellation under
a 50 % policy:

```json
"payment": { "amount": 5000, "currency": "EUR", "status": "partially_refunded", "refundedAmount": 2500 }
```

An unpaid hold that runs out is released without `BOOKING_CANCELLED`: nothing was announced for it.
Refunds made later (a cancellation, or in the Stripe dashboard) show in the `payment` object of the
next delivery; there is no separate refund trigger.

`FORM_SUBMITTED` deliveries use the same envelope (`version`, `id`, `trigger`, `createdAt`) with
this payload; `matchedRuleId` is `null` when the fallback applied and `action` is the resolved
routing action (`event_type`, `external_url` or `message`):

```json
"payload": {
  "form": { "id": "…", "name": "Contact" },
  "response": {
    "id": "…",
    "answers": { "team": "sales", "tags": ["a"] },
    "matchedRuleId": "r-sales",
    "action": { "kind": "event_type", "eventTypeId": "…" },
    "submittedAt": "2026-10-05T12:00:01.000Z"
  }
}
```

`PING` deliveries carry `"payload": { "ping": true, "webhookId": "…" }`. Manage-link tokens and
their hashes are never included. New optional fields may be added within version 1; receivers
should ignore unknown fields. Delivery order is not guaranteed; payloads carry full state, not
deltas.

### Signature

Headers on every delivery:

```text
Content-Type: application/json
User-Agent: Meetpad-Webhooks/1 OpenCalendar-Webhooks/1
X-Meetpad-Event: BOOKING_CREATED
X-Meetpad-Delivery: 3f0c2a4e-8a51-4c52-9d0e-1f6f3b2d9c11
X-Meetpad-Signature: t=1791201603,v1=5f2b...e9
X-OpenCalendar-Event: BOOKING_CREATED
X-OpenCalendar-Delivery: 3f0c2a4e-8a51-4c52-9d0e-1f6f3b2d9c11
X-OpenCalendar-Signature: t=1791201603,v1=5f2b...e9
```

**Deprecated: the `X-OpenCalendar-*` headers.** The project was called OpenCalendar, then
LibreCal, now MeetPad. Every delivery still carries the `X-OpenCalendar-*` headers with the same
values as the `X-Meetpad-*` ones, so receivers that verify `X-OpenCalendar-Signature` keep
working. New receivers should read the `X-Meetpad-*` headers; move existing ones over when
convenient, since the old names will be dropped in a future major version, announced in the
changelog. The User-Agent carries both product names, so a receiver that matches on either still
recognizes the sender. Custom headers (API-014) cannot start with `X-Meetpad-` or `X-OpenCalendar-`.

- `v1 = hex(HMAC-SHA256(secret, "<t>.<rawBody>"))`, `t` in Unix seconds. The secret
  (`whsec_` + 32 random bytes, base64url) is generated per subscription, shown once after
  creation or "Roll secret", and stored AES-256-GCM encrypted with the webhook id as AAD.
- Receivers must recompute over the **raw body**, compare in constant time and reject if
  `|now - t| > 300 s` (replay protection). Rolling the secret takes effect immediately.

Verification in Node.js:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyMeetpadSignature(rawBody, header, secret, toleranceSeconds = 300) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=")));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || Math.abs(Date.now() / 1000 - t) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  const given = Buffer.from(parts.v1 ?? "", "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// Express: app.post("/hooks/meetpad", express.raw({ type: "application/json" }), (req, res) => {
//   if (!verifyMeetpadSignature(req.body.toString("utf8"), req.get("X-Meetpad-Signature") ?? "", process.env.MEETPAD_WEBHOOK_SECRET)) return res.sendStatus(401);
//   const event = JSON.parse(req.body); ... res.sendStatus(204);
// });
```

### Delivery and retries

- The emitter (`emitWebhooks`) inserts one `webhook_delivery` row per matching subscription
  with the built payload and enqueues a `webhook.deliver` job (`{ deliveryId }`) for each
  ([ADR-0005](../adr/0005-jobs-pg-boss-no-redis.md)).
- Timeout 10 s; success = any 2xx. Redirects are not followed (a 3xx fails the delivery).
  Only the status is used; response bodies over 64 KiB count as a failure.
- Non-2xx and network errors retry with exponential backoff: `retryLimit: 10`,
  `retryDelay: 60`, `retryBackoff: true`, `retryDelayMax: 6 h`, i.e. 11 attempts over about
  24 h. The last attempt marks the delivery `failed`; blocked (private) targets and redirects
  fail at once without retries.
- `webhook_delivery` keeps status (`pending`/`success`/`failed`), attempts, last response code,
  latency and a short error. The webhook's page shows its latest deliveries (all or failed only)
  with **Retry** for failed ones (re-enqueues the same delivery id).

### SSRF protection

- On save, the URL must be `https` and its host must not resolve to loopback, link-local
  (169.254.0.0/16 incl. cloud metadata), private (RFC 1918, fc00::/7), CGNAT, multicast or
  documentation ranges, for a friendly form error.
- On **every** delivery the SSRF-safe fetch (`lib/integrations/safe-fetch.ts`) resolves again
  and pins the checked address in the socket lookup, so DNS rebinding is refused.
- `WEBHOOK_ALLOW_PRIVATE=true` (server environment) allows private targets and plain `http`,
  e.g. for a LAN n8n.
See [security.md](./security.md#webhook-ssrf).

## Embed events (postMessage)

The embed script (`/embed.js`) creates an iframe to `/embed/{user}/{slug}`. The iframe posts
messages to the parent with `window.parent.postMessage(msg, parentOrigin)`, where `parentOrigin`
comes from the `embedOrigin` query parameter validated against the event owner's allowed embed
domains (if configured) and never `*` for events that carry attendee data.

```ts
type EmbedMessage = { source: "meetpad"; version: 1; type: EmbedEvent; data: Record<string, unknown> };
```

The events, their data and the older source name are in [embeds.md](./embeds.md#events-emb-003).
Attendee PII is not included in outgoing embed messages beyond the booking uid.
