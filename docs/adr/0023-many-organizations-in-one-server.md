# ADR-0023: Many organizations in one server

One MeetPad server can hold many organizations. Every tenant table carries an `organization_id`, and
PostgreSQL row-level security (RLS) shows a connection only the rows of its own organization. Foreign
keys between tenant tables include the organization, so a row can't point into another organization.
A self-hosted server keeps exactly one organization, from the same code. The first stage adds the
foundation only: the schema, the tenant context and the tests. The app does not change behaviour.

Last updated: 2026-12-10 (Stage 4)

- **Status:** Accepted
- **Date:** 2026-12-09
- **Deciders:** MeetPad maintainers
- **Supersedes:** the row "Several organizations per server, sub-teams, custom roles" of
  [ADR-0019](./0019-organization-model.md), for several organizations per server only. Sub-teams and
  custom roles stay out of scope, and the rest of ADR-0019 stands.
- **Related:** [ADR-0002](./0002-postgres-drizzle.md), [ADR-0003](./0003-self-host-first-single-app.md),
  [ADR-0005](./0005-jobs-pg-boss-no-redis.md), [ADR-0007](./0007-instance-settings-in-db.md),
  [ADR-0016](./0016-payments-adapter.md), [ADR-0019](./0019-organization-model.md),
  [ADR-0020](./0020-saml-single-sign-on.md), [ADR-0021](./0021-delegation-credentials.md),
  [data model](../03-architecture/data-model.md), [self-hosting](../03-architecture/self-hosting.md)

## Context

Today one MeetPad server is one organization (ADR-0003, ADR-0019). Settings, branding and payment
keys are singletons (ADR-0007, ADR-0016). Usernames, emails and team slugs are unique across the
server. No table has an organization column.

A hosted service wants to run one shared server for many businesses. Each business is an
organization. Running one server per business multiplies upgrades, job workers, connection pools
and backups by the number of businesses.

Self-hosters must keep what they have: one server, one organization, no new setup steps. The same
code has to serve both.

The forces:

- **Isolation must not depend on every query.** The code has about 600 `.from(` calls, about 190
  writes and a dozen files of raw SQL. A filter forgotten in any one of them would show one
  business's data to another.
- **Foreign key checks do not apply RLS.** Without more, a row in one organization could reference a
  row of another by id.
- **Superusers and table owners bypass RLS.** The documented deployments (docker-compose, Coolify)
  connect as `POSTGRES_USER`, which is a superuser.
- **Some work is about the whole server on purpose**: the maintenance cron, migrations, health and
  metrics, creating an organization.

## Decision

We isolate organizations with **an `organization_id` column on every tenant table, row-level security,
and composite foreign keys**. The work comes in stages. Stage 1 lays the foundation and changes no
behaviour.

### What Stage 1 adds

1. **`organization`**, a server-wide table: `id`, `name`, `slug` (unique), `created_at`. The migration
   inserts the row `default`.
2. **The column.** Every other table in `public` is a tenant table. It gets
   `organization_id text not null` with the default
   `COALESCE(NULLIF(current_setting('app.organization_id', true), ''), 'default')`, a foreign key to
   `organization` with `ON DELETE CASCADE`, and a unique key `(organization_id, id)` when it has an
   `id` column. Inserts need no code change: the default fills the column.
3. **The policy.** Every tenant table has RLS enabled and one policy, `tenant_isolation`, with
   `USING` and `WITH CHECK` both `organization_id = current_setting('app.organization_id', true)`.
   An unset setting matches no row and allows no insert.
4. **`organization` has its own policy**, `organization_isolation` (`id` equals the current setting).
   Every tenant table cascades from it, and a cascade runs past RLS, so a role under RLS must not be
   able to delete or even see another organization.
5. **Composite foreign keys.** Every foreign key between tenant tables becomes
   `(organization_id, x) → parent(organization_id, id)`. This includes self-references such as
   `event_type.parent_id`. A reference with `ON DELETE SET NULL` uses PostgreSQL 15's
   `SET NULL (column)` form, so only the reference is cleared and `organization_id` is never nulled.
   The migration stops with a clear message on PostgreSQL older than 15. MeetPad documents
   PostgreSQL 16 (ADR-0002).
6. **Server-wide tables** have no organization and no RLS. They are on an allow-list:
   - `organization`;
   - `worker_heartbeat` (one row per worker process);
   - `captcha_solution` (a replay guard for solved challenges);
   - `sms_opt_out`: a STOP sent to the shared sender number covers every message from that number,
     whichever organization sent it.

   pg-boss keeps its own schema, outside `public`.
7. **`sso_provider.organization_id` is renamed** to `sso_organization_id`. The `@better-auth/sso`
   plugin created that column and MeetPad never used it. The plugin's field is mapped to the new name,
   so `organization_id` means the tenant on every table.
8. **Singletons get the column and RLS now.** `instance_settings` and `payment_settings` (`id = 1`)
   and `instance_asset` (keyed by kind) stay singletons in Stage 1. They become per organization in
   Stage 3.
9. **Uniqueness stays as it is.** Email, username, team slug, the blocklist, SSO domains, delegation
   domains and instance invitations stay unique across the server in Stage 1. Per-organization keys
   come in Stage 2, together with the identity decision below.
10. **`db/tenant.ts`.** `runAsTenant(orgId, fn)` sets the organization in an `AsyncLocalStorage` and
    awaits `fn` inside it. Drizzle query builders are lazy thenables: returned unawaited, they would
    run after the context ended, with no organization. `TenantPool` is a `pg.Pool` subclass that runs
    `set_config('app.organization_id', <org or ''>, false)` on every checkout, so a reused connection
    never keeps an earlier caller's organization. The app does not use either yet.
11. **Tests.**
    - A catalog test reads the system catalog. It fails when a table in `public` is neither on the
      allow-list nor a full tenant table (column, foreign key to `organization`, RLS enabled,
      `tenant_isolation` policy). It also fails when a foreign key between tenant tables does not
      include `organization_id`. A new table can't skip isolation.
    - A cross-read test is generated from the catalog. It seeds rows of organization B in every tenant
      table. Then, as a `NOSUPERUSER NOBYPASSRLS` role through `TenantPool` in organization A, it
      proves A can't read, update, delete or insert B's rows.
    - An isolation test of the public lookups (username, team slug, booking uid), unset context,
      pooled connections and a cross-organization reference.

### Two database roles

- **Owner role.** Owns the tables, runs migrations and system jobs. RLS does not apply to it: a table
  owner and a superuser bypass RLS.
- **App role.** `LOGIN NOSUPERUSER NOBYPASSRLS`, not the owner of any table. It has SELECT, INSERT,
  UPDATE and DELETE on the tables, and only SELECT on `organization`.

In Stage 1 the app keeps connecting as the owner role (today's compose and Coolify setups use
`POSTGRES_USER`). Every row is in `default`, and the owner bypasses RLS, so a single-organization
server behaves exactly as before.

Stage 2 adds `DATABASE_OWNER_URL` for migrations and system work, and points `DATABASE_URL` at the app
role. It also adds a startup check: a server set up for many organizations refuses to serve when the
app role bypasses RLS or owns tables. A self-hosted server may keep one owner URL and stays one
organization.

When a server takes a second organization, the `'default'` fallback is dropped from the column
default. A write with no organization then fails on `NOT NULL` instead of landing in `default`.

### What Stage 1 does not change

- No request, page, API route or job sets an organization. Nothing reads the host.
- The app, the worker and the CLI connect as before. Every query and every enqueue is unchanged.
- Settings, branding, payment keys, SSO, delegation and the SMTP sender stay one per server.
- Unique keys stay server-wide.
- No new environment variable is required.

One upgrade note: a deployment that already runs migrations as one role and the app as a different,
non-owner role sees no rows after this release, until it sets an organization. The documented
deployments use one owner role and are not affected.

### Paths that are cross-tenant on purpose

These paths run with no organization today, or look rows up across the whole database. Under the
owner role they keep working. Under the app role with no organization they see nothing. Each one gets
its organization in Stage 2 (or later) as follows.

**pg-boss jobs.** Every enqueue goes through `enqueueWith` (`lib/jobs/enqueue.ts`). Stage 2 adds
`organizationId` there, from the current tenant, and the worker wraps each handler in
`runAsTenant(payload.organizationId, …)` in `jobs/register.ts`. A job a handler enqueues inherits the
organization from that context. Per queue:

| Queue | Payload today | Stage 2 note |
|---|---|---|
| `email.send` | recipient, reply-to, sender name, sealed props | The recipient's language is looked up by email across all accounts; inside the tenant it is one organization's. Branding and the default language read the settings singleton, which becomes per organization in Stage 3. |
| `booking.process` | `bookingId` and event details | By id; works inside the tenant. |
| `webhook.deliver` | `deliveryId` | By id. |
| `workflow.run` | `workflowId`, `bookingId` or `responseId` | By id. |
| `sms.send` | number, sealed body | The opt-out check stays server-wide on purpose. The daily caps use `rate_limit` keys (`sms:to:…`, `sms:instance`); the key must include the organization, with a global cap kept as well. |
| `booking.started`, `booking.ended` | `bookingId`, expected time | By id. |
| `form.no-booking` | `responseId` | By id. |
| `delegation.provision` | `delegationId` or `userId` | Matches people to delegations by email domain across the whole database. Inside the tenant it is one organization's people and delegations. Delegation domains become unique per organization with Stage 2's keys. |
| `payment.expire`, `payment.refund`, `payment.tell` and their dead letters | `paymentId` | By id. The payment keys are the settings singleton until Stage 3. |
| `maintenance.prune-auth` | none (cron) | See below. |

Job ids built by `stableJobId` come from random row ids, so they don't collide across organizations.
pg-boss installs and migrates its own schema when it starts, and both the web process and the worker
create their queues at start (`lib/jobs/boss.ts`). So pg-boss starts with the owner role. The app
role needs rights on pg-boss's tables to enqueue inside its own transaction.

**The maintenance cron** (`jobs/maintenance.ts`, every 15 minutes) prunes expired rows by time:
login attempts, slot holds, the busy cache, captcha solutions, booker email codes, idempotency keys,
app requests and rate-limit rows. It also clears sealed manage tokens of old bookings and refund
notices of old payments. It reads no tenant data out. It runs on the owner pool across all
organizations on purpose.

**Provisioning.** A platform API creates an organization on the owner pool, then works as that
organization (`runAsTenant`) to seed its settings and invite its first admin. A CLI command does the
same for operators.

**The first-admin rule.** `promoteIfNoAdmin` (`lib/auth/admin.ts`) and `decideSignup` make the first
account the admin. Inside a tenant they count one organization's accounts. On a shared server the
rule is off: the first admin comes from the provisioning invitation. The advisory lock key
`meetpad:first-admin` (and `meetpad:sso-domains`) gains the organization.

**The CLI** (`cli.ts`). `migrate` runs on the owner URL. `create-admin`, `reset-two-factor` and
`rotate-keys` find rows by email or walk every sealed column. The first two take an organization.
`rotate-keys` runs on the owner pool across all organizations, since the key is server-wide.

**Startup.** `lib/bootstrap.ts` runs migrations when `MIGRATE_ON_START` is set, on the app's pool. In
Stage 2 that uses the owner URL. The inline worker (`WORKER_MODE=inline`) starts as in the worker
process.

**The identity provider's accounts hook** (`app/api/soluma/v1/users/[action]/route.ts`) turns
accounts off or on by OIDC subject across the whole database. It moves under the platform API: the
caller names the organization, and the lookup runs as that organization.

**Health and metrics.** `/api/health/*` reads only server-wide state. `/api/metrics` counts bookings,
failed calendar syncs and invalid credentials across the server. It runs on the owner pool.

**Inbound webhooks with no host.** The Stripe webhook (`/api/payments/stripe/webhook`) finds the
payment by the provider's id. It moves to a path per organization in Stage 3, so the right secret
checks the signature before any lookup. An inbound SMS STOP writes the server-wide opt-out and needs
no organization.

**Work after the response.** `after()` callbacks in `lib/auth/server.ts` (calendar connection after
an OIDC sign-in, the delegation check after an account change) run after the response is sent. They
must keep the request's organization.

### What later stages decide

- **Stage 2, request to organization.** The host names the organization (`organization_domain`). Jobs
  carry their organization. Caches and the auth instance are keyed by organization. API apps resolve
  to their organization. **Identity is an open point that Stage 2 decides**: an account per
  organization (the same email in two organizations is two accounts) or one global account with a
  profile in each organization. Per-organization unique keys (email, username, team slug, blocklist,
  SSO domains, delegation domains, instance invitations, rate-limit keys) come with that decision.
- **Stage 3, settings per organization.** `instance_settings`, `payment_settings` and
  `instance_asset` become per organization, with the Stripe webhook path, links built from the
  organization's host, and the sign-up mode, captcha and embed allow-list as settings.
- **Stage 4, SSO and email per organization.** OIDC providers as rows, SAML and delegation per
  organization, the email sender name per organization, and SMS caps per organization.
- **Later.** Creating and suspending organizations through a platform API, and custom domains.

### Stage 2: request to organization (0.29)

Decided and built:

- **An account per organization.** The same email in two organizations is two accounts, with their
  own passwords, sessions and settings. Email, username, team slug, blocklist entries, SSO provider
  ids, delegation domains, instance invitations and rate-limit keys are unique per organization.
- **A host per organization.** The server-wide `organization_domain` table maps a host (lower case,
  no port) to its organization; one host per organization is its primary one. Custom domains count
  once `verified_at` is set. The app role reads it and cannot write it.
- **`MULTI_TENANT`**, off by default. Off, every request and every connection is `default` and the
  table is ignored: a self-hosted server changes nothing. On, `proxy.ts` resolves the request's
  host, answers 404 to an unknown one, and passes the organization to the app in a request header
  it always sets itself (a client's copy is dropped). The proxy runs on every path but static
  files. `/api/health/*` and `/api/metrics` answer on any host and belong to no organization.
- **The pool reads the header.** `TenantPool` stamps each checkout with `runAsTenant`'s
  organization, else the request header (`headers()`), else none, so a request's queries see only
  its organization without each call site passing it.
- **One Better Auth instance per organization**, with the organization's primary origin as its base
  URL (emailed links and callbacks point at its own host) and its other hosts as trusted origins.
  Cookies stay host-only. `after()` work keeps the request's organization.
- **Jobs** carry `organizationId`, added after the payload is validated. Queueing without an
  organization fails on a multi-tenant server. The worker runs each job inside `runAsTenant` of its
  organization; a job without one (queued by 0.28) runs as `default`. pg-boss, the heartbeat and the
  maintenance job connect as the owner (`DATABASE_OWNER_URL`); jobs run on the app role.
- **Caches** (settings, public booking pages, busy times) and the API's rate buckets are keyed by
  organization.
- **The singletons** `instance_settings`, `payment_settings` and `instance_asset` have keys of
  `(organization_id, …)`, so each organization can write its own row. Reading them per
  organization in the admin screens and the rest of Stage 3 is unchanged.
- **API apps** are looked up under row-level security on the request's host: a secret of one
  organization is unknown (401) on another's host. Resolving an app with no host (a shared API
  host) is the platform API's.
- **Roles.** `DATABASE_URL` is the app role, `DATABASE_OWNER_URL` the owner. With `MULTI_TENANT` on,
  the server refuses to start when `DATABASE_URL` is a superuser, has `BYPASSRLS` or owns tables.
  `cli grant-app-role`, `create-organization` and `add-domain` set a server up.

Left for later stages:

- **Stage 3:** done in 0.30, below.
- **Stage 4:** OIDC providers as rows, SAML and delegation domains per organization, the sender name
  and SMS caps per organization. `sms_opt_out` stays server-wide.
- **Stage 5:** the platform API: creating and suspending organizations, apps called with no host
  (built in 0.32, below).
- **Stage 6 (Soluma's server):** switching to the app role and adding domain rows. Jobs queued
  before the switch carry no organization and run as `default`.

### Stage 3: settings, links and payments per organization (0.30)

Decided and built:

- **Settings per organization.** `instance_settings` is renamed `organization_settings`, keyed by
  `organization_id` alone (migration 0040). `payment_settings` is keyed the same way, and
  `instance_asset` by `(organization_id, kind)`. Readers and the settings screens use the current
  organization's row; the upgrade keeps the one row as `default`'s.
- **Environment variables become defaults.** `SIGNUP_MODE`, `CAPTCHA`, `EMBED_ALLOWED_ORIGINS` and
  `OIDC_ONLY` are columns of `organization_settings`; null means the variable decides, so a server
  that set them behaves as before and a new organization starts from them. Settings > Access edits
  them ("Server default" keeps null). OIDC-only lapses when no provider is configured. The proxy reads
  the embed list per organization (cached 15 s) for `?embed=1` pages only.
- **Links outside a request** (jobs' emails, reminders, cancel and reschedule links, invitations,
  ICS) are built from the organization's primary host, and `APP_URL` with `MULTI_TENANT` off.
  Outgoing webhook payloads carry no MeetPad links. ICS `UID`s keep one server-wide domain
  (`ICAL_UID_DOMAIN`, default the host of `APP_URL`), so events already in calendars keep matching.
  `APP_URL` stays for the OAuth calendar callbacks, SAML and SMS inbound until Stage 4; a unit test
  (`lib/app-url.test.ts`) holds the list of places allowed to read it.
- **Payments.** Each organization saves its own Stripe keys. `STRIPE_SECRET_KEY` and
  `STRIPE_WEBHOOK_SECRET` belong to `default`. Stripe calls
  `/api/payments/stripe/webhook/{organization}`: the route runs as that organization and checks the
  signature with its secret before any lookup; an unknown organization and one without payments
  answer the same 404. The old path serves `default` for one release.
- **Sealed values carry their organization** in the associated data, so a value copied into another
  organization's row doesn't open. Values sealed before 0.30 still open (a second try with the old
  associated data) and count as stale: `cli rotate-keys` seals them again, bound.
- **Rate limits** on public endpoints count per organization, and a server-wide table
  (`ip_rate_limit`, a hash of the address) counts one address across organizations at four times
  one organization's allowance.
- **Caches** drop only the saving organization's entries.

Left for later stages:

- **Stage 4:** done in 0.31, below. It was: OIDC providers as rows, SAML and delegation domains per organization, the shared
  OAuth callback for calendar connections (it still uses `APP_URL`, and must open the state with the
  organization that sealed it, not the callback host's), the sender name and SMS caps per
  organization. `sms_opt_out` stays server-wide.
- **Open:** an operator can't yet lock a setting (captcha on) against an organization's
  administrator; the environment value is only a default. Stage 4 adds the lock for OIDC-only.
- **0.31 (moved to Stage 6, see Stage 4):** the old Stripe webhook path goes. The second try for values sealed without their
  organization stays until a release binds every value at start-up; `cli rotate-keys` binds them
  on demand (it needs no previous key for that).
- **Stage 5:** the platform API: creating and suspending organizations, apps called with no host.
- **Stage 6 (Soluma's server):** switching to the app role and adding domain rows.

### Stage 4: sign-in, calendars and email per organization (0.31)

Decided and built:

- **An identity provider per organization.** `oidc_provider` (migration 0041) holds one row per
  organization: issuer, client id, the client secret sealed with the organization's cipher, label,
  scopes, `required_org_claim` and `oidc_only`. Each organization's Better Auth instance is built
  from its own row (cached 30 s per organization; a changed row gets a new instance). The operator
  sets it with `cli set-oidc-provider` (the secret comes from an environment variable, never the
  command line) and removes it with `cli remove-oidc-provider`. There is no admin screen: the
  identity provider is the operator's, as `OIDC_*` was.
- **`OIDC_*` stays `default`'s.** The variables are not copied into a row: `default` without a row
  signs in through them, as before, and a row replaces them. Any other organization has only its
  row. So a self-hosted server and Soluma's server with one organization change nothing, no secret
  is written at start-up, and nothing has to be kept in step with the environment.
  `OIDC_CALDAV_URL` (calendars through the sign-in, INT-017) stays with the variables.
- **The organization claim.** Several organizations of one Zitadel instance sign in through the same
  issuer, so a token the issuer signed is not enough: it must be for the right organization. With
  `required_org_claim` set, MeetPad asks for the scope `urn:zitadel:iam:user:resourceowner`, which
  adds the claim `urn:zitadel:iam:user:resourceowner:id` (the ID of the person's own Zitadel
  organization) to the ID token and to userinfo, and refuses a sign-in whose claim is missing or
  different before any account is looked up or created
  (`/login?error=organization_mismatch`). It also asks for `urn:zitadel:iam:org:id:{id}`, so
  Zitadel's login itself turns away people of other organizations. The claim check is what
  decides: a client can leave a scope out. Checked against Zitadel v4.20 (both token shapes, with
  and without user info in the ID token) and Zitadel's docs:
  [scopes](https://zitadel.com/docs/apis/openidoauth/scopes),
  [claims](https://zitadel.com/docs/apis/openidoauth/claims).
- **`oidc_only` on the row is the operator's lock.** True, the organization signs in through the
  provider only, whatever its administrator chooses under Settings > Access; false, the
  administrator's choice (or `OIDC_ONLY`) decides, as in Stage 3. This closes the open point of
  Stage 3 for this setting.
- **SAML per organization.** Providers, their domains and the accounts linked to them were already
  per organization (Stage 2 keys, row-level security). The service provider's entity ID, ACS and
  metadata URLs are now on the organization's primary host. The advisory lock that serializes
  domain changes includes the organization, so two organizations' administrators never wait on each
  other, and two organizations may claim the same domain (each for its own people).
- **The SSO plugin's own organization column** (`sso_organization_id`) stays, always empty, with a
  check constraint. Better Auth's SSO plugin would use it to hand sign-ins to its organization
  plugin, which MeetPad doesn't use: a provider's organization is the organization of its row.
  Dropping the column would break the plugin's schema; using it would give a second, weaker notion
  of organization. The migration empties any value an older plugin left.
- **Delegation per organization.** Delegations, their domains and the people they connect were
  already per organization; two organizations may delegate the same domain, each for its own
  people. Covered by tests with two organizations.
- **Calendar connections (OAuth).** Google, Microsoft and Zoom keep one redirect URI per server,
  `APP_URL/api/integrations/{provider}/callback`. The `state` sent to the provider is
  `{organization}.{sealed}`, sealed with that organization's cipher and carrying the origin the
  person started on. The callback answers on any host: it opens the state with the cipher of the
  organization it names (so a changed prefix doesn't open), and when the request arrived on
  another host it sends the browser on to the same path on the starting origin, which must be one
  of that organization's hosts. There the existing checks run as that organization: its session,
  the sealed cookie and PKCE verifier set at the start. The browser stays bound by its cookie and
  session; nothing about the flow is stored in the database.
- **Email.** On a server with several organizations, email goes out as
  `"{organization name} via {app}" <SMTP_FROM's address>` ({app} is `SMTP_FROM`'s display name, else
  MeetPad), and a workflow's own sender name becomes `"{name} via {app}"`, so no organization sends
  as a bare name it chose. An organization whose name is `SMTP_FROM`'s own brand (the same name or
  its first whole words, e.g. "Soluma" and "Soluma Meet") sends as `SMTP_FROM` itself (0.33.1), so
  the operator's own organization keeps the plain sender. Branding comes from the organization's settings (Stage 3). An operator
  can give an organization its own SMTP server (`smtp_override`, sealed, `cli set-smtp` /
  `remove-smtp`); its transport is built once per organization and rebuilt when the row changes,
  and a value that doesn't open fails the job rather than sending through the shared server. With
  one organization, From and the transport are exactly as before.
- **SMS caps.** `SMS_PER_NUMBER_DAILY` and `SMS_DAILY_LIMIT` count per organization (Stage 2 keys).
  On top, a server-wide counter per number (a hash, never the number) at `SMS_PER_NUMBER_DAILY`, and
  an optional `SMS_SERVER_DAILY_LIMIT` for all organizations together, keep many organizations from
  multiplying what the shared SMS account sends. The organization's daily cap is a function, so a
  plan's limit can replace the variable. With one organization the server-wide counter never stops
  a message sooner.
- **`cli rotate-keys`** also seals the identity provider secrets and SMTP settings again.

Left for later stages:

- **The old Stripe webhook path** (`/api/payments/stripe/webhook` without an organization) stays:
  removing it is a change a running server must prepare for (its Stripe endpoint), so it waits for
  the release that switches Soluma's server (Stage 6).
- **Stage 5:** the platform API, and per-plan limits fed into the SMS seam.
- **Stage 6 (Soluma's server):** switching to the app role, domain rows, and an `oidc_provider` row
  with `required_org_claim` for each organization.

### Stage 5: the platform API and plan limits (0.32)

Decided and built:

- **A platform API for a control plane.** `/api/platform/v1/organizations` creates, lists, reads and
  updates organizations, and `/organizations/{id}/usage` reads seats and bookings for a period
  ([docs/api/platform.md](../api/platform.md)). It is on only with `MULTI_TENANT=true` and
  `PLATFORM_API_TOKEN` set (a bearer token, compared in constant time); otherwise every path is a
  404. It answers only on a host no organization has (the server's own name or address), never on an
  organization's host, so a tenant's visitors can't reach it. The CLI does the same on the owner's
  connection: `create-organization --admin-email`, `update-organization`, `organization-usage`,
  `add-domain --custom`.
- **A new organization starts invite-only, and its first admin is invited by email.** Creating one
  writes the organization, its primary host (`{slug}.PLATFORM_BASE_DOMAIN` unless a host is given),
  an `organization_settings` row with `signup_mode = invite_only`, and an admin invitation, and
  emails the invitation from the organization's host, in one transaction with the queued email. The
  invited person signs in with an email link on that host and gets the admin role. Public sign-up
  creates accounts inside the host's organization, never an organization.
- **"The first account becomes admin" is off with `MULTI_TENANT`.** On a shared server an
  organization's first account is whoever the platform invited; anyone else who signs up first
  (when the organization's sign-up is open) is a plain user. A server with one organization keeps
  the rule, so a fresh self-hosted install still bootstraps its admin.
- **Limits come from the control plane's plan, through one seam** (`lib/entitlements.ts`). The
  organization row carries `plan` (a label MeetPad doesn't interpret), `seat_limit`,
  `sms_daily_limit` and `custom_domains`, written only through the platform API or the CLI. Three
  checks read them: seats (an account that isn't disabled takes one; checked when an account is
  created, by any path, and when one is enabled again), the organization's daily SMS (the lower of
  the plan's and the server's `SMS_DAILY_LIMIT`), and custom domains (a host outside the server's
  base domain). Null means no limit. With `MULTI_TENANT` off the seam reads nothing and returns no
  limits, whatever the row says.
- **Status: `active`, `suspended` or `cancelled`.** An organization that isn't active keeps all its
  data. Its pages show "Not available" with status 403 (an internal page the proxy rewrites to; its
  path can't be a username; the proxy's rewrite sets the status, so the page renders the notice
  whole in the first answer, which a thrown `forbidden()` would empty. 403,
  not 503: the platform refuses the organization while the server is fine, and a suspension has no
  end to put in Retry-After), its API and sign-in answer 403 `ORGANIZATION_SUSPENDED`, and a session can't be
  created (checked again in the auth hook, since the proxy caches the status for 15 s). Its jobs
  are dropped, except the ones that settle what happened before: email, booking processing,
  payments and refunds, and platform events. Making it active again restores everything.
- **Platform events.** With `PLATFORM_EVENTS_URL` set, MeetPad POSTs `organization.created`,
  `organization.suspended` and `organization.seats_changed` (checked every 15 minutes) to the
  control plane, signed like webhooks with `PLATFORM_EVENTS_SECRET`, through the job queue with
  retries. Events are queued in the same transaction as the change.
- **Migration 0042** adds the columns with defaults (`active`, no plan, no limits); a server
  upgrades with no manual step and behaves as before.

Left for later:

- A seat check and an account creation can race, so two sign-ups at the last seat may both land.
  The control plane sees the count in `organization.seats_changed`.
- An invited first admin who signs up with a password or through the server's OIDC provider
  instead of the email link doesn't get the invitation's role (it is honoured only on accounts
  made by the email link, so nobody can claim it first); `cli create-admin` fixes that.
- The identity provider's accounts hook can't turn an account on past the plan's seats either
  (`SEAT_LIMIT`, 409).
- Deleting an organization (its audit rows are append-only) is not part of the API.

### Stage 7: custom domains (0.33)

Decided and built:

- **An organization's administrator adds its own domains** under Settings > General > Domains:
  add, list, verify, make primary and remove. `organization_domain` is server-wide and the app
  role may only read it, so the screen's actions write it on the owner's connection, always for
  the organization of the request's host, and record each change in that organization's audit log
  (`domain.added`, `domain.verified`, `domain.unverified`, `domain.primary_changed`,
  `domain.removed`). Operators have `cli add-domain --custom` and `cli verify-domain`.
- **Proof by a TXT record.** Adding a domain gives it a random token (`mp-` and 32 hex digits). The
  administrator publishes `_meetpad-challenge.{host}` TXT `{token}` and a CNAME from the host to
  the organization's subdomain (`{slug}.PLATFORM_BASE_DOMAIN`). A lookup that finds the token sets
  `verified_at`, and from then on the host serves the organization (Stage 2's host resolution
  already served only verified custom domains). Lookups use a resolver only: the system's, or
  `DOMAIN_DNS_SERVERS`. No DNS provider's API and no outside service such as Cloudflare for SaaS.
  The CNAME is the administrator's business; MeetPad doesn't check it, since a domain may as well
  point at the server with A records or through another proxy.
- **The re-check job and its grace period.** Every hour (`domains.recheck`, on the owner's
  connection) each custom domain's record is looked up again. A verified domain whose record is
  gone (no record, or none with the token) keeps serving for **72 hours** from the first lookup
  that missed it, then loses its verification; if it was the primary, the organization's
  subdomain becomes primary again. 72 hours covers a DNS provider move or a zone edit gone wrong
  over a weekend, while a domain that changed hands stops serving its old organization within
  about three days. A failed lookup (timeout, server failure) never counts. A domain waiting for
  verification is verified by the job once its record shows, for 7 days after it was added, so the
  administrator needn't come back.
- **Plans (Stage 5's seam).** `entitlementsFor().customDomains` is checked when a domain is
  added, verified or made primary. A platform `PATCH` that sets `customDomains: false` takes every
  verified custom domain of the organization back in the same transaction, and the job does the
  same for a plan changed any other way. The rows stay, so a plan that allows custom domains again
  needs only a new verification. At most 10 custom domains per organization.
- **Squatting.** A host is one organization's (the table's primary key). An organization that
  adds a domain and never verifies it (or whose domain lost its verification) holds it for 7 days
  from then (`pending_since`); after that another organization that
  adds it takes the claim (the first one's audit log records `domain.removed`,
  `claimed_elsewhere`). A verified domain is never taken. The server's own names (APP_URL's host,
  `PLATFORM_BASE_DOMAIN` and anything under it) can't be added.
- **The on-demand TLS check.** `GET /api/platform/v1/domains/allowed?domain=` answers 200 for a
  host the domain directory resolves (a subdomain, or a verified custom domain) of an organization
  that is active, and 404 otherwise. It has no token (Caddy's `ask` can't send one), it answers only
  on a host no organization has, like the rest of the platform API, it reads the per-process
  directory cache (a minute for a known host, 5 s for an unknown one), and it allows 300 questions
  a minute per client address. Since it answers for subdomains too, the proxy can get those on
  demand as well, and a wildcard certificate (which would need a DNS provider's API) isn't needed.
  `deploy/caddy/Caddyfile` is the tested Caddy setup.
- **Links follow the primary; sign-in stays on the subdomain.** A verified custom domain may be
  made primary, and then booking pages' links, emails, calendar files, embed snippets and API
  answers use it (`organizationAppUrl`, Stage 3, unchanged). Better Auth's base URL, the SAML
  service provider's entity ID and ACS, and OIDC callbacks use the organization's **sign-in host**
  instead: its primary when that is a subdomain, else its first subdomain
  (`organizationSignInUrl`). On a custom domain, `/login`, `/signup`, password resets, two-factor,
  invitations and every signed-in page redirect (307) to the same path on the sign-in host. So
  identity providers and calendar OAuth apps keep the addresses they were registered with when an
  administrator adds or picks a custom domain, sessions live on one host, and a custom domain
  serves the public side: booking, team and form pages, booking management links, embeds and
  their APIs. The calendar OAuth callback (Stage 4) still lands on APP_URL and sends the browser on
  to the host the person started on, which is the sign-in host.
- **Caches.** A change made on the screen clears the domain directory of the process that made it;
  other processes see it within a minute (the directory's TTL). The job clears the worker's.
- **Migration 0043** adds five nullable columns to `organization_domain`
  (`verification_token`, `checked_at`, `check_result`, `failing_since`, `pending_since`). Hosts that exist keep
  serving; a custom domain verified by hand before 0.33 has no token, and the job leaves it alone.
- **A server with one organization** shows no Domains section, runs no checks (the job and the
  endpoint are off without `MULTI_TENANT`) and builds every link from APP_URL, as before.

Left for later:

- A proxy without on-demand certificates (or without a check like `ask`) can't serve custom
  domains; such a server keeps custom domains off in its plans.
- A custom domain serves the organization's public pages only. An organization that wants its
  whole app (sign-in included) on its own domain would need its identity providers registered for
  that domain; that is not offered.
- No check that the CNAME (or A records) point at the server: a verified domain that points
  elsewhere just doesn't reach MeetPad, and the proxy gets no certificate for it.

### Note, 0.34: offers, a base domain each

Soluma runs one shared MeetPad server for two offers (Cameron, 2026-12-10): hosted MeetPad
customers, each one organization with its own sign-in, on `{slug}.meetpad.app`, and Soluma Cloud
businesses, signed in through Soluma and used through the Meet plugin, on `{slug}.meet.soluma.io`.
One `PLATFORM_BASE_DOMAIN` could not say that, so:

- **An organization has an `offer`** (`organization.offer`, migration `0044_organization_offer`),
  set by the platform API and the CLI. `PLATFORM_BASE_DOMAINS` maps each offer to its base domain,
  `PLATFORM_DEFAULT_OFFER` names the offer of an organization created without one (and of those
  with none, from before 0.34), and `PLATFORM_SENDERS` may give an offer its own sender on the
  shared SMTP server. `PLATFORM_BASE_DOMAIN` alone still means one base domain and no offers; both
  together stop the server at startup. All of it is checked when the server starts
  (`lib/tenant/offers.ts`, `lib/env.ts`).
- **The offer names the host a new organization gets; it never moves hosts.** Hosts stay rows of
  `organization_domain`, and everything that names an organization's address (links in mail and
  calendar files, embeds, sign-in, the ask endpoint) already reads them, not a base domain. So a
  new offer changes an organization's sender and the base domain shown for it; serving it on the
  new base domain is an explicit `add-domain ... --primary`. The one thing that picks among an
  organization's subdomains by base domain is the CNAME target shown for its custom domains (its
  subdomain under its own offer's base domain, else its first).
- **A slug stays one organization's on the whole server**, whatever its offer: `organization.slug`
  is unique and the id is the slug at creation, so `acme.meetpad.app` and `acme.meet.soluma.io`
  can never be two organizations.
- **Hosts at or under any base domain are the server's own**: no organization can claim one as a
  custom domain.

## Consequences

### Positive

- The database enforces isolation. Code that forgets the organization reads nothing and can't write
  into another organization.
- Services, queries and the about 190 write sites need no change to be scoped.
- The catalog and cross-read tests cover every table, including ones added later.
- A self-hosted server runs the same code with one organization and no new setup.
- One migration path, one job queue and one connection pool serve every organization.

### Negative

- Every tenant table gains a column, a foreign key, a unique key and a policy. Foreign keys get wider.
- `TenantPool` costs one extra round trip per connection checkout.
- A superuser or owner connection silently bypasses isolation. The app must never use one on a shared
  server, which the Stage 2 startup check enforces.
- PostgreSQL 15 or later is required.
- A unique-key error on a server-wide key (a primary key id, `booking.uid`) shows that the value exists
  in some organization. Ids stay random, never sequential.
- `INSERT … ON CONFLICT DO UPDATE` raises an error when the conflicting row belongs to another
  organization. Upserts on keys that are still server-wide (`rate_limit.key`, the settings singletons
  with `id = 1`, `instance_asset.kind`) must move to per-organization keys before a second
  organization writes them.
- `audit_event` is append-only through a statement trigger that raises on `DELETE`
  (`db/migrations/0033_admin_security.sql`). Its cascade from `organization` fires that trigger, so
  deleting an organization needs a deliberate path for its audit rows.
- `SECURITY DEFINER` functions and triggers run as their owner, past RLS. Today the only function is
  the audit trigger above; it reads nothing and is not `SECURITY DEFINER`.

### Follow-ups

- Release notes for the upgrade note above.
- `EXPLAIN` the insights queries and list views, and add `(organization_id, …)` indexes where plans
  need them.
- Review raw SQL in new code for paths that run without an organization.

## Alternatives considered

| Option | Pros | Cons | Why not chosen |
|---|---|---|---|
| A `where organization_id = …` in every query (Cal.com's approach) | No database features needed; plain to read | Isolation is as good as the least careful query; every existing and future query must carry the filter | One forgotten filter leaks data, and nothing catches it |
| **Column + RLS + composite foreign keys** | The database refuses other organizations' rows; services stay unchanged; one schema, one pool, one queue | Schema work on every table; two roles; owner connections bypass it | **Chosen** |
| A schema per organization | Strong isolation | Migrations per schema, `search_path` per request, pg-boss shared or per schema; grows badly with many organizations | Breaks "one shared server" for migrations and jobs |
| A database per organization | Strongest isolation | A pool, migrations and jobs per database; this is one install per business by another name | It is the exit for a large customer, not the shared server |

## References

- PostgreSQL: [Row security policies](https://www.postgresql.org/docs/16/ddl-rowsecurity.html)
- PostgreSQL: [`CREATE TABLE`, referential actions with a column list](https://www.postgresql.org/docs/16/sql-createtable.html)
- PostgreSQL: [`INSERT … ON CONFLICT` and row security](https://www.postgresql.org/docs/16/sql-insert.html)
