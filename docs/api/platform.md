# Platform API

The platform API lets a hosting control plane manage the organizations on a shared MeetPad server
(`MULTI_TENANT=true`). With it the control plane can create an organization with its first
administrator, change its plan and limits, suspend or cancel it, and read what it uses. It is the
server's operator interface. It is not the per-organization public API (`/api/v1`, see
[API & webhooks](../03-architecture/api-and-webhooks.md)).

A server with one organization has no platform API. Every path below answers `404` there.

## Turning it on

| Variable | Meaning |
| --- | --- |
| `MULTI_TENANT` | `true`. Without it, the platform API does not exist. |
| `PLATFORM_API_TOKEN` | The bearer token the control plane sends, at least 32 characters. Without it, the platform API does not exist. |
| `PLATFORM_BASE_DOMAIN` | Optional. A new organization's host defaults to `{slug}.{PLATFORM_BASE_DOMAIN}`. Without it (or `PLATFORM_BASE_DOMAINS`), each create request names a `host`. |
| `PLATFORM_BASE_DOMAINS` | Optional, instead of `PLATFORM_BASE_DOMAIN`: a base domain per [offer](#offers), `hosted=meetpad.app,soluma=meet.soluma.io`. A new organization's host defaults to `{slug}.{its offer's base domain}`. |
| `PLATFORM_DEFAULT_OFFER` | Optional. The offer of an organization created without one. Default: the first of `PLATFORM_BASE_DOMAINS`. |
| `PLATFORM_SENDERS` | Optional. An offer's sender for its organizations' mail, `hosted=MeetPad <hello@meetpad.app>`; see [self-hosting](../03-architecture/self-hosting.md#offers-a-base-domain-and-sender-each). |
| `PLATFORM_EVENTS_URL` | Optional. An `http(s)` URL that receives [events](#events). Without it, no events are sent. |
| `PLATFORM_EVENTS_SECRET` | The signing secret for events, at least 32 characters. Required when `PLATFORM_EVENTS_URL` is set. |

Generate the token and the secret with, for example, `openssl rand -base64 48`. Keep them out of
version control.

## Authentication and hosts

Every request sends `Authorization: Bearer <PLATFORM_API_TOKEN>`. A missing or wrong token gets
`401`. The server compares tokens in constant time.

The platform API answers only on a host that serves no organization, such as the server's own
address (`APP_URL`) or an internal address that reaches the server. On a host that serves an
organization (`acme.example.com`), `/api/platform/*` answers `404`, so the people of an
organization can never reach it. Any other host name that reaches the server gets through, so
the token is what protects the API: keep it secret, and keep the API on a private network or
behind an allow-list where you can.

Answers are JSON with `Cache-Control: no-store`.

## The organization object

```json
{
  "id": "acme",
  "slug": "acme",
  "name": "Acme",
  "status": "active",
  "statusChangedAt": "2030-03-01T09:00:00.000Z",
  "plan": "team",
  "offer": "hosted",
  "baseDomain": "meet.example.com",
  "seatLimit": 10,
  "smsDailyLimit": 200,
  "customDomains": false,
  "primaryHost": "acme.meet.example.com",
  "hosts": ["acme.meet.example.com"],
  "createdAt": "2030-03-01T09:00:00.000Z",
  "updatedAt": "2030-03-01T09:00:00.000Z"
}
```

| Field | Meaning |
| --- | --- |
| `id`, `slug` | The same value at creation: 2 to 63 lower-case letters, digits and dashes, starting with a letter or digit. The `id` never changes. The operator can change the `slug` with `cli update-organization <id> --slug <slug>` (same rule, unique); `PATCH` does not take it. |
| `status` | `active` serves people. `suspended` and `cancelled` keep every row but serve nobody. Their hosts show an "unavailable" page. |
| `statusChangedAt` | When the status last changed (creation counts). |
| `plan` | A free label for the control plane's own use. MeetPad does not read it. |
| `offer`, `baseDomain` | The [offer](#offers) it is sold under, and that offer's base domain. `offer` is `null` for an organization that has none (one from before 0.34): it follows `PLATFORM_DEFAULT_OFFER`. On a server without offers both are `null`, or `baseDomain` is `PLATFORM_BASE_DOMAIN`. |
| `seatLimit` | The most accounts that may be active at once. `null` means no limit. Disabled accounts do not count. When the limit is reached, sign-ups and turning an account back on are refused. |
| `smsDailyLimit` | The most text messages per day. `null` means only the server's own cap applies. |
| `customDomains` | Whether the organization may be served on a domain of its own. `null` means no limit. Setting it to `false` stops the organization's verified custom domains serving at once (their rows stay, and verifying them again needs a plan that allows them). |
| `primaryHost`, `hosts` | The hosts that serve the organization: its subdomains and its verified custom domains. Links in its emails use the primary host, which the organization's administrator may set to a verified custom domain. |

## Organizations that sign up themselves

With [self-serve sign-up](../03-architecture/self-hosting.md#self-serve-sign-up), organizations also
appear without a request from the control plane. They are ordinary organizations here: they are listed,
read and changed with the same endpoints, and send the same events. Their trial and subscription are
MeetPad's own and not part of this API. One that is deleted after its retention period is gone from the
list, and its slug is free again.

## Offers

A server can sell organizations under more than one offer, each with its own base domain
(`PLATFORM_BASE_DOMAINS=hosted=meetpad.app,soluma=meet.soluma.io`). Send `"offer": "soluma"` to
create a Soluma Cloud business on `{slug}.meet.soluma.io`; leave it out for the default offer. An
unknown offer gets `400` (`"offer: one of hosted, soluma"`).

## Endpoints

### `GET /api/platform/v1/organizations`

Lists every organization on the server, including `default`.

```json
{ "organizations": [ { "id": "default", "...": "..." }, { "id": "acme", "...": "..." } ] }
```

### `POST /api/platform/v1/organizations`

Creates an organization and invites its first administrator. In one transaction it:

1. creates the organization (`status: active`) with the plan and limits given;
2. serves it on its primary host: `host`, else `{slug}.{the base domain of its offer}` (or of
   `PLATFORM_BASE_DOMAIN`);
3. sets its sign-ups to invitation only;
4. creates an administrator invitation for `firstAdminEmail`, valid for 14 days, and queues the
   invitation email, which links to the new host's sign-in page and names the way in that page
   offers: "Email me a sign-in link", or the organization's own sign-in provider when it signs
   people in only through one. The server's `OIDC_*` provider belongs to the `default`
   organization alone and is never named for a new one;
5. queues an `organization.created` event, when `PLATFORM_EVENTS_URL` is set.

The invited person signs in with "Email me a sign-in link" on the organization's host, and their
account becomes the organization's administrator. An account made another way (a password, or a
sign-in provider) doesn't take the invitation's role, so that nobody who knows the address can
claim it first; if that happens, `node cli.js create-admin <email> --organization <id>` makes the
person administrator. Nobody else becomes an
administrator by signing up first. On a shared server, the first account to arrive gets no
special role.

Request:

```json
{
  "slug": "acme",
  "name": "Acme",
  "firstAdminEmail": "owner@acme.example",
  "offer": "hosted",
  "plan": "team",
  "seatLimit": 10,
  "smsDailyLimit": 200,
  "customDomains": false,
  "host": "acme.meet.example.com"
}
```

`slug`, `name` and `firstAdminEmail` are required. `plan`, `seatLimit`, `smsDailyLimit` and
`customDomains` may be left out or set to `null` (no limit). `seatLimit` and `smsDailyLimit` are
whole numbers, 0 or more. `offer` is one of `PLATFORM_BASE_DOMAINS`' offers; left out, it is
`PLATFORM_DEFAULT_OFFER`. `host` is a bare host name, with no scheme, port or path. It is
required when the server has no base domain (neither `PLATFORM_BASE_DOMAINS` nor
`PLATFORM_BASE_DOMAIN`). The slug is one organization's on the whole server, whatever its offer.

Answers `201` with the organization object.

### `GET /api/platform/v1/organizations/{id}`

Answers `200` with the organization object, or `404`.

### `PATCH /api/platform/v1/organizations/{id}`

Changes any of `name`, `offer`, `plan`, `seatLimit`, `smsDailyLimit`, `customDomains` and
`status` (`active`, `suspended` or `cancelled`). Fields left out stay as they are. `null` removes a
limit, or puts the organization back on the default offer. Any other field gets `400`.

A new `offer` changes the organization's sender and `baseDomain`, never its hosts: its addresses
keep serving and its links keep using its primary host. Serving it on the new base domain is a
step of its own, with `node cli.js add-domain {slug}.{base domain} {id} --primary`.

```json
{ "status": "suspended" }
```

Answers `200` with the organization object.

- Suspending or cancelling keeps all of the organization's data. Setting `status` back to
  `active` serves it again.
- While an organization is not active, each of its pages shows "Not available" with status 403
  (and `X-Robots-Tag: noindex`), and its API answers 403 `ORGANIZATION_SUSPENDED`. The health
  endpoints (`/api/health`, `/api/health/live`, `/api/health/ready`) belong to the server and
  still answer 200 on its host.
- The server that handled the request applies a status change at once. Other servers and worker
  processes pick it up within a minute.
- Going from `active` to `suspended` or `cancelled` sends an `organization.suspended` event.
  A change between `suspended` and `cancelled`, or back to `active`, sends none.
- While an organization is not active, its workflow messages, SMS, webhooks and booking start
  and end notices are dropped, not held: reactivating it doesn't send them late. Emails, payments
  and refunds still go out.
- Lowering `seatLimit` below the seats in use disables nobody. It only stops new accounts until
  the count is under the limit.

### `GET /api/platform/v1/organizations/{id}/usage`

What the organization uses, for billing. `from` and `to` are optional ISO 8601 dates and are given
together. `to` must be after `from`, and the period is at most 366 days. Without them, the period
is the current calendar month in UTC. `from` is included and `to` is not.

```
GET /api/platform/v1/organizations/acme/usage?from=2030-03-01T00:00:00Z&to=2030-04-01T00:00:00Z
```

```json
{
  "organizationId": "acme",
  "seats": { "used": 7, "limit": 10 },
  "bookings": { "from": "2030-03-01T00:00:00.000Z", "to": "2030-04-01T00:00:00.000Z", "created": 42 }
}
```

`seats.used` is the active accounts now, not counting disabled ones. `bookings.created` is the
bookings made in the period, whatever their status now.

### `GET /api/platform/v1/domains/allowed?domain={host}`

The reverse proxy's on-demand TLS check (Caddy's `on_demand_tls { ask … }`): may the proxy get a
certificate for this host? It needs **no token**, since the proxy can't send one, and it says no
more than DNS and certificate logs already do. Like every platform path, it exists only with
`MULTI_TENANT=true` and only on a host that serves no organization, so point the proxy at the app's
internal address. It does not need `PLATFORM_API_TOKEN` to be set.

| Answer | When |
| --- | --- |
| `200` `OK` | `domain` is an organization's subdomain, or one of its custom domains that is verified, and the organization is active. |
| `404` | Anything else: an unknown host, a custom domain not verified (or no longer verified), an organization that is suspended or cancelled, a value that is not exactly a host name (no port, no scheme). |
| `429` | One client asked more than 300 times in a minute (`Retry-After: 60`). |

The answer is plain text with `Cache-Control: no-store`. Each server process caches what it knows
about a host for a minute (an unknown host for a few seconds), so the check costs no database query
for a proxy that asks again. See [custom domains and on-demand TLS](../03-architecture/self-hosting.md#custom-domains-and-on-demand-tls)
for a Caddy configuration.

## Errors

Errors are JSON: `{ "error": "<message>" }`. Most also carry a `code`.

| Status | When |
| --- | --- |
| `400` | The body is not JSON, or it fails validation (`{ "error": "Invalid body", "issues": ["seatLimit: ..."] }`). Also a bad slug, email or host (`code: "invalid"`), no host when `PLATFORM_BASE_DOMAIN` is unset, or a bad usage period. |
| `401` | The bearer token is missing or wrong. |
| `403` | The organization's plan does not allow it (`code: "entitlement"`). |
| `404` | The platform API is off on this server or host, or no organization has this id. |
| `409` | The slug or the host already belongs to an organization (`code: "conflict"`). |

## Events

When `PLATFORM_EVENTS_URL` is set, the server sends `POST` requests to it with a JSON body:

```json
{
  "id": "6f1c2b9e-3a4d-4c55-9f0e-2d7b8a1c4e60",
  "type": "organization.suspended",
  "occurredAt": "2030-02-25T10:20:00.000Z",
  "organizationId": "acme",
  "data": { "status": "suspended", "previousStatus": "active" }
}
```

| Type | When | `data` |
| --- | --- | --- |
| `organization.created` | An organization was created (API, CLI or [self-serve sign-up](../03-architecture/self-hosting.md#self-serve-sign-up)). | `slug`, `name`, `plan`, `offer`, `primaryHost` |
| `organization.suspended` | Its status went from `active` to `suspended` or `cancelled`. | `status`, `previousStatus` |
| `organization.seats_changed` | Its number of active seats (accounts that aren't disabled) changed; checked every 15 minutes. | `seats`, `previousSeats` (`null` the first time), `seatLimit` |

`occurredAt` is an ISO 8601 time. `id` is the same on every retry of one event (also sent as
`X-Meetpad-Delivery`, with the type in `X-Meetpad-Event`). Delivery is at least once: a receiver
may get an event twice and should treat repeats with the same `id` as harmless. A non-2xx answer or a network error is
retried with backoff, up to 10 times.

### Signatures

Events are signed in the same way as MeetPad's webhooks, with `PLATFORM_EVENTS_SECRET` as the
secret:

```
X-Meetpad-Signature: t=1898154000,v1=5f2b...e9
```

- `v1 = hex(HMAC-SHA256(PLATFORM_EVENTS_SECRET, "<t>.<rawBody>"))`, where `t` is in Unix seconds.
- Compute it over the **raw** body, compare in constant time, and reject when `|now - t| > 300`
  seconds.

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
```

## The same from the command line

The CLI (`node cli.js <command>` in the image) does the same work on the database directly. It
needs no token and does not depend on the host.

| API | CLI |
| --- | --- |
| `POST /organizations` | `create-organization <id> <name> --admin-email <email> [--host <host>] [--plan <plan>] [--seat-limit <n>] [--sms-daily-limit <n>] [--custom-domains yes\|no]` |
| `PATCH /organizations/{id}` | `update-organization <id> [--name <name>] [--plan <plan>\|none] [--seat-limit <n>\|none] [--sms-daily-limit <n>\|none] [--custom-domains yes\|no\|none] [--status active\|suspended\|cancelled]` |
| `GET /organizations/{id}/usage` | `organization-usage <id> [--from <ISO date> --to <ISO date>]` (prints JSON) |
| (none) | `add-domain <host> <organization> [--primary] [--custom]` serves an organization on one more host. `--custom` adds the organization's own domain, which its plan must allow: it prints the TXT record (`_meetpad-challenge.<host>`) to publish, and serves only once verified (so it can't be `--primary` yet). |
| (none) | `verify-domain <host> <organization> [--primary]` looks a custom domain's TXT record up now; found, the domain serves the organization, and `--primary` makes it the primary domain. The organization's administrators do the same under Settings > General > Domains. |

`create-organization <id> <name>` without `--admin-email` creates only the organization, as
before: no host, no invitation and no event. Give it a host with `add-domain` afterwards.
