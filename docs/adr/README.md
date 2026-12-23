# Architecture Decision Records

Index of accepted and proposed architecture decisions for OpenCalendar.

Last updated: 2026-12-16

We use a lightweight [MADR](https://adr.github.io/madr/) format. Copy
[0000-template.md](./0000-template.md) for new decisions, number sequentially, and open a PR.
Decisions are never deleted; they are superseded by a newer ADR.

| # | Title | Status | Date |
|---|---|---|---|
| [0000](./0000-template.md) | ADR template | n/a | 2026-09-28 |
| [0001](./0001-license-agplv3.md) | License under AGPLv3, no enterprise edition split | Accepted | 2026-09-28 |
| [0002](./0002-postgres-drizzle.md) | PostgreSQL 16 with Drizzle ORM and typed columns | Accepted | 2026-09-28 |
| [0003](./0003-self-host-first-single-app.md) | Self-host-first, single Next.js app and Docker image | Accepted | 2026-09-28 |
| [0004](./0004-auth-better-auth.md) | Authentication with Better Auth (Drizzle adapter) | Accepted | 2026-09-28 |
| [0005](./0005-jobs-pg-boss-no-redis.md) | Background jobs with pg-boss, no Redis | Accepted | 2026-09-28 |
| [0006](./0006-caldav-first-calendar-strategy.md) | CalDAV-first calendar strategy with Google/Microsoft adapters | Accepted | 2026-09-28 |
| [0007](./0007-instance-settings-in-db.md) | Instance branding and settings live in the database | Accepted | 2026-10-01 |
| [0008](./0008-single-sign-on-generic-oidc.md) | Single sign-on through one OIDC provider (Better Auth generic OAuth) | Proposed | 2026-11-29 |
| [0009](./0009-calendars-from-the-sign-in-provider.md) | Calendars from the sign-in provider, with the sign-in's OAuth tokens | Proposed | 2026-11-30 |
| [0016](./0016-payments-adapter.md) | Payments through one instance account, a small adapter and Stripe Checkout over plain fetch | Accepted | 2026-12-07 |
| [0017](./0017-audit-log.md) | An append-only audit log of sign-ins and administrative changes | Accepted | 2026-12-07 |
| [0018](./0018-ui-translations-next-intl.md) | UI translations with next-intl, without URL prefixes (English and German) | Accepted | 2026-12-05 |
| [0019](./0019-organization-model.md) | One server is one organization, with admins, members and team managers | Accepted (in part superseded by 0023) | 2026-12-07 |
| [0020](./0020-saml-single-sign-on.md) | SAML single sign-on through `@better-auth/sso`, providers managed by admins | Accepted | 2026-12-07 |
| [0021](./0021-delegation-credentials.md) | Delegation credentials for Google Workspace and Microsoft 365 | Accepted | 2026-12-07 |
| [0022](./0022-impersonation.md) | Admins sign in as a member only with consent, read-only by default, audited | Accepted | 2026-12-07 |
| [0023](./0023-many-organizations-in-one-server.md) | Many organizations in one server | Accepted | 2026-12-09 |
| [0024](./0024-self-serve-sign-up-and-billing.md) | Self-serve sign-up, trial and billing on a hosted server | Accepted | 2026-12-16 |
| [0025](./0025-app-map.md) | One place per object, three homes for configuration | Accepted | 2026-12-23 |

## Candidate future ADRs

- Video: default conferencing provider (Jitsi link vs. none) for fresh installs.
- SMS provider abstraction (M6).
- Identity with many organizations: an account per organization or one global account (ADR-0023, Stage 2).
- Addresses with many organizations: a subdomain or a custom domain per organization (ADR-0023, Stage 2).
- Choosing `cacheComponents` (Next.js Cache Components) for public booking pages.
