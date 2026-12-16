# ADR-0020: SAML single sign-on through `@better-auth/sso`, providers managed by admins

SAML 2.0 identity providers, added in the admin UI and chosen by the work email's domain, beside
the OIDC provider from the environment (ADR-0008) and password or email-link sign-in.

Last updated: 2026-12-08

- **Status:** Accepted
- **Date:** 2026-12-07
- **Related:** [ADR-0004](./0004-auth-better-auth.md), [ADR-0008](./0008-single-sign-on-generic-oidc.md), [../03-architecture/self-hosting.md](../03-architecture/self-hosting.md#single-sign-on-saml), [../03-architecture/security.md](../03-architecture/security.md), [../06-user-guide/administration.md](../06-user-guide/administration.md#single-sign-on), AUTH-007

## Context

Organisations whose identity provider speaks only SAML (Entra ID and Okta apps set up that way,
ADFS, Shibboleth, older Keycloak realms) can't use ADR-0008's OIDC provider. Several can share
one server, each with its own email domains, so one provider in the environment is not enough:
an admin adds and rotates them at run time. ADR-0004 named Better Auth's `@better-auth/sso`
plugin for this; its `sso_provider` table is in the schema (with `name` and `created_at` added,
without the plugin's `domainVerified`).

We read `@better-auth/sso` 1.7.30 and samlify 2.15.1 (which it uses) before building on them.

**What it gets right.**

- *Signatures.* samlify refuses a response unless the Response or the Assertion carries a valid
  XML signature from a certificate in the provider's configuration (the `KeyInfo` certificate
  must be one of them), and reads the person only from the signed element.
- *Signature wrapping.* XPaths are absolute, a signature must be enveloped in the element it
  references, and an assertion hidden in `SubjectConfirmationData` is refused.
- *Matching.* The Issuer must equal the provider's entity ID, and the audience this provider's SP
  entity ID: samlify checks it, and the plugin again, requiring an `AudienceRestriction`. The
  bearer `Recipient` must be the ACS URL; `Destination` is checked when present. Exactly one
  assertion is allowed.
- *Replay.* Each AuthnRequest's ID is stored (5 minutes) and consumed once by the matching
  `InResponseTo`. Unsolicited (IdP-initiated) responses are refused by default. Every assertion
  ID is reserved until its `NotOnOrAfter` plus the clock skew (5 minutes).
- *Parsing.* Responses are capped at 256 KB and metadata at 100 KB. The XML parsers don't expand
  entities.
- *Config changes.* A fingerprint of the provider's configuration travels with the request, so
  changing the provider fails a sign-in already under way.

**What it leaves to us.**

- *Open registration.* `/sso/register` lets any signed-in person register a provider (10 by
  default) for any domain; owners may then change and delete theirs.
- *No domain check.* The asserted email is never checked against the provider's domains.
- *Lookup.* `/sign-in/sso` takes a client-chosen `providerId` or `domain`. A domain finds an exact
  match first, then the first provider whose domain contains it, so overlapping claims are
  ambiguous.
- *Linking.* An existing account is joined only when the provider is "trusted": a verified domain
  that holds the address. We have no domain verification; MeetPad's
  `disableImplicitLinking: true` then refuses with `account not linked`. That error goes to the
  success URL, not the error URL.
- *New accounts.* Their address is unverified unless the provider is trusted, which sends a
  verification email.
- *Optional checks.* Timestamps are optional unless `requireTimestamps` is set. SHA-1 only warns
  unless `algorithms.onDeprecated: "reject"`.
- *Login CSRF.* The relay state skips the state-cookie check, which a cross-site form post can't
  carry, so an attacker can complete a sign-in into their own account in a victim's browser.
  This is inherent to SP-initiated SAML with POST binding.
- *Time.* Validation reads `Date.now()`; time can't be injected.
- *`resolveUser`.* It needs the Drizzle adapter's transactions (off in MeetPad).
- *Deleting.* The plugin's own delete also removes the provider's account links.

None of this blocks us: each gap is closed by configuration or by MeetPad code around the plugin
(below). The cryptography and protocol checks, the part that's hard to get right, are the
plugin's and samlify's.

## Decision

We will use `@better-auth/sso` for SAML only. Its OIDC side, its provider management, domain
verification and single logout stay unused. Providers are managed by instance admins through a
MeetPad service.

**Plugin.** We register it in `createAuth` before `nextCookies()` with these options:

- `providersLimit: 0`;
- `saml.requireTimestamps: true`;
- `saml.algorithms.onDeprecated: "reject"`;
- `saml.allowIdpInitiated: true`, gated per provider by a `hooks.before` on the ACS (below);
- the defaults for InResponseTo validation (on) and `wantAssertionsSigned` (off). samlify still
  requires the Response or the Assertion to be signed; Keycloak and several others sign only the
  Response by default.

**IdP-initiated sign-in** (amended 2026-12-08). The plugin's switch is global, so it is on in the
plugin and decided per provider: the admin's **Allow sign-in from the identity provider** stores
`idpInitiatedCallbackUrl: "/home"` in the provider's SAML config. Before the plugin sees a
response, a `hooks.before` on the ACS reads its `InResponseTo` (`lib/auth/saml-response.ts`); a
response without one, for a provider that doesn't allow it, is redirected to
`/login?error=unsolicited_response` before any account is touched. A response with an
`InResponseTo` is still checked against the requests MeetPad made, so a made-up one fails. All
other checks (signature, audience, recipient, timestamps, replay, domains) are the same both ways.
Off by default: an unsolicited response can't be bound to a request, which makes login CSRF and
injected responses easier.

**Endpoints.** A `hooks.before` refuses every `/sso/...` endpoint with 404, except the assertion
consumer service (`/sso/saml2/sp/acs/:providerId`) and the SP metadata
(`/sso/saml2/sp/metadata`). See `lib/auth/saml.ts`.

**Starting a sign-in.** `/sign-in/sso` accepts only `email` and `providerType: "saml"`. The hook
finds the one provider whose domains cover the email's domain and sets `providerId` itself.
There is none? It answers 404 `SSO_PROVIDER_NOT_FOUND`. Admins can't save overlapping domains,
which is checked under an advisory lock.

**Who exists.** The identity provider decides, as with ADR-0008: SAML sign-ins bypass the sign-up
mode (`decideSignup`'s `singleSignOn`). The first account of a new instance still becomes its
admin. Disabled accounts get no session (`ACCOUNT_DISABLED`).

**New accounts.** `user.create.before` refuses an email outside the provider's domains
(`SSO_DOMAIN_MISMATCH`). It marks the address verified: the admin assigned that domain to that
identity provider, so no verification email is sent.

**Linking.** The account row's key is the provider id plus the NameID; existing accounts are
never joined by email. A first SAML sign-in whose address already has an account is refused
with `account_not_linked`. An admin joins them by adding the account row, documented in
`docs/03-architecture/self-hosting.md`. The provider's IdP entity ID can't change while
accounts are linked to it.

**Failures.** A `hooks.after` on the ACS sends every failure redirect to `/login?error=<code>`.
The sign-in page explains a fixed set of codes and never echoes the identity provider's text.

**OIDC_ONLY.** It refuses SAML (`/sign-in/sso` and the ACS answer `OIDC_ONLY`) and the sign-in
page hides "Sign in with SSO". The variable means "the environment's provider is the only way
in"; an admin setting must not reopen what the operator closed. The admin section says so.

**Admin.** The service (`features/sso/server/service.ts`) lists, adds, updates and removes
providers, refuses non-admins and records `sso.provider_added|updated|removed` in the same
transaction.

- *Validation.* Each provider is validated with zod and parsed with samlify and the plugin's own
  IdP construction. Metadata needs a signing certificate and an HTTP-Redirect SingleSignOnService.
  MeetPad doesn't sign its AuthnRequests; metadata with `WantAuthnRequestsSigned="true"` is stored
  with `false` (amended 2026-12-08: Keycloak's realm metadata says `true` for every client, and
  the setting that matters is the client's own, which the admin guide turns off). The manual fields are entity ID, sign-in URL and a
  PEM certificate.
- *Service provider values.* Each provider has its own SP entity ID: its metadata URL
  `{APP_URL}/api/auth/sso/saml2/sp/metadata?providerId=…`. The ACS URL is
  `{APP_URL}/api/auth/sso/saml2/sp/acs/{providerId}`. The add sheet picks the provider id before
  saving, so the admin can copy both into the identity provider first.
- *Removing.* It deletes the provider and its account links. The accounts stay.

**Audit.** `isSamlSignIn(ctx)` and `samlAcsProviderId(ctx)` (`lib/auth/saml.ts`) mark a session
made by SAML, so the sign-in audit records the method `sso`.

## Consequences

### Positive

- Organisations on SAML-only identity providers can use MeetPad, several per server, without a
  restart or a redeploy.
- The protocol and signature checks are a maintained library's, run in every sign-in test against
  a test identity provider with a key made at test time.

### Negative

- More moving parts in sign-in: two hooks and a database hook around the plugin, which a plugin
  upgrade can shift (the paths it uses are pinned in `lib/auth/saml.ts` and its tests).
- Login CSRF stays possible, as with any SP-initiated SAML over POST.
- Single logout is off: signing out of MeetPad doesn't sign out of the identity provider, and
  the reverse. Removing a provider doesn't end its sessions.
- Domain discovery tells anyone whether a domain uses SSO here (the 404 on an unknown domain).
- `samlify` is imported directly and should be listed in `package.json` (it is the plugin's
  dependency today).
- Times in SAML validation come from `Date.now()`, so tests make fresh, valid responses rather
  than fixed ones. The SSO lab (`tests/sso`) moves MeetPad's clock against a real Keycloak to
  check the 5-minute skew.

### Follow-ups

- The sign-in audit records `sso` with the provider id (the audit log's own change).
- The section moves into the Access settings with the settings rework; it is self-contained.
- An attribute mapping per provider (other attribute names than `email`, `givenName`,
  `surname`, `displayName`) and an `account` link command, when someone asks.

## Alternatives considered

| Option | Pros | Cons | Why not chosen |
|---|---|---|---|
| `@better-auth/sso` with its own endpoints open | No admin code | Any member could register a provider for any domain | Account takeover risk |
| A SAML proxy (Keycloak brokering to OIDC, ADR-0008) | No SAML code in MeetPad | One more service to run; one provider per server | Fine for one organisation, not several; still documented as an option |
| Plugin domain verification (DNS TXT) | The plugin's trust and linking by email | Needs a column we don't have; email linking is what ADR-0008 refused | Admin-assigned domains plus the domain check give the same guarantee for new accounts |
| `wantAssertionsSigned: true` | Requires the Assertion itself signed | Fails with identity providers that sign only the Response | samlify already verifies whichever is signed and reads only from it |
| `passport-saml` / `node-saml` directly | Widely used | Our own endpoints, request store and replay cache | The plugin already has them, wired to Better Auth sessions |

## References

- `node_modules/@better-auth/sso/dist/index.mjs` (1.7.30): `/sign-in/sso`, `processSAMLResponse`, ACS
- `node_modules/samlify/build/src/libsaml.js` (2.15.1): `verifySignature`
- SAML V2.0 Interoperability Deployment Profile (SAML2Int)
