# Self-hosting

How MeetPad is packaged and run by operators: one image, one command, runtime configuration.

Last updated: 2026-12-07

Decision background: [ADR-0003](../adr/0003-self-host-first-single-app.md). Security controls
referenced here: [security.md](./security.md).

## Goals

1. **One command**: `docker compose up -d` gives a working instance with Postgres and a worker.
2. **No rebuilds for configuration.** Domain, SMTP, OAuth keys are runtime env vars. We never
   use `NEXT_PUBLIC_*` for deploy-specific values, because Next.js inlines them at `next build`
   (`node_modules/next/dist/docs/01-app/02-guides/environment-variables.md`).
3. **Only Postgres** as a stateful dependency (no Redis) ([ADR-0005](../adr/0005-jobs-pg-boss-no-redis.md)).
4. **No license keys**, no phone-home ([ADR-0001](../adr/0001-license-agplv3.md)).
5. Upgrades are "pull new tag, restart"; migrations run automatically and are forward-only.

## Image

- Multi-stage Dockerfile, `node:24-alpine` runtime, non-root user `node`.
- Built with `output: 'standalone'`; `public/` and `.next/static` copied into the standalone
  folder so `server.js` serves them (Next.js `output.md`).
- Contains three entrypoints: `server.js` (web), `worker.js` (pg-boss worker bundle),
  `cli.js` (`migrate`, `rotate-keys`, `create-admin`, `reset-two-factor`, the organization commands;
  `node cli.js` lists them all).
- Default command: `node server.js`; migrations run on boot from `instrumentation.ts` (`MIGRATE_ON_START=true`), and `node cli.js migrate` is available for operators who disable that. `PORT` (default 3000) and
  `HOSTNAME=0.0.0.0` are honored by the standalone server.
- Published to `ghcr.io/soluma-io/meetpad` as `:<version>` (`0.33.0`), `:<major>.<minor>`
  (`0.24`), `:<major>` and `:latest`, multi-arch (amd64, arm64). The examples here use the minor
  tag `0.24`: `docker compose pull` then brings patch releases but never a new minor. Pin a full
  version (`0.33.0`) if you want to choose every upgrade yourself; you need one for a rollback.
- Releases up to 0.11 were published as LibreCal under `ghcr.io/soluma-io/librecal`. That image
  stays available but gets no new versions (see [Upgrading from LibreCal](#upgrading-from-librecal)).

## Quick start (one command)

On a server with Docker and a DNS name pointing at it:

```bash
git clone https://github.com/soluma-io/meetpad.git && cd meetpad
cp .env.example .env
# edit .env: APP_URL=https://cal.example.com, AUTH_SECRET and ENCRYPTION_KEY (openssl rand -base64 32),
#   POSTGRES_PASSWORD (openssl rand -hex 24 — it goes into a URL), and your SMTP settings
MEETPAD_IMAGE=ghcr.io/soluma-io/meetpad:0.33 docker compose up -d --no-build
```

Without `MEETPAD_IMAGE` (the older name `OPENCALENDAR_IMAGE` still works) the stack builds the
image from the checkout instead (`docker compose up -d --build`). The app listens on
`127.0.0.1:3000`; put a TLS reverse proxy in front (see [Reverse proxy](#reverse-proxy)) and
**sign up immediately**: the first account becomes the instance administrator. `node cli.js
create-admin <email>` (`docker compose exec app node cli.js create-admin you@example.com`)
promotes another existing account later.

## docker-compose example

```yaml
# docker-compose.yml
services:
  postgres:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_USER: ${POSTGRES_USER:-opencalendar}   # .env.example sets meetpad; see below
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD in .env}
      POSTGRES_DB: ${POSTGRES_DB:-opencalendar}
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U $${POSTGRES_USER} -d $${POSTGRES_DB}"]
      interval: 5s
      retries: 10

  app:
    image: ghcr.io/soluma-io/meetpad:0.33
    restart: unless-stopped
    depends_on:
      postgres: { condition: service_healthy }
    env_file: .env
    environment:
      DATABASE_URL: postgres://${POSTGRES_USER:-opencalendar}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB:-opencalendar}
      WORKER_MODE: external
    ports:
      - "127.0.0.1:3000:3000"                # only the local reverse proxy reaches it
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:3000/api/health/ready"]
      interval: 15s
      retries: 5

  worker:
    image: ghcr.io/soluma-io/meetpad:0.33
    restart: unless-stopped
    command: ["node", "worker.js"]
    depends_on:
      app: { condition: service_healthy }   # app runs migrations first
    env_file: .env
    environment:
      DATABASE_URL: postgres://${POSTGRES_USER:-opencalendar}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB:-opencalendar}
    healthcheck:                             # the worker's own heartbeat, not the web port
      test: ["CMD", "node", "worker.js", "--health"]
      interval: 30s
      timeout: 10s
      start_period: 30s
      retries: 3

  mailpit:                                   # optional: dev/demo only
    image: axllent/mailpit:latest
    profiles: ["dev"]
    ports:
      - "8025:8025"                          # web UI; SMTP on 1025 inside the network

volumes:
  pgdata:
```

Tiny installs can drop the `worker` service and set `WORKER_MODE=inline`; the web process then
starts the pg-boss workers from `instrumentation.ts` `register()` (called once per server
instance before it handles requests). Not recommended with more than one web replica.

## Environment variables

All variables are read at **runtime** and validated by Zod in `lib/env.ts`; the process exits
with a readable error listing missing/invalid values.

| Variable | Required | Example / default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | yes | `postgres://user:pass@host:5432/meetpad` | Postgres connection |
| `DATABASE_OWNER_URL` | with `MULTI_TENANT` | unset | The tables' owner, for migrations, the job queue, the maintenance job and metrics, when `DATABASE_URL` is the app role ([database roles](#database-roles)) |
| `MULTI_TENANT` | no | `false` | `true`: several organizations, each on its own hosts, under row-level security ([database roles](#database-roles)). Off, every request belongs to the one organization, whatever its host |
| `PLATFORM_API_TOKEN` | no | unset | With `MULTI_TENANT`: turns on the [platform API](../api/platform.md) for a control plane (32+ characters, sent as a bearer token). Unset, the API answers 404 |
| `PLATFORM_BASE_DOMAIN` | no | unset | With the platform API: a new organization's primary host is `{slug}.` this domain unless the request names one. Hosts outside it count as custom domains. One base domain for every organization; for more, use `PLATFORM_BASE_DOMAINS` instead (not both) |
| `PLATFORM_BASE_DOMAINS` | no | unset | [Offers](#offers-a-base-domain-and-sender-each): a base domain per offer, `hosted=meetpad.app,soluma=meet.soluma.io`. A new organization's primary host is `{slug}.{its offer's base domain}` unless the request names one; hosts at or under any of them can't be custom domains. Checked at startup (offer names are lower-case letters, digits and dashes; each domain once) |
| `PLATFORM_DEFAULT_OFFER` | no | the first of `PLATFORM_BASE_DOMAINS` | The offer of an organization created without one, and of organizations that have none (those from before 0.34) |
| `PLATFORM_SENDERS` | no | unset | An offer's sender for mail through the shared SMTP server, `hosted=MeetPad <hello@meetpad.app>`; a bare name (`hosted=MeetPad`) keeps `SMTP_FROM`'s address. Offers not listed send as `SMTP_FROM` ([email per organization](#email-per-organization)) |
| `DOMAIN_DNS_SERVERS` | no | the system's resolver | With `MULTI_TENANT`: the DNS servers that look up custom domains' TXT records ([custom domains](#custom-domains-and-on-demand-tls)), comma-separated IP addresses with an optional port, e.g. `1.1.1.1,9.9.9.9:53` |
| `PLATFORM_EVENTS_URL`, `PLATFORM_EVENTS_SECRET` | no | unset | With `MULTI_TENANT`: where MeetPad POSTs organization events (created, suspended, seats changed), signed with the secret (32+ characters) like webhooks |
| `SELF_SERVE_URL` | no | unset | With `MULTI_TENANT`: where people sign up their own organization, e.g. `https://example.com/start`; it always ends in `/start` ([self-serve sign-up](#self-serve-sign-up)). Unset, there is no such sign-up, no trial and no billing |
| `SELF_SERVE_OFFER` | no | `PLATFORM_DEFAULT_OFFER` | The [offer](#offers-a-base-domain-and-sender-each) of organizations that sign up themselves |
| `SELF_SERVE_TRIAL_DAYS` / `SELF_SERVE_RETENTION_DAYS` | no | `7` / `30` | Days a trial lasts, and days an unpaid organization's data is kept after it ends (`0` keeps it for good) |
| `SELF_SERVE_PAUSED_TEXT` | no | a translated sentence | What visitors read on a paused booking page (up to 300 characters, shown as it is in every language) |
| `SELF_SERVE_DEMO_URL`, `SELF_SERVE_TERMS_URL`, `SELF_SERVE_PRIVACY_URL` | no | unset | Where `?plan=dedicated` sends people, and the links under the sign-up form |
| `BILLING_STRIPE_SECRET_KEY`, `BILLING_STRIPE_WEBHOOK_SECRET` | no | unset | The Stripe account organizations pay you through. Not `STRIPE_SECRET_KEY`, which takes booking payments. Unset, billing is off and no trial has consequences |
| `BILLING_STRIPE_LIVE` | no | `false` | Accept a live key. Without it a live key stops the server at startup |
| `BILLING_STRIPE_PRODUCT` | no | unset | A product in that Stripe account (`prod_…`) that new subscriptions are charged against. Give it a statement descriptor (up to 22 characters) and cards show that text for every subscription charge, trial end and renewals alike. Unset, each Checkout makes its product inline, and cards show the account's own text. Subscriptions started before you set it keep what they had |
| `BILLING_CURRENCY`, `BILLING_MONTHLY_PRICE`, `BILLING_YEARLY_PRICE`, `BILLING_MIN_SEATS` | no | `USD`, `10`, `8`, `3` | Price per seat per month, paid monthly or yearly, and the fewest seats a subscription has. New prices apply to new subscriptions |
| `POSTGRES_USER`, `POSTGRES_DB` | `docker-compose.yml` only | `meetpad` (in `.env.example`) | Name of the bundled Postgres's user and database. Left out, they are `opencalendar`: an install made before 0.21 keeps its names ([database names](#database-and-volume-names)) |
| `APP_URL` | yes | `https://cal.example.com` | Public base URL (links, OAuth callbacks, ICS, CSP); runtime, no rebuild. With `MULTI_TENANT`, links in pages, emails, calendar files and API answers use each organization's primary host instead; OAuth callbacks, SAML and the SMS inbound webhook stay on `APP_URL` |
| `ICAL_UID_DOMAIN` | no | host of `APP_URL` | Domain part of the calendar event UIDs MeetPad writes (`…@cal.example.com`) and recognises its own events by. One per server, whatever the organizations' hosts; set it before you change `APP_URL`'s host, to the old host, so existing events keep matching |
| `AUTH_SECRET` | yes | 32+ random bytes | Better Auth signing secret; also encrypts stored sign-in OAuth tokens (changing it signs everyone out and those users sign in with Google/Microsoft again) |
| `ENCRYPTION_KEY` | yes | `openssl rand -base64 32` | AES-256-GCM key for credentials |
| `ENCRYPTION_KEY_PREVIOUS` | no | | Old key during rotation |
| `WORKER_MODE` | no | `external` | `external` (separate worker) or `inline` |
| `MIGRATE_ON_START` | no | `true` | Apply database migrations when the web process starts (see below) |
| `SMTP_HOST` | yes* | `smtp.example.com` | *Required for email; dev can use Mailpit |
| `SMTP_PORT` | no | `587` | |
| `SMTP_USER` / `SMTP_PASSWORD` | no | | SMTP auth |
| `SMTP_SECURE` | no | `false` | `true` for implicit TLS (465) |
| `SMTP_FROM` | yes* | `MeetPad <no-reply@example.com>` | Sender address. With `MULTI_TENANT`, mail says whose it is: `"Acme Inc. via MeetPad" <no-reply@example.com>`, with the display name of `SMTP_FROM` (else `MeetPad`) after "via" ([email per organization](#email-per-organization)) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | no | | Google login + Calendar/Meet (provider hidden if unset) |
| `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` | no | | Microsoft login + Outlook/Teams |
| `MICROSOFT_TENANT_ID` | no | `common` | Restrict to one tenant |
| `OIDC_ISSUER` | no | `https://id.example.com` | Single sign-on through an OpenID Connect provider: its issuer URL (discovery at `{OIDC_ISSUER}/.well-known/openid-configuration`; https in production). On only together with client id and secret ([below](#single-sign-on-oidc)) |
| `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | no | | The client registered at the provider |
| `OIDC_NAME` | no | `Single sign-on` | Button label: "Sign in with {OIDC_NAME}" |
| `OIDC_SCOPES` | no | `openid email profile` | Space-separated scopes to request; must include `openid` (and `offline_access` with `OIDC_CALDAV_URL`) |
| `OIDC_ONLY` | no | `false` | `true`: only the OIDC provider signs people in (no passwords, email links, Google, Microsoft or SAML sign-in); needs the provider configured. The default of every organization; an admin can choose otherwise under Settings > Access |
| `OIDC_CALDAV_URL` | no | `https://mail.example.com/dav/cal` | The provider's own CalDAV server (its root, or a base that answers `/.well-known/caldav`). Set, every OIDC sign-in also connects the person's calendars there with the sign-in's OAuth tokens ([below](#calendars-from-the-sign-in-provider)). Needs the `OIDC_*` provider and `offline_access` in `OIDC_SCOPES`; https in production unless `ALLOW_PRIVATE_NETWORK_INTEGRATIONS=true` |
| `ZOOM_CLIENT_ID` / `ZOOM_CLIENT_SECRET` | no | | Zoom meetings |
| `JITSI_BASE_URL` | no | `https://meet.jit.si` | Own Jitsi server |
| `MEETING_SERVER_URL` | no | `http://meet:3000/call/api` | Own meeting server's rooms API (e.g. LiveKit Meet with a rooms API): one room per booking; see [integrations](./integrations.md#own-meeting-server-int-016). Off unless the secret is set too |
| `MEETING_SERVER_SECRET` | no | 32+ random characters | Sent as `Authorization: Bearer` to the meeting server |
| `MEETING_SERVER_NAME` | no | `Video call` | The location's name in the event type form, booking pages and emails |
| `DEFAULT_LOCALE` | no | `en` | Default UI and email language (`en`, `de`) for visitors whose browser asks for none MeetPad has, and for new accounts. An admin can override it under Administration → Users → Sign-ups |
| `SIGNUP_MODE` | no | `open` | `open`, `invite_only` (new people join only when a team invites their address; they create the account with an email sign-in link, not a password), `disabled`. Doesn't apply to people from the OIDC provider. The default of every organization; an admin can choose otherwise under Settings > Access |
| `CAPTCHA` | no | `off` | `altcha` adds an invisible, self-hosted proof-of-work check (ALTCHA) to public booking; no third-party service (ADM-007). The default of every organization; an admin can choose otherwise under Settings > Access |
| `WEBHOOK_ALLOW_PRIVATE` | no | `false` | Allow webhook targets on private, loopback or link-local addresses and plain `http` (e.g. a LAN n8n) |
| `EMBED_ALLOWED_ORIGINS` | no | `*` | Space-separated origins allowed to frame booking pages in embed mode (`frame-ancestors`), e.g. `https://example.com https://*.example.org`; `none` disables embedding ([embeds](./embeds.md)). The default of every organization; an admin can set its own list under Settings > Access |
| `TRUSTED_PROXIES` | no | loopback + private ranges | CIDRs of reverse proxies whose `X-Forwarded-For` hops are trusted; the client IP is the right-most untrusted hop |
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` | multi-replica | base64 16/24/32 bytes | Consistent Server Action encryption across instances |
| `LOG_LEVEL` | no | `info` | `debug` ... `error`; JSON logs to stdout |
| `CALENDAR_POLL_SECONDS` | no | `300` | How often connected CalDAV calendars and ICS feeds are re-read (30–3600); Google/Microsoft at most every 2 minutes |
| `ALLOW_PRIVATE_NETWORK_INTEGRATIONS` | no | `false` | Allow CalDAV servers / ICS feeds on private or loopback addresses (LAN Nextcloud) |
| `METRICS_TOKEN` | no | | Enables `GET /api/metrics` (Prometheus text) for requests with `Authorization: Bearer <token>` (16+ chars) |
| `SMS_PROVIDER` | no | `none` | SMS for workflow steps: `none`, `twilio` or `http` (your own gateway) |
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` | with `twilio` | | Twilio account; the token also verifies inbound STOP replies at `/api/sms/inbound/twilio` |
| `TWILIO_FROM` / `TWILIO_MESSAGING_SERVICE_SID` | with `twilio` | `+14155550100` | Sender number in E.164, or a messaging service used instead |
| `SMS_HTTP_URL` / `SMS_HTTP_TOKEN` | with `http` | `https://sms.example.com/send` | MeetPad POSTs JSON `{to, from, body}` with `Authorization: Bearer <token>` (https in production unless `WEBHOOK_ALLOW_PRIVATE`) |
| `SMS_HTTP_FROM` | no | | Sender id or number passed to the gateway as `from` |
| `SMS_INBOUND_SECRET` | with `http` | 32+ random characters | Bearer secret the gateway sends when it POSTs replies (STOP) to `/api/sms/inbound/http` |
| `SMS_PER_NUMBER_DAILY` / `SMS_DAILY_LIMIT` | no | `5` / `500` | Most SMS per number per day, and in total per day. With `MULTI_TENANT` both count per organization, and the per-number cap also across all organizations together |
| `SMS_SERVER_DAILY_LIMIT` | no | | Most SMS per day from the whole server, all organizations together (for `MULTI_TENANT`); unset for no such cap |
| `STRIPE_SECRET_KEY` | no | `sk_test_…` / `sk_live_…` | Stripe secret (or restricted `rk_…`) key for paid event types (PAY-001). Set together with `STRIPE_WEBHOOK_SECRET`; both win over keys saved under Settings > Payments ([below](#taking-payments)) |
| `STRIPE_WEBHOOK_SECRET` | no | `whsec_…` | Signing secret of the Stripe webhook endpoint `{APP_URL}/api/payments/stripe/webhook/default`. Both keys belong to the `default` organization only |
| `PAYMENT_HOLD_MINUTES` | no | `15` | How long an unpaid booking holds its slot before it is released (5–1380) |
| `STRIPE_API_BASE` | no | | Tests and local mocks only (stripe-mock, the E2E fake): Stripe's API origin. Never set it in production |
| `DATABASE_POOL_MAX` | no | `20` | Postgres connections per app process; keep replicas × this + worker below `max_connections` |
| `SOURCE_URL` | no | `https://github.com/soluma-io/meetpad` | Target of the "Source code" link in every page footer (AGPL-3.0 §13). **Point it at your fork if you modify MeetPad** ([below](#modified-builds-agpl)). |
| `PORT` / `HOSTNAME` | no | `3000` / `0.0.0.0` | Standalone server bind |

Not yet available (later milestones): third-party CAPTCHA providers such as Turnstile/hCaptcha.

Browser code that needs a config value (e.g. `APP_URL` for the embed snippet) receives it as a
prop from a Server Component or from `GET /api/config`, never from `process.env.NEXT_PUBLIC_*`.
Pages that read env directly are dynamic (or call `connection()` first) so values are not
frozen into prerendered HTML.

## Single sign-on (OIDC)

MeetPad can sign people in through one OpenID Connect provider (Keycloak, Authentik,
Zitadel, Authelia and similar), configured with the `OIDC_*` variables above (AUTH-007,
[ADR-0008](../adr/0008-single-sign-on-generic-oidc.md)).

1. At the provider, register a confidential client (authorization code flow) with the redirect URI
   `{APP_URL}/api/auth/callback/oidc`, e.g. `https://cal.example.com/api/auth/callback/oidc`.
   Keycloak and authentik step by step:
   [Single sign-on with Keycloak and authentik](../06-user-guide/single-sign-on.md#openid-connect).
2. Set `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` (and `OIDC_NAME` for the button),
   then restart. The sign-in and sign-up pages show **Sign in with {OIDC_NAME}** first.

How it behaves:

- Endpoints and keys come from the provider's discovery document, read at startup and retried on
  the next sign-in if the provider was unreachable (the server, not only the browser, must reach
  the provider). Sign-in uses PKCE (S256) and a nonce; the ID
  token is checked against the provider's published keys, its issuer and the client id. The client
  authenticates at the token endpoint with `client_secret_post`.
- The account is filled from the ID token, or from the userinfo endpoint when the ID token lacks
  the email: `sub` identifies the person at the provider; `email`, `email_verified` and `name`
  (else `preferred_username`) fill the account. New people go through the usual onboarding
  (username, time zone, first event type).
- **Sign-up mode does not apply** to people from the provider: whoever can sign in there can create
  an account here, whatever `SIGNUP_MODE` or the admin setting says. The first account still
  becomes the administrator, and disabled accounts stay locked out.
- **Linking**: the first OIDC sign-in with an address that already has an account joins that
  account only when the provider sends `email_verified: true` and the existing account's address
  is verified as well. Otherwise the sign-in is refused with a message; nothing is linked. A
  provider that never sends `email_verified` never joins existing accounts.
- Signing out ends the MeetPad session only, not the session at the provider.
- **`OIDC_ONLY=true`**: the sign-in and sign-up pages show only the provider's button, and the
  server refuses password sign-in and sign-up, email sign-in links, password resets and changes,
  and Google/Microsoft sign-in. Team invitations tell people to sign in through the provider.
  Verification links still mark an address verified but no longer sign anyone in. Existing
  password accounts are reached through the provider once linked as above. Google and Microsoft
  credentials stay usable for calendar connections.

### An identity provider per organization

On a server with several organizations (`MULTI_TENANT=true`), the `OIDC_*` variables belong to the
`default` organization only. Every other organization signs in through its own provider, set by
the operator (the client secret is read from the named environment variable, never from the command
line, and sealed with `ENCRYPTION_KEY`, bound to the organization):

```sh
ACME_OIDC_SECRET=... node cli.js set-oidc-provider --organization acme \
  --issuer https://id.example.com --client-id 123@meetpad --secret-env ACME_OIDC_SECRET \
  --name "Acme ID" --required-org 312345678901234567 [--oidc-only]
node cli.js remove-oidc-provider --organization acme
```

Register `https://{each of the organization's hosts}/api/auth/callback/oidc` as redirect URIs at
the provider. Servers pick a change up within a minute. A row for `default` replaces the `OIDC_*`
variables for it; removing the row goes back to them.

- **`--required-org`** (Zitadel): several organizations of one Zitadel instance share the issuer, so
  a valid token is not enough. With the ID of the organization's Zitadel organization set, MeetPad
  asks for the scope `urn:zitadel:iam:user:resourceowner` and refuses a sign-in whose claim
  `urn:zitadel:iam:user:resourceowner:id` (the person's own Zitadel organization, in the ID token
  or from userinfo) is missing or different, before any account is looked up or created. The
  person sees "This account belongs to another organization". MeetPad also asks for
  `urn:zitadel:iam:org:id:{id}`, so Zitadel's login turns them away first. See Zitadel's
  [scopes](https://zitadel.com/docs/apis/openidoauth/scopes) and
  [claims](https://zitadel.com/docs/apis/openidoauth/claims).
- **`--oidc-only`** locks the organization to the provider, whatever its administrator chooses under
  Settings > Access. Without it, the administrator's choice (default: `OIDC_ONLY`) decides.
- Calendars through the sign-in (`OIDC_CALDAV_URL`) stay with the `OIDC_*` provider.

## Single sign-on (SAML)

Administrators add SAML 2.0 identity providers (Entra ID, Okta, ADFS, Keycloak, Shibboleth and
similar) under **Settings > Access**, section **Single sign-on**, with no restart (AUTH-007,
[ADR-0020](../adr/0020-saml-single-sign-on.md)). Each provider signs in the email domains it is
given; the sign-in page then shows **Sign in with SSO**, which asks for the work email and sends
the browser to that domain's provider. Steps for admins:
[Administration](../06-user-guide/administration.md#single-sign-on).

At the identity provider, create a SAML app with the values the provider's sheet shows:

- **Entity ID (audience)**: `{APP_URL}/api/auth/sso/saml2/sp/metadata?providerId={id}`, one per provider.
- **ACS URL (reply URL)**: `{APP_URL}/api/auth/sso/saml2/sp/acs/{id}`, HTTP-POST binding.
- **Metadata URL**: the entity ID, readable once the provider is saved.
- **NameID**: a stable identifier for the person (it joins the account). Send the address as an
  attribute named `email` (else the NameID is used as the address) and the name as `givenName`
  and `surname`, or `displayName`.
- **Signing**: sign the response, the assertion, or both, with SHA-256 or stronger. Unsigned
  responses and SHA-1 are refused. MeetPad's requests are not signed, and assertions must not be
  encrypted. Metadata that asks for signed requests (`WantAuthnRequestsSigned="true"`, as
  Keycloak's realm metadata does) is accepted and stored as `false`: turn the requirement off for
  MeetPad's client at the provider.

Then paste the provider's metadata XML into MeetPad, or its entity ID, sign-in URL (HTTP-Redirect
binding) and signing certificate (PEM).
[Single sign-on with Keycloak and authentik](../06-user-guide/single-sign-on.md) walks through
both providers, and Google Workspace and Entra ID, click by click.

How it behaves:

- A response must be signed by the provider's certificate, come from its entity ID, name this
  provider's entity ID as audience and its ACS URL as recipient, and answer a sign-in MeetPad
  started in the last 5 minutes. Sign-ins started at the provider (IdP-initiated) are refused
  unless the provider's **Allow sign-in from the identity provider** is on; they then land on
  **Home**, pass the same checks except the request, and must come without a relay state. Each
  assertion is accepted once. Assertions need `NotBefore`/`NotOnOrAfter`; clocks may
  differ by up to 5 minutes, so keep the server's clock synchronised.
- **Sign-up mode does not apply**: whoever the provider signs in, with an address in the
  provider's domains, gets an account here; an address outside them is refused. The first account
  still becomes the administrator, and disabled accounts stay locked out. New accounts count as
  verified (no verification email).
- **Linking**: a SAML sign-in never joins an existing account by its email. If the address already
  has an account, the sign-in is refused with "An account with this email address already
  exists…". To join them, an administrator adds the link in the database, with the provider's id
  (shown in its URLs, `saml-…`) and the person's NameID:

  ```sql
  INSERT INTO account (id, account_id, provider_id, user_id, created_at, updated_at)
  SELECT gen_random_uuid()::text, 'NAMEID-FROM-THE-IDP', 'saml-0123456789ab', id, now(), now()
  FROM "user" WHERE email = 'person@example.com';
  ```

  While accounts are linked, the provider's entity ID can't change; certificates and the sign-in
  URL can (for a rotation, paste the new metadata or certificate).
- Removing a provider removes its links; the accounts stay and sign in another way. Sessions
  already open run out normally. Signing out ends the MeetPad session only (no single logout).
- **`OIDC_ONLY=true`** refuses SAML too: the variable means the OIDC provider is the only way in,
  and the admin page can't reopen that. Providers can still be prepared.
- Known limit: like any SAML sign-in posted back across sites, a sign-in can't be bound to the
  browser that started it, so someone could sign a victim's browser into the attacker's own
  account (login CSRF). It gains no access to the victim's account.
- Several organisations on one OIDC-only setup? Brokering SAML through Keycloak or Authentik
  into the OIDC provider (ADR-0008) also works.

## Calendars from the sign-in provider

When the identity provider also serves people's calendars over CalDAV (a mail and groupware
server that is its own OIDC provider, for example), signing in can connect those calendars too,
without anyone typing a password into MeetPad (INT-017,
[ADR-0009](../adr/0009-calendars-from-the-sign-in-provider.md)).

1. Set up single sign-on as above.
2. Add `offline_access` to `OIDC_SCOPES`, plus the scope that grants calendar access at your
   provider. With Stalwart, for example:
   `OIDC_SCOPES=openid email profile offline_access urn:ietf:params:oauth:scope:calendars`.
   The client registered at the provider must be allowed to request them.
3. Set `OIDC_CALDAV_URL` to the provider's CalDAV root (e.g. `https://mail.example.com/dav/cal`),
   then restart.

How it behaves:

- After each successful OIDC sign-in, once the response has gone out, the sign-in's access and
  refresh token become the person's **{OIDC_NAME} calendar** connection (encrypted like every
  calendar credential), its calendars are listed and added with the usual defaults (every
  calendar checked for conflicts, one becomes the destination if none is set). A later sign-in
  replaces the tokens and clears a "needs attention" state; it never creates a second
  connection. A sign-in never waits for this and never fails because of it: errors are logged.
- CalDAV requests carry `Authorization: Bearer <access token>` and stay on the origin of
  `OIDC_CALDAV_URL`. The URL is yours, not user input, so it may be on a private network (no
  SSRF filter, unlike CalDAV URLs people type in). Point it at the host that serves the
  calendars, not one that redirects to another host. If you move it to another host later, the
  calendars stored for the old host are no longer read (their busy times count as unknown, which
  blocks slots) until each person signs in again.
- Tokens are refreshed at the token endpoint from the provider's discovery document (cached for
  an hour, 5 s timeout), with `OIDC_CLIENT_ID`/`OIDC_CLIENT_SECRET` (`client_secret_post`).
  Providers that rotate refresh tokens are safe: only the calendar connection keeps a refresh
  token; Better Auth's sign-in record keeps none.
- If the provider refuses the refresh token (revoked, expired, or reused), the connection is
  marked as needing attention and the person gets one email; signing in again reconnects it.
- Removing the connection under **Availability > Calendars** sticks: later sign-ins leave it alone.
  The page then offers **Turn on**, which signs the person in again and connects it.
- It doesn't appear among the **Connect** choices. Someone who also connected the same server
  with a password sees its calendars twice until they remove one of the two connections.
- Without `OIDC_CALDAV_URL` nothing changes: sign-ins store their tokens as before.

## Taking payments

Event types can ask for a price that bookers pay by card (or any method your Stripe account offers)
on Stripe Checkout before the booking is confirmed (PAY-001…005,
[ADR-0016](../adr/0016-payments-adapter.md)). One Stripe account takes the payments for the whole
server; connecting a Stripe account per person or team (Stripe Connect) is not available.

1. **Create the webhook endpoint in Stripe.** In the Stripe Dashboard, open **Developers →
   Webhooks** (Workbench → Webhooks) and add an endpoint:
   - URL: the one **Settings > Payments** shows, `{APP_URL}/api/payments/stripe/webhook/default` on a
     server with one organization, e.g. `https://cal.example.com/api/payments/stripe/webhook/default`.
     Stripe must reach it from the internet over HTTPS. (The endpoint without `/default`
     still works for the `default` organization; a later release removes it.)
   - Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
     `checkout.session.async_payment_failed`, `checkout.session.expired` and `charge.refunded`.
   - Any API version works; MeetPad reads only fields that are stable across versions.
   Copy the endpoint's **signing secret** (`whsec_…`).
2. **Give MeetPad the keys**, either way:
   - `STRIPE_SECRET_KEY` (the secret key `sk_…`, or a restricted key `rk_…` with write access to
     Checkout Sessions and Refunds) and `STRIPE_WEBHOOK_SECRET` in the environment, then restart. Set
     both or neither. They win over keys saved in the app; Settings > Payments then shows that
     the keys come from the server's environment.
   - Or, without a restart, an administrator enters both under **Settings > Payments**. They are
     stored encrypted with `ENCRYPTION_KEY`, like calendar credentials.
3. **Set a price** on an event type: its editor's **Payment** section
   ([user guide](../06-user-guide/event-types.md#payment)).

**Test mode first.** Use the keys from Stripe's test mode (`sk_test_…`) and a test-mode webhook
endpoint (its own `whsec_…`) to try the whole flow with Stripe's test cards (`4242 4242 4242 4242`,
any future date, any CVC); Settings > Payments says when a test key is in use. When
you switch to live keys (`sk_live_…`), create the webhook endpoint again in live mode: test and live
endpoints have different signing secrets. Bookings paid in test mode stay test payments; refund
them in test mode.

For local development, the Stripe CLI forwards events to a machine without a public URL:
`stripe listen --forward-to localhost:3000/api/payments/stripe/webhook/default` prints a `whsec_…` to use as
`STRIPE_WEBHOOK_SECRET`.

How it behaves:

- A booking of a paid event type is created **awaiting payment** and holds its slot for
  `PAYMENT_HOLD_MINUTES` (default 15). The signed webhook confirms it; until then no emails,
  calendar events or webhooks go out. If the booker doesn't pay in time, the slot is released;
  before that, the worker asks Stripe once more, so a payment whose webhook is late still counts.
  A payment that arrives after the release is refunded in full.
- The webhook endpoint answers `400` to anything not signed with the secret, and `404` while
  payments are not configured. Retries from Stripe are harmless.
- Refunds follow the event type's refund policy when the booker cancels; cancellations by the
  host, declined requests and released holds are refunded in full. Refunds are sent by the worker
  (`payment.refund` queue), retried with backoff (12 attempts over about half a day) and never sent
  twice: each carries an idempotency key.
- Checkout offers cards and wallets (Apple Pay, Google Pay, Link, as enabled in your Stripe
  account), not methods that settle days later (SEPA and other bank debits, bank transfers,
  vouchers such as Boleto or OXXO, Sofort): the slot is held only briefly. If a checkout still
  finishes unpaid with a delayed method, its hold stays until Stripe reports the outcome.
- Rescheduling a paid booking keeps the payment; a booking awaiting payment can't be rescheduled.
  Bookings a host makes for someone (the REST API, booking any
  time) are not charged.
- The worker must run (or `WORKER_MODE=inline`): holds are released and refunds sent by the
  `payment.expire` and `payment.refund` jobs.
- If the keys are removed while payments are pending, those jobs fail and retry with backoff
  instead of dropping the payment; configure payments again before they give up.

## Coolify

[`deploy/coolify/meetpad.yaml`](../../deploy/coolify/meetpad.yaml) is a ready-made
[Coolify](https://coolify.io) template (web, worker and PostgreSQL):

1. In Coolify: **New Resource → Docker Compose Empty**, paste the file and save.
2. Set `SMTP_HOST` and `SMTP_FROM` (plus `SMTP_USER`/`SMTP_PASSWORD`/`SMTP_PORT` if needed).
   Coolify marks them as required and will not deploy without them.
3. Give the `meetpad` service a domain (Coolify generates one otherwise) and deploy.

Coolify generates `AUTH_SECRET`, the Postgres password and `ENCRYPTION_KEY`. The key uses
`SERVICE_REALBASE64_32_*` because it must decode to 32 bytes; Coolify's `SERVICE_BASE64_*` values
are plain random text despite the name. **Back the generated `ENCRYPTION_KEY` up**: without it,
stored calendar credentials cannot be decrypted. Coolify's proxy is on a private Docker network,
so the default `TRUSTED_PROXIES` already covers it. Sign up right after the first deploy: the first
account becomes the administrator.

**Updating a Coolify deployment:** change the image tags of the two services in the compose file
you deployed. Do not paste a newer template over it. A deployment made from the template before
0.21 has older names: the web service `opencalendar` (Coolify keys its URL on it,
`SERVICE_URL_OPENCALENDAR`), the volume `opencalendar-postgres-data` and the database
`opencalendar`. Coolify names the volume after the resource and the volume name, so pasting the
newer template would start an empty database beside the old one, and the first account to sign up
there would become the administrator. Both sets of names work; only new deployments get `meetpad`.

## Modified builds (AGPL)

MeetPad is AGPL-3.0. If you run a modified build, people who use it over the network are owed
the source of what you run: publish your changes (a public fork is enough) and set `SOURCE_URL` to
it, so the "Source code" link in every page footer points at your code, not at this repository.
An unmodified image needs nothing: the default already points here.

## Email deliverability

Booking confirmations, reminders and sign-in links only help if they reach the inbox. Before going
live, set up the domain in `SMTP_FROM`:

1. **Sending domain aligned with SMTP.** Use an address on a domain you control, e.g.
   `SMTP_FROM=Example Calendar <no-reply@cal.example.com>`, and send through an SMTP server that
   is allowed to send for that domain (your mail provider or a transactional service). Do not
   send as a Gmail or Outlook address from another server: receivers reject it.
2. **SPF.** A TXT record on the sending domain that lists the SMTP server, e.g.
   `v=spf1 include:<your provider's SPF domain> -all`. Your provider documents the exact value.
3. **DKIM.** Turn on signing at the provider for the sending domain and publish the key it gives
   you as a TXT (or CNAME) record, e.g. at `<selector>._domainkey.cal.example.com`.
4. **DMARC.** A TXT record at `_dmarc.cal.example.com`, starting with
   `v=DMARC1; p=none; rua=mailto:dmarc@example.com` to collect reports, then `p=quarantine` or
   `p=reject` once the reports show your mail passes. DMARC passes only when SPF or DKIM passes
   **for the same domain as the From address**, which is why step 1 matters.
5. **Reply-To.** Mail goes out from the `SMTP_FROM` address, which nobody needs to read. Booking
   emails carry a `Reply-To` with the other party (the host on an invitee's email, the invitee on
   a host's), so a reply reaches a person; when an event type hides the organizer's email,
   invitees get no Reply-To. Account emails (sign-in links, password resets) have none, so give
   `SMTP_FROM` an address that bounces or auto-answers politely rather than one that silently
   drops replies.

Check the result by sending a booking to a Gmail or Outlook address and reading the headers:
`spf=pass`, `dkim=pass` and `dmarc=pass` should all appear. A reverse DNS (PTR) record for the
sending IP matters only if you run the SMTP server yourself.

## Reverse proxy and client IPs

Run MeetPad behind a reverse proxy (Caddy, nginx, Traefik, a load balancer) that **appends** the client address to `X-Forwarded-For`. Per-IP rate limits use the right-most hop that is not in `TRUSTED_PROXIES`, so values a client puts in the header itself are ignored. If the app port is exposed directly to the internet, clients can choose their apparent IP; per-account lockout still applies, but per-IP limits become weak. Set `TRUSTED_PROXIES` to your proxy's address range if it is not on a private network.

## First run

The first account created on an instance becomes its administrator, whatever `SIGNUP_MODE` is. Create your own account right after the first deploy (or deploy with the port closed until you have), then choose `SIGNUP_MODE`.

## Locked out of two-factor

An administrator resets a member's two-factor sign-in from **Administration > Users** (the account's **Security** tab). Nobody can reset their own there, so an instance's only administrator who has lost both their authenticator app and their backup codes is recovered from the host:

```bash
docker compose exec app node cli.js reset-two-factor admin@example.com
```

On a server with several organizations, name the account's organization: `reset-two-factor admin@example.com --organization acme` (the default is `default`).

It turns two-factor off for that account, removes its secret, backup codes and remembered devices, and signs it out everywhere. The account then signs in with its password; where **Require two-factor** is on, it goes straight to setup again. The command needs the database (it reads `DATABASE_URL` like the app), so only someone with shell access to the server can run it; there is no web or email path around the second factor. It prints what it did to the terminal and leaves no record in the app, so note it in your own operations log.

## Migrations on start

- `node cli.js migrate` runs Drizzle's programmatic `migrate()` against `db/migrations`
  (generated SQL + custom SQL such as the exclusion constraint), inside a Postgres advisory lock
  so parallel replicas do not race. pg-boss creates/upgrades its own `pgboss` schema when the
  worker starts.
- Migrations are **forward-only** and written to be compatible with the previous app version
  during a rolling restart (expand, migrate data, contract in a later release).
  The exception is 0.11's `0029_organization_drop` (see
  [Upgrading to 0.11](#upgrading-to-011-the-organization-model)): stop the old version first.
- `MIGRATE_ON_START=false` disables auto-migration for operators who run it as a separate step.

## Upgrades

1. Read the release notes (breaking changes are rare and flagged; see versioning in
   [api-and-webhooks.md](./api-and-webhooks.md#versioning-policy)).
2. Note the version you run now (`curl -s https://cal.example.com/api/health/live` shows it).
   You need it to roll back.
3. Back up the database (below), right before the upgrade. Keep that dump until you are sure you
   stay on the new version.
4. `docker compose pull && docker compose up -d`. The app migrates, then the worker starts.

### Upgrading to 0.28: organizations in the database

0.28 prepares the database for several organizations in one server
([ADR-0023](../adr/0023-many-organizations-in-one-server.md)). A self-hosted server stays one
organization and needs no change: same compose file, Coolify template and environment variables.

- The migration adds an `organization` table with one row, `default`, and puts every existing row
  of every table in it. It also adds a column, a key and a row-level security policy to each
  table, and widens the foreign keys to include the organization. On a large database the new keys
  take a while to check; the app starts once the migration is done.
- **PostgreSQL 15 or later** is needed (the bundled database is 16). On an older server the
  migration stops with a message before changing anything.
- The app keeps connecting as the database user that owns the tables (`POSTGRES_USER` in the
  compose file). Row-level security does not apply to that user, so everything behaves as before.
- If you run the app as a **different, non-owner database user** (not a documented setup), that
  user sees no rows after this upgrade. Point `DATABASE_URL` at the owner, or upgrade to 0.29 and
  set up [database roles](#database-roles).
- Rolling back works as usual: restore the dump taken before the upgrade.

### Upgrading to 0.29: organizations on their own hosts

Nothing changes for a server with one organization: `MULTI_TENANT` is off unless you set it, and
every request keeps belonging to the `default` organization whatever its host.

- The migration makes emails, usernames, team slugs and a few other keys unique per organization
  instead of across the server, and adds the `organization_domain` table (empty).
- Jobs now carry their organization. Jobs queued by 0.28 (reminders, for example) carry none and
  run as `default`, which is where every row of a 0.28 database is.
- To serve several organizations, follow [database roles](#database-roles).

### Upgrading to 0.39: self-serve sign-up

People see no change unless you set `SELF_SERVE_URL`.

- Pages load their scripts and styles from `/start/_next/static` instead of `/_next/static`. Only a
  reverse proxy with a rule of its own for that path needs a change; both paths work.
- The migrations add three empty tables (`hosted_account`, `funnel_event`, `signup`) and change the
  trigger that protects the audit log: the tables' owner can now delete an organization's entries, but
  only those of the one organization it is deleting.
- Rolling back to 0.38 works with the same database: 0.38 ignores the tables. It doesn't pause booking
  pages or delete anything.

### Upgrading to 0.34: offers, a base domain each

Nothing changes for a server with one organization, or one that keeps `PLATFORM_BASE_DOMAIN`, and
nothing needs doing.

- The migration adds an empty `offer` column to `organization`. Every organization keeps its
  hosts, and follows the default offer until one is set.
- To sell under more than one name on one server, replace `PLATFORM_BASE_DOMAIN` with
  `PLATFORM_BASE_DOMAINS` (setting both stops the server at startup), pick
  `PLATFORM_DEFAULT_OFFER`, and give the existing organizations their offers:
  `node cli.js update-organization <id> --offer <offer>`. See
  [offers](#offers-a-base-domain-and-sender-each).
  Keep the old `PLATFORM_BASE_DOMAIN` as one of the offers' base domains while organizations have
  hosts under it: hosts under a base domain are the server's, and one that is no longer a base
  domain could be claimed as a custom domain.
- Add `PLATFORM_SENDERS` after the organizations have their offers, so no organization sends
  under another offer's name in between.
- Rolling back to 0.33 works with the same database: 0.33 ignores the column. Put
  `PLATFORM_BASE_DOMAIN` back in place of the three new variables.

### Upgrading to 0.33: custom domains

Nothing changes for a server with one organization, and nothing needs doing.

- The migration adds five empty columns to `organization_domain` (the verification token, the
  last check and since when a domain waits for verification). Existing hosts keep serving as they
  did.
- With `MULTI_TENANT=true`: an organization's administrators can add custom domains under
  Settings > General, a new hourly job re-checks them, and
  `GET /api/platform/v1/domains/allowed` answers your reverse proxy's on-demand TLS check. Set up
  the proxy as in [custom domains](#custom-domains-and-on-demand-tls) before you tell
  administrators about it; until then a verified custom domain serves only once the proxy has a
  certificate for it.
- Sign-in, sign-in callbacks and SAML now always use an organization's subdomain (its first host
  that is not a custom domain), even when a custom domain is its primary. An organization whose
  primary is already a custom domain (set with `cli add-domain --custom --primary` before 0.33)
  signs in on its subdomain from now on: register the subdomain's callback, entity ID and ACS
  with its identity providers before you upgrade. An organization with only custom domains keeps
  signing in on them. Find them with
  `SELECT organization_id, host FROM organization_domain WHERE kind = 'custom' AND is_primary`.
- A custom domain added with `cli add-domain --custom` before 0.33 and marked verified by hand
  keeps serving; it has no token, so the re-check job leaves it alone. One that was never verified
  gets a token the first time an administrator presses **Verify** (or runs `cli verify-domain`).
- Rolling back to 0.32 works with the same database: 0.32 ignores the new columns. A custom
  domain verified in 0.33 keeps serving in 0.32.

### Upgrading to 0.32: the platform API and plan limits

Nothing changes for a server with one organization, and nothing needs doing.

- The migration adds columns to `organization` (status, plan and limits). Every organization
  becomes `active` with no plan and no limits.
- New and optional, for a server with several organizations: `PLATFORM_API_TOKEN`,
  `PLATFORM_BASE_DOMAIN`, `PLATFORM_EVENTS_URL` and `PLATFORM_EVENTS_SECRET` (see the
  [platform API](../api/platform.md)). Left unset, the platform API answers 404 and no events are
  sent.
- With `MULTI_TENANT=true`, an organization's first account no longer becomes its administrator by
  itself. Make administrators with the platform API's invitation or `node cli.js create-admin`.
- Rolling back to 0.31 works with the same database: 0.31 ignores the new columns.

### Upgrading to 0.31: sign-in, calendars and email per organization

Nothing changes for a server with one organization, and nothing needs doing.

- The migration adds two tables, `oidc_provider` and `smtp_override`, both empty. `OIDC_*` and
  `SMTP_*` keep working as before; on a server with several organizations they are the `default`
  organization's and the shared server's (see [an identity provider per
  organization](#an-identity-provider-per-organization) and [email per
  organization](#email-per-organization)).
- SAML providers keep their settings. The migration empties the SSO plugin's own organization
  column, which MeetPad never used.
- Calendar connections (Google, Microsoft, Zoom) keep their redirect URI. A connection someone
  started in the minutes before the upgrade ends with "try again"; connecting again works.
- New and optional: `SMS_SERVER_DAILY_LIMIT`, a daily cap on SMS for the whole server.
- Rolling back to 0.30 works with the same database: 0.30 ignores the new tables.

### Upgrading to 0.30: settings, links and payments per organization

Nothing changes for a server with one organization, and nothing needs doing.

- The migration renames `instance_settings` to `organization_settings` and keys it, like
  `payment_settings`, by organization. Your settings stay the `default` organization's.
- `SIGNUP_MODE`, `CAPTCHA`, `EMBED_ALLOWED_ORIGINS` and `OIDC_ONLY` keep working: they are now the
  defaults that an organization's administrator can override under **Settings > Access**.
- Stripe: the webhook URL is now `/api/payments/stripe/webhook/default` (Settings > Payments shows
  it). The old `/api/payments/stripe/webhook` keeps working for now; a later release removes it and
  says so in its upgrade notes. Change the endpoint URL in Stripe's dashboard when convenient. `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` belong to the
  `default` organization.
- Sealed values (calendar tokens, payment keys, webhook secrets) are now bound to their
  organization. Values sealed by 0.29 keep opening. To bind them now (optional), run
  `docker compose exec app node cli.js rotate-keys`; it needs no `ENCRYPTION_KEY_PREVIOUS` for this.
- Upgrade the app and a separate worker together. 0.29 can't open values that 0.30 sealed: after a
  rollback, restore the dump taken before the upgrade, or save payment keys, webhook secrets and
  calendar connections again.

### Upgrading from LibreCal

LibreCal is now MeetPad. Releases from 0.12 on are published as `ghcr.io/soluma-io/meetpad`; the
old image `ghcr.io/soluma-io/librecal` stays available but gets no new versions. To upgrade a
LibreCal install, change the image name to `ghcr.io/soluma-io/meetpad` (in `.env` as
`MEETPAD_IMAGE`, or `image:` in your compose file) and follow the steps above. Nothing else
changes: same database, volumes and environment variables. Run Compose from the same folder as
before: it names the database volume after the folder. If you move to a new folder (for example a
fresh `meetpad` clone), set `COMPOSE_PROJECT_NAME` to the old folder's name first.

### Upgrading to 0.21: the last OpenCalendar and LibreCal names

0.21 gives every remaining name a MeetPad name. Nothing needs to change on your side when you
upgrade; the older names keep working as the table below says. Worth doing in your own time:

- **Prometheus:** move dashboards and alerts from `opencalendar_*` to `meetpad_*`. 0.21 publishes
  every metric under both names with the same values until 0.24; later releases drop the `opencalendar_*` aliases.
- **API apps:** new and rotated app secrets start with `mp_app_`. Secrets that start with `lc_app_`
  keep working; rotate them when convenient, nothing forces it.
- **Embeds:** frames the loader (`/embed.js`) and the embed builder make now post
  `source: "meetpad"`. A page that listens to a frame directly, without the loader, keeps getting
  `source: "opencalendar"` until it adds `embedSource=meetpad` to the frame URL
  ([embeds](./embeds.md#names-from-before-the-rename)).
- **Database:** see [database and volume names](#database-and-volume-names); an existing install
  keeps its names and needs no change.

#### Database and volume names

| | New install (0.21 on) | Install made before 0.21 |
|---|---|---|
| `docker-compose.yml` database and user | `meetpad`, from `POSTGRES_DB` and `POSTGRES_USER` in `.env` (copied from `.env.example`) | `opencalendar`: its `.env` has neither variable, and Compose falls back to the older names |
| `docker-compose.yml` volume | `<folder>_pgdata` | the same, unchanged |
| Coolify service, URL variable, volume, database | `meetpad`, `SERVICE_URL_MEETPAD`, `meetpad-postgres-data`, `meetpad` | `opencalendar`, `SERVICE_URL_OPENCALENDAR`, `opencalendar-postgres-data`, `opencalendar`: keep the file you deployed |
| Development database (`docker-compose.dev.yml`) | `meetpad` | `opencal`; keep the older `DATABASE_URL` in `.env` ([setup](../04-development/setup.md)) |

MeetPad never renames or moves a database: there is no data migration. To give an existing
install the new names anyway, dump the database, start a new install with the `meetpad` names and
restore the dump into it ([backups](#backups)). Do not add `POSTGRES_USER=meetpad` to the `.env`
of an existing install: Postgres only reads it when it creates an empty volume, so the app would
fail to sign in to the database.

### Renamed internal names

The project was called OpenCalendar, then LibreCal, now MeetPad. Every name says MeetPad; wherever
outside code, stored data or an earlier version of a running process uses the old name, the old
name is still accepted or kept. Nothing needs to change on your side when you upgrade.

| Name | New name | Old still accepted? | Why |
|---|---|---|---|
| `window.OpenCalendar` (embed API) | `window.Meetpad` | Yes, the same object | Partner sites call the old name |
| `data-opencalendar-inline`, `-link`, `-config`, `-ready` | `data-meetpad-*` | Yes, read when the new attribute is absent | Partner sites' HTML; the embed builder now generates the new names |
| `opencalendar:<event>` DOM events | `meetpad:<event>` | Yes, both dispatched | Partner sites listen to the old names |
| Embed postMessage `source: "opencalendar"` | `source: "meetpad"` (0.21), for frames whose URL has `embedSource=meetpad`, as the loader and the embed builder's iframe code make them | Yes: a frame without the parameter keeps the older source, and the loader accepts both | Pages that listen to a frame directly check the older source ([embeds](./embeds.md#names-from-before-the-rename)) |
| `X-OpenCalendar-Event`, `-Delivery`, `-Signature` (webhooks) | `X-Meetpad-*` | Yes, both sent with the same values (old ones deprecated) | Receivers verify the old signature header |
| Webhook User-Agent `OpenCalendar-Webhooks/1` | `Meetpad-Webhooks/1 OpenCalendar-Webhooks/1` | Yes, both product tokens | Receivers may match on the old token |
| Custom webhook header prefix `X-OpenCalendar-` (refused) | `X-Meetpad-` also refused | Yes | Both prefixes belong to the fixed headers |
| `X-OpenCalendar-Booking` (email header, INT-019) | `X-Meetpad-Booking` | Yes, both sent (old one deprecated) | Mail add-ons read the old header |
| `WWW-Authenticate: Bearer realm="opencalendar"` | `realm="meetpad"` | No | Informational; clients do not match on it |
| Signed email links (accept/reject), key label `opencalendar:signed-link:v1` | `meetpad:signed-link:v1` | Yes, verified with either | Links in emails sent before the upgrade must keep working until they expire |
| OAuth connect state cookie, encryption label `opencalendar:oauth-state` | `meetpad:oauth-state` | Until 0.24; later releases open the new label only | A connection started just before the upgrade could finish |
| Booking captcha key label `opencalendar:captcha:v1` | `meetpad:captcha:v1` | Yes, verified with either | A challenge issued just before the upgrade can be solved |
| Advisory lock `opencalendar:first-admin` | `meetpad:first-admin` (0.21) | Until 0.24 (0.21-0.24 take both); later releases take the new key only | Old and new processes overlapping during an upgrade had to exclude each other; upgrade from older than 0.21 through 0.24, or stop every old process first |
| Prometheus metrics `opencalendar_*` | `meetpad_*` (0.21) | Until 0.24 (both published); later releases publish `meetpad_*` only | Dashboards and alerts had to move to the new names |
| App secret prefix `lc_app_` | `mp_app_` (0.21) | Yes, verified for good | Apps store their secret |
| OAuth connect state cookie `oc_oauth` | `meetpad_oauth` (0.21) | Until 0.24; later releases read the new cookie only | A connection started just before the upgrade could finish |
| Calendar file `PRODID:-//OpenCalendar//EN` | `-//MeetPad//EN` | No | Names the producing software only; event UIDs are unchanged |
| `OPENCALENDAR_IMAGE` | `MEETPAD_IMAGE` | Yes, read when `MEETPAD_IMAGE` is not set | Existing installs' `.env` |
| Database name and user, Coolify service and volume | `meetpad` for new installs (0.21) | Yes, an install keeps its names ([database and volume names](#database-and-volume-names)) | Existing installs keep their data, secrets and settings |
| In-process globals (`__opencalDb`, `__ocInstanceSettingsCache`, …), the proxy's `x-opencal-embed` and `x-oc-lang` request headers | `__meetpad*`, `x-meetpad-embed`, `x-meetpad-lang` | No | Internal to one process; never stored or seen outside |

### Upgrading to 0.11: the organization model

0.11 makes a server one organization with two roles, **Admin** and **Member**, and per-team
**managers**. Its migrations drop data that has no place in the new model. MeetPad follows the
"no migration paths" rule for this change: nothing is mapped across.

Migration `0028_organization` only adds: the manager flag on team memberships, organization-wide
webhooks, and the tables for installed apps and their audit. Migration `0029_organization_drop`
then drops:

| What goes | What it means after the upgrade |
|---|---|
| Every team role (owner, admin, member) | **No team has a manager.** Former team owners and team admins are plain team members and can no longer change their teams. Until an admin assigns managers, only admins run the teams. |
| The role on pending email invitations and invite links | Invitations and links stay valid; everyone joins as a team member. |
| Workflow webhook steps on workflows whose owner is not an admin | Those steps are deleted; their workflows keep their other (email) steps. |
| Every personal API key and pending connect request | **Every connected app stops working** until an admin installs it under **Administration > Integrations > Apps** and the integrator switches to the app secret (see [apps](./api-and-webhooks.md#apps-and-acting-for-a-person)). |

Kept as they are: teams with their ids, URLs and public pages; who is in each team; personal and
team event types with their hosts and managed copies; bookings and their links; schedules; routing
forms; workflows (minus the steps above); every webhook (personal, team and event-type ones are
now managed by admins only); instance settings, branding, users and two-factor.

Before you upgrade:

1. Note who should manage each team (for example the former team owners), so you can make them
   managers afterwards. The roles are gone once `0029` has run.
2. Find out which apps people connected (each person sees theirs on the old **Connected apps**
   page). Each one has to be installed once by an admin, and its integrator must change to app
   credentials.
3. Don't roll the upgrade replica by replica: `0029` drops columns the previous version reads, so
   an old replica fails against the migrated database. Stop the old version first
   (`docker compose stop app worker`), then `docker compose pull && docker compose up -d`.

After you upgrade:

1. As an admin, open **Administration > Teams**, open each team, tab **Members**, and use **Make
   manager** in a person's ⋮ menu for whoever should run it.
2. Under **Administration > Integrations > Apps**, click **Install app** for each app that should
   act for people, tick its scopes, and enter the secret (shown once) in the app's server-side
   settings.
3. Check **Administration > Integrations > Webhooks**: the webhooks people made for themselves are
   listed there with the scope of that person's bookings.

The old pages `/settings/webhooks`, `/settings/apps` and `/settings/connect/...` now answer 404.

## Database roles

MeetPad knows two kinds of database user ([ADR-0023](../adr/0023-many-organizations-in-one-server.md)):

- **The owner** owns the tables. It runs migrations and server-wide work (the maintenance job,
  creating organizations). PostgreSQL's row-level security does not apply to a table's owner or to
  a superuser. The compose file and the Coolify template connect as `POSTGRES_USER`, a superuser,
  which is right for a server with one organization.
- **The app role** serves requests on a server with several organizations. It must not own the
  tables and must not be a superuser, so row-level security shows it only the current
  organization's rows.

A server with one organization (the compose file, the Coolify template) keeps one owner URL in
`DATABASE_URL` and changes nothing. A server with several organizations:

1. Migrate as the owner, then create the app role and give it its rights. `grant-app-role` runs
   the statements below as the owner (`DATABASE_OWNER_URL`, else `DATABASE_URL`):

   ```sh
   node cli.js migrate
   psql "$OWNER_URL" -c "CREATE ROLE meetpad_app LOGIN PASSWORD '...' NOSUPERUSER NOBYPASSRLS"
   node cli.js grant-app-role meetpad_app
   ```

   ```sql
   GRANT USAGE ON SCHEMA public TO meetpad_app;
   GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO meetpad_app;
   GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO meetpad_app;
   -- Deleting an organization cascades into every table, and the hosts decide which organization
   -- a request belongs to: only the owner changes either.
   REVOKE INSERT, UPDATE, DELETE ON organization, organization_domain FROM meetpad_app;
   -- Tables and sequences that later migrations add (run as the owner, here `meetpad`):
   ALTER DEFAULT PRIVILEGES FOR ROLE meetpad IN SCHEMA public
     GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO meetpad_app;
   ALTER DEFAULT PRIVILEGES FOR ROLE meetpad IN SCHEMA public GRANT USAGE ON SEQUENCES TO meetpad_app;
   -- The job queue: a job queued inside one of the app's transactions is written as the app role.
   CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION meetpad;
   GRANT USAGE ON SCHEMA pgboss TO meetpad_app;
   GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA pgboss TO meetpad_app;
   ALTER DEFAULT PRIVILEGES FOR ROLE meetpad IN SCHEMA pgboss GRANT SELECT, INSERT ON TABLES TO meetpad_app;
   ```

2. Set, on the app and the worker:

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | the app role (`postgres://meetpad_app:...@host/meetpad`) |
   | `DATABASE_OWNER_URL` | the owner: migrations, the job queue, the maintenance job, metrics |
   | `MULTI_TENANT` | `true` |

   With `MULTI_TENANT=true` the server refuses to start if `DATABASE_URL` is a superuser, has
   `BYPASSRLS` or owns the tables, since row-level security would not apply to it.

3. Add the organizations and the hosts they answer on. Each organization's primary host is the
   origin of its emailed links and sign-in callbacks; requests to a host no organization has get
   a 404 (health checks at `/api/health/*` answer on any host). `default` is the organization a
   server with one organization has always had.

   ```sh
   node cli.js add-domain meet.example.com default --primary
   node cli.js create-organization acme "Acme Inc."
   node cli.js add-domain acme.meet.example.com acme --primary
   node cli.js create-admin maya@acme.example --organization acme   # after Maya signs up there
   ```

4. Optional: let a control plane run the organizations through the [platform API](../api/platform.md)
   instead of the CLI. Set `PLATFORM_API_TOKEN` (and `PLATFORM_BASE_DOMAIN`, or
   `PLATFORM_BASE_DOMAINS` for [offers](#offers-a-base-domain-and-sender-each), and
   `PLATFORM_EVENTS_URL` with `PLATFORM_EVENTS_SECRET` for its events). A new organization starts
   invite-only and its first admin gets an email invitation; with `MULTI_TENANT` the first account
   of an organization no longer becomes its admin by itself. The plan's limits (seats, daily SMS,
   custom domains) and the organization's status (`suspended` shows "Not available" and refuses
   sign-in, keeping its data) are set the same way, or with `node cli.js update-organization`
   (which also changes an organization's name and slug).

Each organization has its own accounts: the same email can sign up on two organizations' hosts and
gets two accounts, with separate passwords and sessions. Sign-in cookies are host-only, so a
session never travels to another organization's host.

### Offers: a base domain and sender each

One server can sell organizations under more than one name: say hosted MeetPad customers on
`{slug}.meetpad.app` and the businesses of a partner's cloud on `{slug}.meet.soluma.io`. Each name
is an **offer**, with its own base domain and, optionally, its own sender:

```sh
PLATFORM_BASE_DOMAINS=hosted=meetpad.app,soluma=meet.soluma.io
PLATFORM_DEFAULT_OFFER=hosted
PLATFORM_SENDERS=hosted=MeetPad          # "Acme via MeetPad" <SMTP_FROM's address>
```

- An organization's offer is set when it is created (`offer` in the
  [platform API](../api/platform.md), `--offer` in `cli create-organization`), else it is
  `PLATFORM_DEFAULT_OFFER`. Its primary host is `{slug}.{the offer's base domain}` unless a host
  is given.
- A slug is one organization's on the whole server, whatever its offer: `acme` can't be
  `acme.meetpad.app` for one organization and `acme.meet.soluma.io` for another.
- Changing an organization's offer (`PATCH` with `offer`, or `cli update-organization --offer`)
  changes its sender and the base domain it is shown under, **not its hosts**. Its addresses keep
  working, and links keep using its primary host. To move it to the new base domain, add the new
  host as its primary, as a step of its own; the old host keeps serving until you remove it:

  ```sh
  node cli.js update-organization acme --offer hosted
  node cli.js add-domain acme.meetpad.app acme --primary
  ```

- Your reverse proxy serves every base domain, with a certificate per host on demand: add each
  base domain's wildcard DNS record and a site for `*.{base domain}` next to the existing one
  ([custom domains](#custom-domains-and-on-demand-tls)); the ask endpoint answers for each
  organization's hosts, whatever the base domain.
- `node cli.js list-organizations [<id>]` shows organizations with their offer, base domain and hosts.

### Self-serve sign-up

People can sign up their own organization, try it and pay for it, without you doing anything. This is
for someone who sells hosted MeetPad; a server for one organization doesn't need it.

```sh
SELF_SERVE_URL=https://example.com/start   # always /start, on a host no organization uses
SELF_SERVE_TRIAL_DAYS=7
SELF_SERVE_RETENTION_DAYS=30
```

- It needs `MULTI_TENANT=true` and a base domain (`PLATFORM_BASE_DOMAINS` or `PLATFORM_BASE_DOMAIN`).
- The host can be your website's. Send `/start` and everything below it to MeetPad, with the query and
  the `Host` header unchanged, and the rest to your website, which then can't use `/start` itself. With
  Caddy:

  ```
  example.com {
      @meetpad path /start /start/*
      handle @meetpad {
          reverse_proxy 127.0.0.1:3000
      }
      handle {
          reverse_proxy 127.0.0.1:4000   # your website
      }
  }
  ```

- If a CDN such as Cloudflare stands in front of that host, have the reverse proxy take the visitor's
  address from it (Caddy's `trusted_proxies`). Otherwise all visitors share one rate limit.
- `/start` takes `?plan=organization&billing=monthly` or `billing=yearly`, so a pricing page can pass
  on what someone picked. `/start/login` helps people find their organization's sign-in page.
- Google and Microsoft show up there when they are set up for the server. Add
  `{SELF_SERVE_URL}/api/auth/callback/google` (or `microsoft`) to the provider's list of redirect
  addresses, next to the existing ones. Signing up and signing in to every organization on the server
  return through it.

Anyone can sign up, so an organization that doesn't pay can invite 50 people a day. If the server sends
text messages, set `SMS_SERVER_DAILY_LIMIT` too: trials send on your account.

Only organizations that signed up this way have a trial. Those you make with the platform API or the
command line are never paused, billed or deleted by MeetPad.

#### Billing

```sh
BILLING_STRIPE_SECRET_KEY=sk_test_...
BILLING_STRIPE_WEBHOOK_SECRET=whsec_...
BILLING_MONTHLY_PRICE=10
BILLING_YEARLY_PRICE=8
BILLING_MIN_SEATS=3
```

1. In Stripe, add a webhook endpoint at `{APP_URL}/api/billing/stripe/webhook` for
   `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`,
   `customer.subscription.deleted`, `customer.subscription.paused` and `customer.subscription.resumed`.
2. Save the customer portal's settings once in Stripe (**Settings > Billing > Customer portal**), or
   Stripe refuses to open it. Leave changing quantities off, as MeetPad sets the seats, and turn pausing
   a subscription off, as MeetPad has no such plan. Let customers change their address and tax ID there.
3. Set the two keys. Products and prices need no setup: the prices come from the variables above.
4. Optional: the name on your customers' card statements. Without a product of your own, Stripe shows
   the account's statement descriptor. To show another text for these subscriptions only, make a
   product in the same account (test or live, as the key) with that **statement descriptor** (5 to 22
   characters, at least one letter) and set `BILLING_STRIPE_PRODUCT` to its id. Its name is the name
   on invoices and in Checkout. Prices still come from the variables above.

A subscription's seats are the accounts that aren't disabled, at least `BILLING_MIN_SEATS`.

Checkout asks for a billing address, and a business can add its VAT or other tax number. Both are on
the invoices. Checkout charges in `BILLING_CURRENCY` alone. MeetPad doesn't calculate tax: no tax is
added to the price.

- Suspending or cancelling an organization with the platform API doesn't end its subscription: cancel
  that in Stripe.
- Going from test keys to live ones, Stripe doesn't know the test customers: an organization that tried
  billing in test mode still counts as paying and can't open its billing page. Before you switch, set
  `customer_id`, `checkout_session_id` and every `subscription_` column in `hosted_account` to null.

#### What happens when a trial ends

With billing on, an organization without a subscription stops taking bookings when its trial ends. Its
pages show `SELF_SERVE_PAUSED_TEXT`, existing bookings stay, and its administrators can still sign in
and add billing. `SELF_SERVE_RETENTION_DAYS` after the email about it, the data is deleted: always at
least two days after a second email, and only when Stripe confirms that no subscription is live and no
checkout is open. Emails go out on day one, two days before the trial ends, when it ends, and before
the deletion. If you switch billing on later, organizations whose trial is over are paused then, and
their data is kept the whole time from that day.

Each organization's first steps (signed up, connected a calendar, got a booking, added billing) are in
the table `funnel_event` and in the log as `funnel.step`, without anything about a person.

### Custom domains and on-demand TLS

An organization can serve its booking pages on a domain of its own, such as `book.acme.com`
(ADR-0023, Stage 7). Its administrator adds the domain under **Settings > General > Domains**, and
MeetPad shows the two DNS records to create at the domain's DNS provider:

| Name | Type | Value |
| --- | --- | --- |
| `_meetpad-challenge.book.acme.com` | TXT | the token shown, e.g. `mp-3f9c…` |
| `book.acme.com` | CNAME | the organization's own host, e.g. `acme.meet.example.com` |

The TXT record proves the organization controls the domain; the CNAME sends visitors to this
server. **Verify now** looks the TXT record up at once; an hourly job also verifies a new domain
once its record shows (for 7 days after it was added). DNS lookups go through the system's
resolver, or `DOMAIN_DNS_SERVERS`; MeetPad calls no DNS provider's API.

Once verified, the domain serves the organization's booking pages, team pages, forms, booking
links and embeds. The administrator can make it the **primary domain**: links in emails, calendar
files, embeds snippets and the API then use it. Signing in and the app itself stay on the
organization's subdomain, whatever is primary: `/login`, `/signup` and every signed-in page on a
custom domain redirect there, so identity providers (OIDC, SAML) and the calendar providers' OAuth
apps keep the addresses they were registered with.

- **Keep the TXT record.** The hourly job looks it up again. When it has been gone (or holds
  another value) for **72 hours**, the domain stops serving, and if it was the primary the
  subdomain becomes primary again; the administrator can verify it again at any time. A failed
  lookup (a timeout, a DNS server error) never counts against a domain.
- **Plans.** With a [platform API](../api/platform.md) plan that sets `customDomains: false`, the
  administrator can't add or verify custom domains, and those already verified stop serving at
  once (they come back when verified again on a plan that allows them).
- An organization has at most 10 custom domains. A domain another organization uses can't be
  added; one it added and never verified is free again after 7 days.
- Operators can do the same from the command line: `node cli.js add-domain book.acme.com acme
  --custom` prints the TXT record, and `node cli.js verify-domain book.acme.com acme [--primary]`
  checks it.

**Certificates.** A custom domain needs a TLS certificate before anyone can open it, and the
server can't know the domains in advance. Let the reverse proxy get them on demand, and let it ask
MeetPad first: `GET /api/platform/v1/domains/allowed?domain={host}` answers `200` for an
organization's subdomain or verified custom domain (while the organization is active) and `404`
for anything else, so nobody can make your proxy request certificates for names MeetPad doesn't
serve. It needs no token, answers only on a host no organization has (call the app directly, not
through a public name), is cached per process and limited to 300 questions a minute per client.

With Caddy, [`deploy/caddy/Caddyfile`](../../deploy/caddy/Caddyfile) does this. It also gets the
organizations' subdomains certificates on demand, so no wildcard certificate (and no DNS provider
API for one) is needed:

```text
{
	email {$ACME_EMAIL}
	on_demand_tls {
		ask http://{$MEETPAD_UPSTREAM:meetpad:3000}/api/platform/v1/domains/allowed
	}
}

{$MEETPAD_HOST:meet.example.com} {
	reverse_proxy {$MEETPAD_UPSTREAM:meetpad:3000}
}

https:// {
	tls {
		on_demand
	}
	reverse_proxy {$MEETPAD_UPSTREAM:meetpad:3000}
}

http:// {
	redir https://{host}{uri} permanent
}
```

`ask` is Caddy's short form of `permission http { endpoint … }` (Caddy 2.8 and later); either
works. Tested with Caddy 2.11.9.

Other proxies need the same two things: certificates obtained when a new name is first seen, and
a check against the `allowed` endpoint before each one. A proxy that can't do that can still serve
the organizations' subdomains with a wildcard certificate; custom domains then need a certificate
added by hand for each.

### Email per organization

Every organization's mail goes out through the `SMTP_*` server from the `SMTP_FROM` address, named
after the organization: `"Acme Inc. via MeetPad" <no-reply@example.com>`. A workflow step's own
sender name gets the same suffix (`"Acme Support via MeetPad"`), so no organization can send under a
bare name of its choosing from the server's address. One exception: an organization whose name is
the sender name's own brand (organization "Soluma" with `SMTP_FROM` `Soluma Meet <...>`: the same
name or its first whole words, any case) sends as `SMTP_FROM` itself, with no "via". Each email carries its organization's
branding (Settings > Branding) and links to its primary host.

With [offers](#offers-a-base-domain-and-sender-each), an offer listed in `PLATFORM_SENDERS` sends
from its own sender instead of `SMTP_FROM`, by the same rules: `PLATFORM_SENDERS=hosted=MeetPad
<hello@meetpad.app>` makes `"Acme via MeetPad" <hello@meetpad.app>`. The address needs the mail
records (SPF, DKIM) your SMTP server needs to send for it.

An organization can send through an SMTP server of its own instead, from its own address. Its
settings are sealed with `ENCRYPTION_KEY` and bound to the organization; the password is read from
an environment variable, never from the command line:

```sh
ACME_SMTP_PASSWORD=... node cli.js set-smtp acme --host smtp.acme.example --port 587 \
  --user mailer@acme.example --password-env ACME_SMTP_PASSWORD --from "Acme Inc. <no-reply@acme.example>"
node cli.js remove-smtp acme   # back to the shared server
```

Add `--secure` for implicit TLS (port 465). The worker picks a change up within a minute. Its mail
is then from `--from` as given, and a workflow step's sender name gets the suffix with that
address's display name. If its stored settings can't be opened (another `ENCRYPTION_KEY`), its
emails fail and retry, and the worker logs `email.sender_unavailable`; they never go out through
the shared server instead. `rotate-keys` re-seals these settings like other secrets.

SMS goes out through the one `SMS_PROVIDER` account. `SMS_PER_NUMBER_DAILY` and `SMS_DAILY_LIMIT`
count per organization; the per-number cap also counts across all organizations, so spreading
messages over several doesn't send more to one number, and `SMS_SERVER_DAILY_LIMIT` caps the
server's total.

### Setting up a business from the command line

An operator can give a new organization the app its webmail signs in with, and its first people,
without signing in to its site. Both commands take the organization's slug or id, connect as
`DATABASE_OWNER_URL` (else `DATABASE_URL`), and refuse an organization that doesn't exist.

```sh
# 1. The organization and its host (with --admin-email its first admin also gets an invitation).
node cli.js create-organization runwild "Run Wild" --offer soluma

# 2. The webmail's app, with the same scopes as the default organization's "Soluma Mail".
node cli.js create-app runwild "Soluma Mail" --like "default/Soluma Mail" --secret-file ./runwild-mail.secret
#    or name the scopes: --scopes profile:read,event_types:read,links:write,bookings:read,bookings:write,meetings:write

# 3. People: active members whose address counts as verified.
node cli.js add-member runwild maya@runwild.example --role admin
node cli.js add-member runwild test@runwild.example
```

- **`create-app`** installs the app as Administration > Integrations > Apps does: the same name
  and scope rules, the same `app.created` entry in the organization's audit log (by `cli`). Its
  secret is written to `--secret-file`, a new file readable by its owner only; an existing file is
  refused, and the secret is never printed or logged. Enter it in the webmail (Meet's admin
  setting **App secret**), then delete the file. The secret works on that organization's hosts
  only. A second working app of the same name in the organization is refused, since a secret
  can't be shown again: rotate or revoke the first one in Administration > Integrations > Apps.
  In a container, write the file to a mounted folder, or read it back with
  `docker compose exec app cat <file>` and remove it there.
- **`add-member`** makes the account an accepted invitation makes: active, its address verified,
  with the organization's defaults for new accounts (time zone, language, week start, time
  format), counted against the plan's seats. `--role admin` makes an administrator (default:
  member). The audit log shows an invitation by `cli`, accepted at once. The person signs in on
  the organization's host with an email link or its identity provider (an app can act for them
  from that moment). An address that already has a working account there is left as it is, and
  the command says so (exit 0); a turned-off or unverified account of that address is refused.
  No email is sent unless `--invite`, which queues the usual invitation email with a link to the
  organization's sign-in page.

## Rollback

**Downgrades without a restore are not supported.** Migrations only run forward, and an older
version is not guaranteed to work on a database a newer version has migrated. Rolling back means
going back to the database as it was before the upgrade, so anything written since (new bookings,
accounts, settings) is lost; export or note it first if you need it.

1. Stop the app and the worker, so nothing writes while you restore:
   `docker compose stop app worker`.
2. Restore the dump taken right before the upgrade (Postgres keeps running):
   `docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < backup-before-upgrade.dump`.
3. Set the image back to the version you ran before, as a full version: for example
   `MEETPAD_IMAGE=ghcr.io/soluma-io/meetpad:0.12.0` in `.env`, or `image:` in your compose
   file. A minor tag such as `0.12` would pull the newer patch again. Versions up to 0.11 exist
   only under the old name, for example `ghcr.io/soluma-io/librecal:0.11.0`.
4. Start the previous version: `docker compose up -d app worker`. The migrations in the dump match
   that version, so it starts without migrating.
5. Check `GET /api/health/live` shows the old version and `GET /api/health/worker` answers 200.

Supported path: any release to any later release within the same major version; across majors,
upgrade to the last minor of the previous major first.

## Backups

Everything (users, bookings, encrypted credentials, job queue) is in Postgres.

```bash
# nightly logical backup (the container knows its own user and database: meetpad, or opencalendar
# for an install made before 0.21)
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > backup-$(date +%F).dump
# restore into an empty database
docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < backup-2026-09-28.dump
```

- **Restore drill (NFR-014):** `docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < backup.dump`, then restart `app` and `worker`. Run it against a scratch instance before every release.
- Restoring with a different `ENCRYPTION_KEY` does not corrupt anything, but queued emails and (from M2) stored credentials can't be decrypted: the worker logs `email.invalid_payload` and calendar connections show as errored until reconnected.
- **Back up `ENCRYPTION_KEY` separately** (password manager). Without it, calendar credentials
  in a restored database are unusable (users would have to reconnect).
- Larger installs: continuous archiving with WAL-G or pgBackRest, or a managed Postgres.

## Reverse proxy

- Terminate TLS at Caddy, Traefik or nginx; set `APP_URL` to the public https URL.
- Forward `Host`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `X-Forwarded-For`. Next.js rejects
  Server Action POSTs whose `Origin` doesn't match `x-forwarded-host`/`host` (its CSRF check), so
  the proxy must pass the public host and the browser's `Origin` header through unchanged (Server
  Action requests with neither `Origin` nor `Sec-Fetch-Site` are refused as a CSRF backstop).
- `Strict-Transport-Security` is sent on pages when `APP_URL` is https; set it at the proxy too
  if you want it on every response.
- Disable response buffering for streaming (nginx: `proxy_buffering off;` or the
  `X-Accel-Buffering: no` header, per Next.js self-hosting guide).
- OAuth callbacks (`/api/integrations/*/callback`, `/api/auth/*`) must be reachable by the
  user's browser; nothing needs inbound traffic from third-party servers. With `MULTI_TENANT`,
  route `APP_URL`'s host to MeetPad too, even when it is no organization's: the calendar
  callback answers there and sends the browser on to the organization's host. For custom
  domains, see [custom domains and on-demand TLS](#custom-domains-and-on-demand-tls).

Caddy on the same host (automatic HTTPS; it appends the client address to `X-Forwarded-For`):

```text
cal.example.com {
  reverse_proxy 127.0.0.1:3000
}
```

## Resource footprint

| Size | Users | web | worker | Postgres |
|---|---|---|---|---|
| Personal / family | 1-10 | 1 container, 512 MB RAM, 0.5 vCPU (`WORKER_MODE=inline` ok) | - | 256 MB, 1 GB disk |
| Small team | 10-200 | 1 GB RAM, 1 vCPU | 256 MB | 1 GB RAM, 5 GB disk |
| Organization | 200-2,000 | 2+ replicas, 1 GB each (shared `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, `deploymentId`) | 2 replicas | 4 GB RAM, managed Postgres |

Targets for CI to enforce: image under 250 MB compressed, cold start under 5 s, idle web RSS
under 250 MB. Building the image must not require more than 4 GB of Node heap (Cal.com needed 12 GB).

Multiple web replicas: Next.js's default in-memory cache is per instance; we do not rely on
the Next.js data cache for correctness (busy cache and rate limits live in Postgres), so no
shared cache handler is required.

## Health checks

ADM-004 and NFR-010:

- `GET /api/health/live`: liveness, no dependencies. `200 { status: "ok", version }`.
- `GET /api/health/ready` (alias `GET /api/health`): readiness. `SELECT 1` against Postgres and a
  check that the pg-boss schema is installed. `200 { status: "ok", checks: { database, jobQueue,
  worker } }` or `503` with the failing check. Error details are reduced to the error class name
  so connection strings never leak. `checks.worker` is reported but **never fails readiness**:
  `docker-compose.yml` starts the worker only once the app is ready, so a worker that has not
  started yet must not hold the app back.
- **Worker heartbeat.** Every worker process (and the web process with `WORKER_MODE=inline`)
  writes a row to `worker_heartbeat` when it starts and every 30 s, keyed by its host name (the
  container id under Docker). A worker whose last beat is older than 2 minutes is `stale`; none at
  all is `missing`. Rows of workers silent for a day are removed.
- `GET /api/health/worker`: `200 { status: "ok", worker: { state: "ok", lastBeatAt, workers } }`
  while at least one worker beat in the last 2 minutes, else `503` with `state` `stale` or
  `missing`. **Point your uptime monitor here as well as at `/api/health`**: if the worker dies,
  emails, reminders and webhooks stop while the web pages keep working.
- `node worker.js --health`: the worker container's healthcheck (`docker-compose.yml`). Exits 0
  when this container's worker beat in the last 2 minutes, 1 otherwise, and prints the result.
- The image's Docker `HEALTHCHECK` uses `/api/health/live` (the web process); the compose file
  replaces it with `node worker.js --health` for the worker. `docker compose ps` then shows an
  unhealthy worker; Docker does not restart unhealthy containers by itself, so alert on it.
- Optional Prometheus metrics at `/api/metrics` protected by `METRICS_TOKEN`.
- A scripted end-to-end check of a running instance (sign in, book, cancel): see
  [live check](../04-development/live-check.md).

Planned:

- `migrations`: last applied migration matches the bundled journal.
