# Testing Strategy

What we test, with which tools, and the coverage we require.

Last updated: 2026-09-28

## Principles

- **TDD by default:** write a failing test (RED), implement (GREEN), then refactor.
- **The scheduling core is the product.** A wrong slot or a double booking is our worst possible bug, so the availability engine and the booking transaction get the deepest testing.
- **Deterministic time:** inject `now`; never depend on the machine timezone. CI runs with `TZ=UTC`, and one extra CI job runs with `TZ=America/New_York` to catch hidden local-time bugs.
- **Authorization is tested explicitly.** Cal.com Cloud's January 2026 incident was chained access-control bugs (see [Cal.com analysis](../01-research/calcom.md)). Every mutation needs a "different user cannot do this" test.

## Test pyramid

| Layer | Tool | Scope | Target |
|---|---|---|---|
| Unit | Vitest | `lib/availability`, `lib/ics`, Zod schemas, pure helpers, adapters with mocked HTTP | ≥ 90% for `lib/availability`, ≥ 80% overall |
| Integration | Vitest + Testcontainers (Postgres 16) | Services and repositories, server actions, `/api/v1` route handlers, migrations, double-booking constraint, pg-boss jobs | Critical paths |
| E2E | Playwright | Real browser against `next build && next start` + test DB + Mailpit | Critical user flows |
| Contract | Vitest + recorded fixtures | Google, Microsoft Graph, CalDAV, Stripe responses | Each adapter |

## i18n checks

German ships at 100%, and these checks keep it there (see [i18n.md](i18n.md) and the [German glossary](translations/de.md)):

- **Lint.** `npm run lint` fails on hard-coded text in `app`, `components` and `features` (`.tsx`, tests excluded): JSX text, `aria-label`, `placeholder`, `title`, `alt`, option labels and toast calls must come from `messages/`.
- **Parity.** `lib/i18n/messages.test.ts` and each area's `features/**/i18n*.test.ts` fail when a German key is missing, has other ICU arguments than English, or equals the English text without being listed in `lib/i18n/identical-ok.json`.
- **Server text.** `lib/i18n/server-text-coverage.test.ts` scans every server module (`features/**/schemas.ts`, `responses.ts`, `server/*.ts`, `app/**/actions.ts`, `lib/actions.ts`) and fails on any sentence that is neither in a namespace's `server` subtree nor listed, with its file and a reason, in `lib/i18n/server-text-ignore.json`. The same file checks that Zod's default messages reach German.
- **Voice.** `! grep -niE '\b(du|dir|dich|dein\w*|euch|euer)\b' messages/de/*.json` prints nothing (Sie everywhere).
- **E2E.** `tests/e2e/german.spec.ts` and `tests/e2e/i18n-*.spec.ts` walk the screens in German and fail on English text (`expectNoEnglish`).

## Availability engine test matrix

Specified in detail in [availability engine](../03-architecture/availability-engine.md). At minimum:

- Weekly rules across DST transitions (`America/New_York` spring forward and fall back; `Europe/Istanbul`, which has no DST).
- Booker and host in different timezones, including a date line crossing (`Pacific/Auckland` ↔ `America/Los_Angeles`).
- Date override that replaces a day, that empties a day, and that adds hours on a normally-off day.
- Buffers before and after that overlap adjacent bookings.
- Minimum notice, booking horizon (rolling and fixed).
- Slot interval ≠ duration, and a duration that doesn't fit the remaining range.
- Seats: partially full vs full.
- Collective (intersection) and round robin (union), including a host with no schedule.
- Limits reached (day, week, month) → whole period blocked.
- `rescheduleUid` excludes the booking being moved.
- Explainability: every removed slot has the correct reason code.
- Performance: 30-day window, 5 hosts, 500 busy intervals in under 50 ms on CI hardware.

Use **property-based tests** (`fast-check`) for interval algebra invariants: `subtract(a, b) ∩ b = ∅`, `union` is idempotent and commutative, and results are always normalized (sorted, non-overlapping).

## Booking concurrency tests (integration)

- Two parallel `createBooking` calls for the same slot and host → exactly one succeeds, the other gets `SLOT_TAKEN`.
- Seated event with 1 seat left and 2 parallel requests → one succeeds.
- An idempotency key replayed → same booking returned, no duplicate emails.

## Critical E2E flows

1. Sign up → create schedule → create event type → public page shows expected slots.
2. Book as a guest → confirmation page → email with ICS in Mailpit → booking appears in the dashboard.
3. Reschedule via email link → old slot freed, new slot booked, emails sent.
4. Cancel via email link → status cancelled, slot freed.
5. (M3) Requires confirmation → host accepts → booker notified.
6. (M3) Embed inline on a test HTML page → booking → `postMessage` event received.
7. (M4) Round robin → booking assigned to the correct host (`tests/e2e/teams.spec.ts`, plus `routing-forms.spec.ts` for routing forms).
8. Booker in a different timezone sees correctly converted times.

### E2E environment variables
| Variable | Default | Purpose |
|---|---|---|
| `E2E_BASE_URL` | unset → starts `npm run dev` on :3000 | Run against a deployed stack, e.g. `http://localhost:3300` |
| `MAILPIT_URL` | `http://localhost:8025` | Where the tests read emails |
| `E2E_DATABASE_URL` / `DATABASE_URL` | – | Needed to reset auth rate limits between sign-ups, and for the routing-form test's check that the booking is linked to the response |
| `E2E_CALDAV_URL` | `http://localhost:5232` | Radicale as seen by the test runner |
| `E2E_CALDAV_APP_URL`, `E2E_HOST_FROM_APP` | same as above / `localhost` | Radicale and the local ICS feed as seen by the app (use `host.docker.internal` when the app runs in Docker) |
| `METRICS_TOKEN` | dev token | Bearer token for `/api/metrics` |

The app must run with `ALLOW_PRIVATE_NETWORK_INTEGRATIONS=true` for the CalDAV/ICS flows (Radicale is on a private address).

Specs import `test` and `expect` from `tests/e2e/fixtures.ts`, not from `@playwright/test` (lint enforces it). The fixture gives every test its own client address: its requests carry an `X-Forwarded-For` from 198.18.0.0/15, a range no default `TRUSTED_PROXIES` covers. Without it Next fills in the socket's address, every request counts as one client (loopback), the tests of a shard share the public limits, and the slots limit (60 a minute) can run out part-way through a shard: a booking calendar then stays busy. Don't set `extraHTTPHeaders` with `test.use()` or in the Playwright config: that replaces the fixture and its address. Against a server behind a reverse proxy, the per-test address holds as long as the proxy's view of the runner is a trusted (private or loopback) address. Each CI E2E shard prints how often the public slots limit was hit (`public.rate_limited` in the server log); it should be 0.

## Single sign-on lab

`tests/sso/lab.sh` runs Meetpad's single sign-on against a real identity provider. It starts
PostgreSQL and the identity provider in containers, with throwaway secrets and free ports, runs
the production build (`npm run build` first) with an OIDC provider and a clock shim
(`tests/sso/clock.mjs`, which moves Meetpad's clock and nothing else), then runs
`playwright.sso.config.ts`. Containers are removed at the end (`SSO_LAB_KEEP=1` keeps them).

- **Keycloak** (default, CI job `sso`): Keycloak 26.8.2 with the realm imported from
  `dev/keycloak/meetpad-realm.json` (users, groups, one OIDC client and four SAML clients signed in
  different ways), served over HTTPS with a certificate made for the run.
  `tests/sso/01-saml.spec.ts` covers SAML started at Meetpad and at Keycloak (per provider),
  responses and assertions signed, attributes mapped, accounts made at first sign-in, an admin
  adding Keycloak through **Settings > Access** with its live metadata, sign-out, and the
  refusals: unsigned, wrong certificate, tampered, replayed, a domain outside the provider's, a
  response started at the provider where that's off, and clocks more than 5 minutes apart (both
  ways; 2 minutes is tolerated). `tests/sso/02-oidc.spec.ts` covers OIDC: code flow with PKCE,
  accounts at first sign-in, sign-out, no joining by email across sign-in methods, a replayed
  callback, and ID-token clocks (20 seconds either way and Keycloak 2 minutes ahead accepted; Meetpad
  10 minutes ahead refused, the token having expired).
- **authentik**: `SSO_LAB_IDP=authentik tests/sso/lab.sh` starts authentik 2026.8.6 (server and
  worker, its database on the lab's PostgreSQL) set up by `dev/authentik/meetpad-blueprint.yaml`,
  and runs `tests/sso/authentik.spec.ts`: SAML from both ends and OIDC. Not in CI (authentik takes
  a few minutes to start); run it when the SSO code or the blueprint changes.

The Keycloak lab needs about 2.5 GB of memory, the authentik one about 3 GB.

## Load tests (NFR-001, NFR-002)
`scripts/loadtest.ts` seeds a host (30-day window, 60 bookings, 400 cached calendar events) and runs autocannon with 100 connections for 20 s against `/api/public/slots`. It fails unless p97.5 < 300 ms and p99 < 800 ms with no errors.

`scripts/loadtest-team.ts` (NFR-002) seeds a team of 10 hosts in 5 time zones (20 bookings and 200 cached calendar events each) with a round-robin and a collective event type, then runs autocannon with 20 connections for 20 s against each over a 30-day window. It fails unless p97.5 (≥ p95) < 800 ms with no errors. Both need `DATABASE_URL`, `ENCRYPTION_KEY` (the app's) and `BASE_URL`.

## CI pipeline

A pull request waits only on the tests its change touches; every test runs after the merge.

| When | Workflow | What runs | Blocks |
| --- | --- | --- | --- |
| Pull request | `ci.yml` + `tests.yml` | lint, typecheck, dependency audit, image build and scan; unit (UTC and New York) and integration tests that import a changed file (`vitest --changed`); the E2E specs of the changed areas (`scripts/ci/select-tests.mjs`), sharded; the SSO lab when sign-in code changed | the merge |
| Push to main | `ci.yml` | lint, typecheck, audit, image pushed as `:main` and `:sha-<sha>` | the release |
| Push to main, nightly 03:17 UTC | `full.yml` + `tests.yml` | every unit and integration test with coverage thresholds (4 shards, merged), the app-role auth tests, every E2E spec in Chromium, Firefox and WebKit (5 shards), the SSO lab | nothing: a failure opens an issue labelled `full-suite` |
| Tag `vX.Y.Z` | `release.yml` | waits for `ci.yml`'s jobs on the tagged commit, then tags the image CI built and scanned for it (`:sha-<sha>`) with the version and creates the GitHub Release; it builds and tests nothing (dry run: `gh workflow run release.yml -f sha=<commit on main>`) | — |

What counts as touched:

- **Unit and integration:** the test files that import a changed file, through the module graph. Migrations, `tests/integration/global-setup.ts`, `tsconfig.json`, `.nvmrc` and the Vitest config run every test (`forceRerunTriggers` in `vitest.config.mts`), and so does a dependency change in `package.json` or the lockfile (a release's version bump alone does not).
- **E2E:** Playwright specs import none of the app's code, so `scripts/ci/select-tests.mjs` maps changed paths to areas and areas to specs: a feature directory, an app route, a message namespace, a changed spec and the specs that import a changed helper, and the specs that look for English text a change rewords. Shared code (`lib/` outside its area folders, `components/` outside `shell/`, `db/`, `proxy.ts`, the app layout, the `ui` and `common` messages) and any path the table does not know run every spec. A new spec needs an area there; its unit test fails until it has one.

The job summary of `Tests / Scope` says what was picked and why. The full suite failing on main is fixed forward or reverted; it never holds a release.

## Test data

- Factories (`tests/factories/*`) that build typed objects with sensible defaults. Never share mutable fixtures.
- Each integration test runs in a transaction that is rolled back, or on a fresh schema.
- Seeds in `db/seed.ts` exist only for local demos, never for tests.
