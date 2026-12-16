# ADR-0017: An append-only audit log of sign-ins and administrative changes

MeetPad records who signed in, and who changed accounts, teams, apps, webhooks and server settings,
in one append-only table that administrators read under Settings > Audit log (ADM-010).

Last updated: 2026-12-08

- **Status:** Accepted
- **Date:** 2026-12-07
- **Deciders:** MeetPad maintainers
- **Related:** [Administration guide](../06-user-guide/administration.md#audit-log), [Security](../03-architecture/security.md),
  [ADR-0019](./0019-organization-model.md) (one server is one organization), migration `db/migrations/0031_admin_security.sql`

## Context

An organization that runs MeetPad for its people has to answer "who did this, and when?": who made
someone an administrator, who revoked an app, who turned two-factor off for a member, who moved a
booking to another host, which address a failed sign-in came from. Until now the answers were in the
application logs at best, which rotate, are not searchable by an administrator, and are not kept
apart from routine noise.

Forces:

- The record must survive the people in it: an account that is deleted must still be named in the
  events it caused.
- Nobody using the app, administrators included, may change or remove what happened.
- A failed write of the record must not undo a sign-in that already happened, but an administrative
  change and its record should commit together.
- No secrets: passwords, codes, tokens, app secrets and webhook signing secrets never go into the log.
- Self-hosters decide how long they keep personal data; the app should not decide that for them.

## Decision

We keep one table, `audit_event`, written through `recordAudit` / `recordAuditSafely`
(`features/audit/server/record.ts`) and read through `features/audit/server/query.ts`.

**Append-only by database trigger.** Triggers refuse `UPDATE`, `DELETE` and `TRUNCATE` on the table
(`audit_event_append_only`). The application only ever inserts; nothing in the app can edit or prune
the log, whatever bug or account is involved.

**The actor is a snapshot, not a foreign key.** Each row stores the actor's id and a label
(`Name <email>`) as they were at that moment, the impersonating administrator's id when there was one,
and the target's type, id and label. Deleting an account leaves its events readable and named.

**Where events are written.** Inside the transaction of the change wherever it runs in one
(`recordAudit(tx, …)`), so the change and its event commit or roll back together; after the fact with
`recordAuditSafely` where the change already happened (a sign-in, a sign-out, a deletion that spans
several steps), so a failed write is logged and never breaks the request. Server actions pass the
request's source: the person, the client address (the right-most X-Forwarded-For hop that is not a
trusted proxy, `TRUSTED_PROXIES`, as everywhere else) and the user agent. Changes made through an
installed app are recorded with the person it acted for and `viaApp`.

**What is recorded** (`features/audit/actions.ts` is the list):

| Area | Events |
|---|---|
| Sign-in | every successful sign-in with its method (`password`, `email_link`, `social:<provider>`, `oidc`, `sso`, `two_factor` when a code completed it); refused password sign-ins (the email and the error code only); refused two-factor codes at sign-in (the account whose challenge it was and the error code, `method: two_factor`); sign-out |
| Two-factor | turned on, turned off, reset by an administrator or by the operator's command |
| Accounts | role changed, disabled, enabled (also by the identity provider's hook), deleted; invited to the server or a team, invitation sent again, revoked (or cancelled), accepted with the role it gave |
| Teams | created, changed (the names of the changed fields), deleted, member added or removed, manager mark changed, invite link made (its id, expiry and use cap, never its token) or revoked |
| Integrations | apps installed, changed (name and scopes, old and new), secret rotated, revoked; webhooks created, changed (field names), deleted, secret rolled |
| Server settings | which settings keys changed in which section, never their values; logo and image uploads |
| Bookings | every reassignment to another host (wherever a `booking_reassignment` row is written), in its transaction |
| Out of office | entries created, changed or removed by someone other than the person (a team manager) |

Later features append their own names (blocklist, impersonation, single sign-on, delegation).

**Sign-ins are recorded at the end of the sign-in, not when a session row is made.** A Better Auth
plugin's after-hook (`lib/auth/audit.ts`, placed after the two-factor plugin) records a sign-in when
the request ends with a new session on a known sign-in path. For a refused code, a before-hook reads
whose challenge the request carries (a wrong code can use the challenge up), and the after-hook
records it when the request had no session (setting two-factor up is not a sign-in). A session-create database hook would
also fire for the first-factor session that the two-factor plugin deletes while it asks for the code,
and for the sessions it replaces when two-factor is turned on or off. Sessions of an administrator
impersonating someone are left to the impersonation feature, which records them itself.

**What is not recorded:** reads (opening a page, listing bookings, API reads), bookers' bookings and
cancellations (those are the bookings themselves), people's own changes to their own schedules, event
types and out of office, codes sent with no sign-in under way, and anything an operator does
directly in the database.

**No retention pruning.** The app never deletes events: the table grows by a few rows per sign-in and
per administrative change, which is small next to bookings. An operator who must prune (for example
to meet a retention policy) does so deliberately, as the database owner, in one transaction:

```sql
BEGIN;
ALTER TABLE audit_event DISABLE TRIGGER audit_event_no_update_delete;
DELETE FROM audit_event WHERE at < now() - interval '400 days';
ALTER TABLE audit_event ENABLE TRIGGER audit_event_no_update_delete;
COMMIT;
```

The app's database role should not own the table in a hardened setup, so it cannot do this itself.

**Reading.** Administrators only (`loadAuditLog` checks the role as well as the page): newest first,
pages by keyset on (time, id) with the time to the microsecond, filters by action or action group,
person, target, a date range in the viewer's time zone and text in the actor and target labels, and a
CSV download of the filtered view (at most 10,000 events per file).

## Consequences

### Positive

- Administrators can answer "who did this" in the app, and export it for their own records.
- Neither an administrator nor a bug in the app can rewrite or quietly drop an event.
- Administrative changes and their events are atomic; a sign-in never fails because of the log.

### Negative

- The log holds personal data (names, email addresses, IP addresses, user agents) of everyone who
  signs in, kept until an operator prunes it. Privacy notices and retention policies must say so.
- Deleting an account does not remove its name from the log (by design); a request to erase someone
  entirely needs the operator's pruning or a targeted, deliberate update with the trigger disabled.
- New write paths must remember to record; a missing call is silent. Each write site has an
  integration test.

### Follow-ups

- Blocklist, impersonation, single sign-on and delegation record their own events (ADM-015, ADM-016,
  AUTH-007, INT-020).

## Privacy notes

- Never stored: passwords, two-factor codes and secrets, backup codes, session tokens, app secrets or
  their hashes, webhook secrets, custom header values, settings values.
- Stored: the actor's id, name and email, the target's id and a label (a name, an email or a team
  name), the client address and the user agent (cut to 500 characters), and small details such as the
  sign-in method or the names of changed fields.
- Refused sign-ins store the email that was typed, which may belong to nobody.
- Only administrators can read the log; members never see it, even about themselves.

## Alternatives considered

| Option | Pros | Cons | Why not chosen |
|---|---|---|---|
| Application logs only | nothing to build | rotate, not searchable in the app, mixed with noise, editable by whoever has the files | doesn't answer the question in the app |
| Foreign key from actor to `user` | joins for the current name | deleting an account would delete or orphan its events | the record must outlive the person |
| Retention job in the app | bounded size | the app decides how long personal data is kept, and a bug could prune too much | operators decide, deliberately |
| Session-create hook for sign-ins | one hook for every method | records sign-ins that the two-factor challenge then cancels, and session swaps | wrong events |
| Separate audit database or external service | stronger isolation | another service to run for every self-hoster | out of proportion; can be added by shipping the table |

## References

- OWASP Logging Cheat Sheet: what to log and what never to log.
- `features/audit/`, `lib/auth/audit.ts`, `tests/integration/audit-*.int.test.ts`.
