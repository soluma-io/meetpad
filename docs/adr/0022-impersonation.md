# ADR-0022: Admins sign in as a member only with consent, read-only by default, audited

An administrator can sign in as a member to help them, when the member allowed it. The session is
read-only unless the member allowed changes and the admin chose them, never touches how the member
signs in, lasts an hour, shows a banner, and every start, stop and change is audited (ADM-016).
The member is emailed each time it starts.

Last updated: 2026-12-08

- **Status:** Accepted
- **Date:** 2026-12-07
- **Related:** [Administration](../06-user-guide/administration.md#signing-in-as-a-member),
  [Getting started](../06-user-guide/getting-started.md#let-an-administrator-sign-in-as-you),
  [ADR-0004](./0004-auth-better-auth.md), [ADR-0017](./0017-audit-log.md),
  [ADR-0019](./0019-organization-model.md)

## Context

Support questions ("my booking page shows no times") are answered fastest by looking at the member's
own screens. Doing it by sharing a password or a screen is worse than a supported, audited way.
Impersonation is also one of the most abusable admin powers: it reads private bookings and can act in
the member's name. Constraints:

- MeetPad has its own roles (ADR-0019) and doesn't enable Better Auth's admin plugin, whose
  impersonation lets any admin act fully as anyone.
- Authorization lives on the server: every page, Server Action and route handler reads the session
  through `lib/auth/session.ts` (ADR-0004). Nothing that the browser can drop (a cookie, a header it
  sets) may decide what a session is allowed to do.
- The audit log (ADR-0017) is append-only and names an `impersonator_id` on each event.

## Decision

We will build impersonation as a small Better Auth plugin (`lib/auth/impersonation.ts`), with the
decisions as pure functions (`lib/auth/impersonation-policy.ts`):

1. **Consent.** `user.impersonation_consent` is `none` (default), `read` or `write`, set by the member
   under Settings > Security and audited (`impersonation.consent_changed`). Lowering it deletes the
   member's impersonated sessions in the same transaction.
2. **Start.** `POST /impersonation/start {userId, write, reason}` needs an admin's own session (not an
   impersonated one, not disabled, two-factor set up when required). The member must have consented,
   not be an admin, not be disabled and not be the admin. A reason is required. The plugin creates a
   session for the member with `impersonated_by` and `impersonation_write`, an expiry one hour out,
   keeps the admin's session token in a separate signed cookie, and sets the session cookie. The
   start is audited (`impersonation.started`, data `{mode, reason}`); without its record the session
   is deleted again.
3. **Stop.** `POST /impersonation/stop` deletes the impersonated session, restores the admin's
   session from the signed cookie when it is still valid and theirs, and audits
   `impersonation.stopped`. Signing out while impersonating ends both sessions.
4. **Lifetime.** An impersonated session ends at the earlier of its expiry and one hour after it was
   created: Better Auth's sliding refresh is suppressed for it (a database hook drops the new expiry)
   and the hour is checked again from `created_at`. It also ends as soon as the member's consent is
   `none`, the member became an admin or was disabled; `getSession` then deletes it and returns
   no session. At the end the admin lands on sign-in.
5. **Read-only and account security, enforced on the server.**
   - Server Actions: `requireUser`, `requireSignedIn`, `requireAdmin` and `requireAdminAction` read
     the session row; for an impersonated session and a Server Action request (`next-action`), an
     action that changes something is refused while viewing only (a redirect back to the page with
     `?impersonation=read-only`, which the banner explains). An action declares `access: "read"`
     (previews, on-demand lists) or `access: "account"` (consent, two-factor, deleting the account),
     which is refused even with changes allowed. An impersonated session is never an admin.
   - Better Auth endpoints: a before hook allows an impersonated session only `/get-session`,
     `/sign-out` and `/impersonation/stop` while viewing only, and with changes allowed everything
     except account security (password, two-factor, email, sessions, linked accounts and their
     tokens, deleting the user, starting another impersonation).
   - Route handlers that change something with the session cookie (calendar connect and callback)
     ask `impersonationRefusal`.
   - With changes allowed, each Server Action call and Better Auth change is recorded as
     `impersonation.write` (action id and page, or endpoint; never the payload), with the member as
     actor and the admin as `impersonator_id`. `auditActorFromSession` / `currentAuditActor` give
     other audit writers the same actor.
6. **Transparency.** A warning banner at the top of the dashboard while it runs (who, mode, end
   time, Stop). The member's Settings > Security lists the latest starts from the audit log (who,
   when, mode, reason). Each start also emails the member (`impersonation-started`, queued like
   every email, in their language, time zone and clock): who, when, view only or changes allowed,
   the reason, when it ends at the latest, and a link to Settings > Security, where they see the
   history and can lower their consent. It carries no tokens. The email is queued after the session
   and its audit record exist; a failure to queue it is logged and never fails or undoes the start.

## Consequences

### Positive

- Admins can help without passwords changing hands, and members decide whether and how far.
- The guard sits at the session helpers and the auth hook every request already passes, so new
  Server Actions are read-only under impersonation by default.
- Everything an impersonating admin does is attributable in the audit log.

### Negative

- A Server Action that only reads must say so (`access: "read"`) or it is refused while viewing only.
- A refused change returns as a navigation to the same page; unsaved values in that form stay
  unsaved, and the field may show the generic save error beside the banner's explanation.
- When the hour runs out the admin is signed out rather than returned to their session (the cookie
  that would restore it is only read by Stop).
- The member's "last active" ignores impersonated sessions; an admin's visit isn't the member's.

### Follow-ups

- Done with the move into Settings: "Sign in as" is in the member page's ⋮ menu
  (Settings > Users), the consent and history on Settings > Security, and `memberPageHref` leads to
  `/settings/users/<id>`.
- The audit log viewer shows `impersonator_id` on events.

## Alternatives considered

| Option | Pros | Cons | Why not chosen |
|---|---|---|---|
| Better Auth's admin plugin | Ready-made | Its own role model and permissions, full access, no consent or read-only | Conflicts with ADR-0019; no read-only |
| A read-only flag in a cookie | Simple | The browser can drop it | Enforcement must not depend on the client |
| Refusing writes by HTTP method in the proxy | One place | Server Actions are all POSTs, reads included; the proxy can't see the session row without a lookup per request | Too coarse, and not where authorization lives |
| A separate "support view" built per screen | Precise | Every screen twice | Too much code to keep in step |

## References

- Better Auth admin plugin, `impersonateUser` / `stopImpersonating` (cookie handling copied).
