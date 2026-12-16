# ADR-0021: Delegation credentials for Google Workspace and Microsoft 365

An administrator sets up one delegation per provider and email domain: a Google Workspace service
account with domain-wide delegation, or a Microsoft 365 app with application permissions. Everyone
on the server whose address is in that domain then has their work calendar connected, without
connecting it themselves. The existing calendar adapters are reused with a second token source.

Last updated: 2026-12-07

- **Status:** Accepted
- **Date:** 2026-12-07
- **Deciders:** MeetPad maintainers
- **Related:** INT-020, INT-012, [Integrations](../03-architecture/integrations.md#delegation-credentials-int-020),
  [Administration](../06-user-guide/administration.md#calendars),
  [Calendars](../06-user-guide/calendars.md#calendars-connected-by-your-organization),
  [ADR-0006](./0006-caldav-first-calendar-strategy.md), [ADR-0019](./0019-organization-model.md)

## Context

In an organization on Google Workspace or Microsoft 365, every person had to connect their own work
calendar with OAuth before MeetPad could check it for conflicts or write bookings to it. People who
never did saw double bookings, and an admin had no way to set it up for them. Both providers offer
server-to-server access for this case:

- **Google**: a service account whose client ID an admin authorizes for given scopes in the Google
  Admin console. MeetPad signs a JWT with the account's private key, names the person in `sub`, and
  exchanges it for an access token for that person (RFC 7523 JWT bearer grant).
- **Microsoft**: an app registration with the Graph *application* permission `Calendars.ReadWrite`
  and admin consent. The client credentials grant gives one token for the tenant, and calls go to
  `/users/{address}/…` instead of `/me/…`.

The schema already has `delegation_credential` (one row per provider and domain, the key sealed) and
`credential.delegation_credential_id` (ON DELETE CASCADE), plus the audit actions
`delegation.added|updated|removed`.

## Decision

We will add delegation as a **second token source for the existing adapters**, chosen in one place
(`withCredential`), and provision each person's connection in a pg-boss job.

- **Token sources** (`lib/integrations/delegation.ts`): `googleDelegatedToken` (RS256 JWT, `sub` =
  the person's address, the same calendar scopes as OAuth, fixed token URL; the key file's
  `token_uri` is ignored) and `microsoftAppToken` (client credentials for
  `https://graph.microsoft.com/.default`). Access tokens are cached in memory only
  (`DelegatedTokenCache`), until 60 seconds before they expire, keyed by delegation, a hash of the
  sealed key (so a replaced key is never served an old token) and, for Google, the person. One
  request is in flight per key; failures are not cached. The Microsoft adapter takes an optional
  `mailbox` on the credential and switches its root path to `/users/{mailbox}`.
- **Who is connected**: only active accounts whose address MeetPad has proven (its own email
  link, a password, Google, or the domain's SAML provider). A social or OIDC provider's
  `email_verified` alone is not trusted, because the delegation would then open whichever mailbox
  that provider's tenant chose to name. Accounts that stop qualifying lose their connections.
- **Credential rows**: a delegated connection is an ordinary `credential` row with
  `delegation_credential_id` set, label = the person's address and a placeholder payload
  (`{"delegated":true}`); no token is ever stored for it. Everything that reads calendars, busy
  times or writes events works unchanged.
- **Key storage**: the Google key file is reduced to client email, private key and key ID, the
  Microsoft fields to tenant ID, client ID and secret, then sealed with AES-256-GCM using the row ID
  as AAD (`rotate-keys` covers the table). Only `client_label` (the service account's email or the
  app's client ID) is ever shown or audited.
- **Errors** map to INT-012 health: a failure that is the person's (no such user or mailbox) marks
  their credential invalid with `last_error`; a failure of the delegation itself (key rejected,
  delegation not authorized, consent missing, Graph 401/403) also writes
  `delegation_credential.last_error`. A delegated connection never emails the person, because they
  can't fix it. Invalid credentials are skipped by the busy check (fail open), as before.
- **Provisioning** (`delegation.provision` job, idempotent) runs when a delegation is added, turned
  on, gets a new key or passes **Check**, and when a person signs up or changes their address (Better
  Auth user hooks, after the response). Per person it removes stale delegated rows (other address or
  domain), creates the row if missing, lists the calendars, turns conflict checking on, and sets the
  primary writable calendar as destination only if the person has none. Transient and rate-limit
  errors fail the job so pg-boss retries it.
- **A person's own connection wins.** If they already connected the same account with OAuth (same
  provider, same address, case-insensitive), no delegated row is made. If they connect it later,
  the delegated row becomes their own (its `delegation_credential_id` is cleared), keeping their
  calendar choices.
- **Turning off** marks every connection of the delegation invalid ("Your organization turned this
  calendar connection off.") and keeps the rows and the person's choices; tokens are no longer
  minted. **Turning on**, a new key or a passing **Check** clears that and provisions again.
  **Removing** deletes the delegation; the database cascade deletes its credentials and their
  calendars, and each person's destination falls back to another writable calendar.
- **Authorization**: every service function takes an actor and refuses anyone who is not an
  instance admin; each change writes its audit event in the same transaction.
- People see a delegated connection under Settings > Calendars as "connected by your organization".
  They choose its calendars as usual but cannot disconnect it (`ConnectionError("DELEGATED")`).

## Consequences

### Positive

- One setup per domain connects everyone, including people who sign up later.
- No adapter is duplicated: Google and Microsoft calendar code is the same for both token sources,
  and every existing calendar test still covers it.
- No long-lived token per person is stored; a leaked database row holds only a sealed key.

### Negative

- A delegation is powerful: the Google service account or Microsoft app can read and write the
  calendar of everyone in the domain at the provider, not only MeetPad users. Admins should limit it
  at the provider (Exchange application access policies, a dedicated service account).
- The in-memory token cache is per process. Several app processes each mint their own tokens, which
  is within the providers' limits but not shared.
- Microsoft's app token is per tenant, so one wrong secret fails every person at once; that is
  shown on the delegation, not to each person.

### Follow-ups

- A per-domain choice of which calendars to check could come later; today the primary calendar is
  checked and the others are off until the person turns them on.
- Domain aliases (one tenant, several domains) need one delegation per domain.

## Alternatives considered

| Option | Pros | Cons | Why not chosen |
|---|---|---|---|
| Separate "delegated" providers (`google_workspace`, `microsoft_app`) | Clear split in the registry | Duplicates both adapters and every event-writing path | Two code paths for the same API calls |
| Store a minted token per person in `credential` | Same as OAuth rows | Secrets per person in the database, refresh bookkeeping | The key mints tokens on demand; nothing to store |
| Delegation replaces a person's own OAuth connection | One connection per account | Takes away what the person set up, their tokens and choices | Least surprise: the person's own connection is kept |
| Connect people when they first open Settings > Calendars | No job | Conflicts go unchecked until then | Bookings would miss busy times |

## References

- RFC 7523, JSON Web Token (JWT) Profile for OAuth 2.0 Client Authentication and Authorization Grants
- Google Workspace: Control API access with domain-wide delegation
- Microsoft identity platform: OAuth 2.0 client credentials flow; Microsoft Graph application permissions
