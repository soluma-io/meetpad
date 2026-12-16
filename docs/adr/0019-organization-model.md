# ADR-0019: One server is one organization, with admins, members and team managers

A MeetPad server is one organization with two roles, admin and member. Teams have managers instead of
owner, admin and member roles, and integrations (webhooks and apps) belong to admins. Personal API keys
and the connect flow are replaced by apps that admins install and that act for a person below admin.

Last updated: 2026-12-09

- **Status:** Accepted. Superseded in part by [ADR-0023](./0023-many-organizations-in-one-server.md)
  (several organizations per server); the rest stands.
- **Date:** 2026-12-07
- **Related:** [Teams](../06-user-guide/teams.md), [Administration](../06-user-guide/administration.md),
  [API and webhooks](../03-architecture/api-and-webhooks.md), [self-hosting: upgrading to
  0.11](../03-architecture/self-hosting.md#upgrading-to-011-the-organization-model),
  [ADR-0013](./0013-team-owned-schedules.md), [ADR-0015](./0015-member-attributes.md)

## Context

MeetPad runs as one server per organization (ADR-0003). Before 0.11 it carried two permission models
on top of each other:

- **Server roles**: `user.role` is `admin` or `user`. Admins ran accounts, sign-ups and branding.
- **Team roles**: `membership.role` is owner, admin or member, set per team. Anyone could create a team
  and became its owner. Team owners and admins invited people, changed the team, and made team
  webhooks; every person made personal webhooks and personal API keys, and connected apps through a
  login flow that captured a key per person.

That gave an organization's admins no say over which teams exist, who runs them, or where booking data
is sent. A suite that integrates MeetPad (a webmail showing bookings, for example) needed every person
to open a link and approve it before it worked for them. A leaked key carried its owner's full rights,
admin included. And a team's "admin" and the server's "admin" were two different things with one name.

MeetPad is not released as 1.0, so the change can drop what doesn't fit instead of carrying migration
paths.

## Decision

1. **Two server roles.** `admin` and `member` (stored as `user.role = 'user'`, shown as "Member").
   Admins create and delete teams, decide who is in each team and who manages it, and own branding,
   users, sign-ups, security and integrations. An admin opens and changes any team without being in it.
2. **Managers per team.** `membership.is_manager` marks a team member as a manager; a team has zero or
   more. A manager runs how the team works: its event types and hosts, schedules, routing forms,
   workflows (without webhook steps), attributes and limits, and out of office for its members. Who is
   in the team, its identity, its webhooks and its deletion stay with admins. A team with no manager is
   run by admins.
3. **One access seam.** `features/teams/server/access.ts` has `requireTeam(db, actor, teamId, need)`
   with `need` of `"admin"` or `"manage"`, and `requireMembership` for "is in this team" (hosting,
   slots, booking, reassignment). Someone not in the team gets NOT_FOUND; someone in it without the
   right gets FORBIDDEN. Both render as the 404 page. Every check is on the server.
4. **Webhooks are admin integrations** with one of four scopes: organization (`instance_wide`), team,
   person, or event type. They are managed in Administration > Integrations; the `/api/v1/webhooks`
   routes and the `webhooks:*` scopes are removed. Workflow webhook steps post booking data to a URL,
   so only admins make them.
5. **Apps replace personal keys and the connect flow.** An admin installs an app with its scopes and
   gets a secret once (`lc_app_<appId>_<secret>`; only the SHA-256 is stored). The app sends
   `Meetpad-Act-As` with a person's OIDC subject or verified email and acts as that person, as a
   member and as the manager of the teams they manage, **never with admin rights**. Its last use per
   person and each write it makes are recorded; rotate and revoke take effect at once.
6. **Members see what reaches them.** Settings > Apps lists, read only, the apps that may act for the
   person and the webhooks that receive their bookings.
7. **Drop, don't map.** Migration `0029_organization_drop` drops every team role (no one becomes a
   manager automatically), the role on invitations and invite links, workflow webhook steps of
   non-admins, and every personal API key and pending connect request. Old addresses
   (`/settings/webhooks`, `/settings/apps`, `/settings/connect/*`) give 404, with no redirects.

## Consequences

### Positive

- One model to explain: admins decide what a team is and who is in it; managers run it; members own
  what is theirs.
- A suite integration is installed once by the admin and works for every member from their first
  sign-in. One revoke cuts it off.
- A leaked app secret can't run the organization: it is capped below admin, and its writes are logged.
- Admins see every webhook in one list, with its scope, and every member can see which ones reach
  their bookings.

### Negative

- Upgrading removes management from former team owners and admins until an admin assigns managers.
- Every app connected through the old flow stops until an admin installs it and the integrator
  switches to the app secret.
- Members can no longer make webhooks for their own bookings; they ask an admin.
- An app's secret can act for every active account, so it must live in a server-side proxy, never in
  a browser.
- The destructive migration can't run under a rolling restart; the old version is stopped first.

### Follow-ups

- Narrow an app's audience to chosen teams when a second integrator needs it.
- Let the team event type editor pick a team schedule (today only the API sets one).

## Alternatives considered

| Option | Pros | Cons | Why not chosen |
|---|---|---|---|
| Keep team owner/admin/member roles next to server roles | No data lost on upgrade | Two "admin" meanings; admins can't control who runs a team or where data goes | The organization model asks for admins to own membership and integrations |
| One manager per team (a column on `team`) | Simplest | A manager on leave freezes the team | A flag on the membership costs the same and allows several |
| Map former owners to managers | Less work after upgrade | A former owner isn't necessarily the right manager; it is a migration path for an unreleased product | Admins assign managers deliberately |
| Keep personal API keys alongside apps | Individuals can script their own account | Two credential kinds to secure and audit; keys with admin rights | Apps cover the integrations in use, capped below admin |
| OAuth consent per person | Standard for third-party apps | Every person approves every app; more moving parts | Admins install integrations for the whole organization |
| Redirect the old settings addresses | Old links keep landing somewhere | A shim that only carries old links; an old connect link can't work anyway | Old addresses give 404 |
| Several organizations per server, sub-teams, custom roles | Closer to Cal.com's organizations | Much more model for one-organization self-hosting | Out of scope: one server is one organization. *Several organizations per server is superseded by [ADR-0023](./0023-many-organizations-in-one-server.md); sub-teams and custom roles stay out of scope.* |
