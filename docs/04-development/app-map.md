# The app's map

Where every part of the signed-in app lives, who sees it and who can change it. The shell's look is
in [ui-shell.md](./ui-shell.md); this page says what goes where and why. The decision is recorded in
[ADR-0025](../adr/0025-app-map.md).

Last updated: 2026-12-23

This page is the target, and the app is built to it as of 0.42.0. What is still open is in
section 9.

## 1. Who there is

| Layer | What it is in the code | What it adds |
| --- | --- | --- |
| Operator | whoever runs the server: environment, the command line, the platform API | creates organizations, sets what an organization may use, the sign-in provider, mail |
| Administrator | `user.role = "admin"` (`requireAdmin`) | Settings > Organization, every team, every account |
| Team manager | `membership.isManager` (`requireTeam(…, "manage")`) | runs the teams they manage; nothing under Settings |
| Member | any signed-in account (`requireUser`) | their own bookings, event types, forms, availability and account |
| Administrator signed in as a member | impersonation (ADR-0022) | sees what the member sees; changes only with the member's consent, never the account itself |
| Organization state | trial, active, paused, suspended (ADR-0024) | paused stops new bookings; suspended closes the app |

Access is decided on the server by those guards. This map only decides what is drawn. A row that is
not drawn is also refused when its address is opened; `tests/e2e/access-map.spec.ts` checks both for
every role.

## 2. Principles

Twenty (the open-source CRM, v2.58.1) was the guide for the structure. Paths below are in its
repository, under `packages/twenty-front/src/modules/` unless they start with another package.

1. **One object, one place.** Bookings, event types and routing forms each have one list. Whose they
   are (mine, a team's) is a filter or a view of that list, never a second place per level. Twenty
   lists each object once and scopes it by view (`twenty-shared/src/types/ViewVisibility.ts`).
2. **Three levels, one configuration home each.** You: Settings > Your account. A team: the team's
   own page. The organization: Settings > Organization. Twenty has two levels (User, Workspace:
   `settings/hooks/useSettingsNavigationItems.tsx`); MeetPad has teams with their own managers, so
   the team's page is the third home and no team setting sits under Settings.
3. **Daily work in the sidebar, configuration in Settings.** The sidebar holds what a person comes
   back to; what is set once is in Settings or on the object's own page. Settings replaces the
   sidebar and has no second column (`navigation/components/AppNavigationDrawer.tsx`).
4. **No right, no row.** What a person cannot open is not drawn and is refused by address
   (`settings/components/SettingsNavigationDrawerItem.tsx`,
   `settings/components/SettingsProtectedRouteWrapper.tsx`). What they can see but not change is
   drawn switched off with one line that says why and who can change it, when knowing that helps
   (section 6).
5. **Not in the plan is shown, locked.** Something the organization's plan leaves out is drawn with
   its reason, not hidden, so an administrator learns it exists
   (`settings/enterprise/components/SettingsEnterpriseFeatureGateCard.tsx`).
6. **One map.** The sidebar, the Settings nav, the command menu, the layout checks and the access
   tests read the same lists (`features/dashboard/nav.ts`, `features/settings/sections.ts`,
   `tests/e2e/routes.ts`). Twenty's command menu and its page guards read different flags and can
   disagree; here they cannot.

Where MeetPad departs from Twenty:

- **Connected calendars are not under Settings.** Twenty keeps connected accounts under Settings >
  Accounts. In a scheduling product a connected calendar decides when a person can be booked, and a
  broken connection needs them today, so calendars are a view of Availability and the sidebar row
  carries the count to reconnect.
- **No favourites, no "opened" list, no custom views.** A member has five places; there is nothing
  to pin.
- **A record opens in the side sheet or on its own page as the shell already decides**, not by a
  per-object setting.
- **The account is a profile picture that opens Profile**, not a menu.

## 3. Approaches considered

- **A. Everything personal under Settings.** Calendars, availability, time off and limits become
  Settings sections, as in Twenty. The sidebar shrinks to records. Rejected: availability is looked
  at and changed weekly, a broken calendar loses its count in the sidebar, and Settings grows to
  seven personal sections.
- **B. A sidebar per level.** Sections "Personal", one per team and "Organization", each with its own
  Bookings, Event types and Forms. It mirrors the permission layers. Rejected: every object gets
  several homes, the sidebar grows with each team, and a member of three teams looks in three places
  for a booking.
- **C. One place per object, three configuration homes (chosen).** The sidebar is flat and short.
  Levels show as views and filters inside a place, and as the three homes of principle 2.

## 4. Navigation, by role

### Sidebar

| | Before | After |
| --- | --- | --- |
| Member | Home, Bookings, Event types, Routing forms, Availability, Calendars; Settings | Go to…, Home, Bookings, Event types, Routing forms, Availability; Settings |
| Team member or manager (in a team) | the same and Teams | the same and Teams |
| Administrator | the same and Teams (every team) | the same and Teams (every team) |

- **Calendars leaves the sidebar** and becomes a view of Availability. Reason: principle 3 and the
  first departure above. It is set up once; what it changes is when a person is free.
- **Availability's row carries "to reconnect"**, the count Calendars had.
- **Go to…** opens the command menu (section 7). It is a button above the places, not a place.
- **A place or a section the role does not give leads Home.** A member who opens `/teams` (in no
  team) goes to `/home`, as one who opens an organization section of Settings does. A record they
  may not open draws the 404 page, the same as one that does not exist, so it tells nothing about
  whether it exists: a team's page (`/teams/<id>`) for anyone not in the team but an administrator.
  Signed out, every address asks to sign in. Billing is the one section an organization can lack
  (it did not sign itself up): there an administrator gets the 404 page.

### Settings

| | Before | After |
| --- | --- | --- |
| Member | Profile, Preferences, Security, Integrations, Help | Your account: Profile, Preferences, Security, Integrations. Foot: Help |
| Team manager | as a member | as a member |
| Administrator | Your account: Profile, Preferences, Security, Help. Organization: Integrations, General, Users, Access, Branding, Payments, Billing, Audit log | Your account: Profile, Preferences, Security. Organization: General, Users, Access, Branding, Payments, Billing, Integrations, Audit log. Foot: Help |

- **Help is pinned at the foot** of the Settings nav, as it is in the event type editor's nav. It is
  not a setting, and it sat between a member's sections and an administrator's.
- **Organization starts with General.** Integrations sat first because of how the list was sorted.
  The order now goes from what the organization is (General, Users, Access) to how it looks
  (Branding), money (Payments, Billing), then what connects to it and what happened (Integrations,
  Audit log).
- **Billing** is drawn only for an organization that signed itself up (ADR-0024), as before.
- A team manager gets nothing extra in Settings: a team's settings are on the team's page.

## 5. Page by page

"See" and "Change" name the lowest layer that can. Everyone means any signed-in account.

### Home (`/home`), daily work

| Part | See | Change | Note |
| --- | --- | --- | --- |
| Needs you: requests to confirm | host | host | |
| Needs you: calendar to reconnect | everyone | everyone | links to Availability > Calendars |
| Needs you: payments to check | host of the booking | host | new: until now only Settings > Payments listed them, which a host who is not an administrator cannot open |
| Needs you: team invitations | the invited | the invited | |
| Setup steps | everyone | everyone | |
| Organization steps | administrator of a self-signed-up organization | administrator | |
| Coming up, booking page link | everyone | | |

### Bookings (`/bookings`), daily work

One list. Views: Upcoming, Unconfirmed, Past, Cancelled. Filters: event type, team, dates. The team
filter's "all hosts" is the team's view: a manager for their teams, an administrator for every team.

| Action | Who |
| --- | --- |
| Accept, decline, ask to reschedule | a host of the booking |
| Cancel, mark as no-show | a host, or the team's manager in the team's view |
| Reassign | the team's manager in the team's view |
| Mark a payment as checked | a host, or an administrator |
| Open a booking by its link | a host, the team's manager, or an administrator (read only) |
| Change location, add guests (the sheet's ⋮; who gets an email said first) | a host, or the team's manager or an administrator in the team's view |
| Select several (Upcoming, Past): cancel | a host's own; the team's in its view |
| Select several: ask for new times, mark no-show | the bookings the person hosts |
| Download a report (⋮; CSV by time, event type, member, routing) | everyone, of their own bookings; in a team's view, its manager or an administrator, of the team's |
| + Booking (book for someone; Any time on each type listed) | the event types the API books for the person: their own, the team types they host, a team's manager or an administrator the team's |

While the organization is paused, **Ask to reschedule is drawn off with the reason** (it was offered
and then refused). The link to the viewer's calendars is drawn only on a booking they host.

### Event types (`/event-types`), daily work

One list: a person's own, and the team event types of the teams they are in (all of them for a
manager, the ones they host for a member). The owner filter is the level. A team's event types are
also a tab of the team's page, which is where they are made and where an administrator who is not in
the team finds them.

In the editor, **a setting that a managed copy takes from the team is drawn off, with "Set by the
team's template"**. Until now the field could be edited, said "Saved", and was put back by the
server.

**A member's copy of a team's managed event type is the team's to remove.** Its owner may turn it
on or off and change what the template leaves open, but Duplicate and Delete (the row's ⋮ and the
editor's ⋮) are drawn off with "Set up for you by <team>. Only its managers can delete or duplicate
it". The server refuses both for pages and the API alike (`MANAGED_COPY`; the API answers 403
`forbidden`), so a stale page or a script gets the same answer. The team's managers and the server's
administrators keep both on their own copies, and everything they do with the template is unchanged;
an app acting for an administrator counts as a member, as for every team check (`lockedCopies` in
`features/teams/server/copy-locks.ts`). A copy that has left its template (its owner left or was
removed from the team, it was unassigned while it had bookings, or the team was deleted:
`detachCopies`) is the owner's own again, with both controls back. There is no bulk action on event
types and the command menu only offers "New event type", so neither needs a check.

### Routing forms (`/routing-forms`), daily work

A person's own forms. A team's forms are a tab of the team's page.

### Availability (`/availability`), when a person can be booked

Everything that decides when a person is free is here, as four views. All are the person's own;
no role changes what they show.

| View | Address | Holds | Was |
| --- | --- | --- | --- |
| Schedules | `/availability` | weekly hours and date overrides, by schedule | the same |
| Calendars | `/availability/calendars` | connected calendars: which block time, where bookings are written | `/calendars`, a sidebar place |
| Time off | `/availability/time-off` | days away (with who added them, when a manager did, and the teammate people are sent to), and the public holidays of a country | no screen (the API only) |
| Limits | `/availability/limits` | bookings and booked time per day, week, month and year, across all event types | no screen (the API only) |

The troubleshooter stays in the ⋮ and in the command menu (`/availability/troubleshoot`).

A calendar that the organization connects for everyone (a delegated connection) is listed, with
"Connected by your organization" in place of Disconnect.

### Teams (`/teams`), for everyone in a team and administrators

The list: every team for an administrator (with "+ Team"); for anyone else the teams they are in,
the ones they manage first (with their counts), then the ones they are only in, by name and public
address alone. A row only opens the team: the list has no ⋮ per team. What is done for a team (its
Bookings, Download a report, Embed, Copy link) is in the ⋮ at the end of the team's page's top bar
(`TeamMenu`), for an administrator and the team's managers.

A team member who does not manage the team gets a read-only page (TEAM-022): no tabs, one column.
**Event types** lists what the team's public page lists (on, not hidden, not a managed template),
each with its public link; **People** lists everyone in the team by name and role, without email
addresses, leaving out disabled accounts (as the booking pages do), and in a private team only the
viewer. Pending invitations are not people in the team and are not shown. Its ⋮: Copy link, Open
public page, Leave team. The server builds this page from its own read (`getMemberTeamView`), which
selects nothing else, so no other tab, count, setting, availability, routing form, workflow or
attribute reaches the browser. `?tab=` is ignored on it.

**Leave team** (the ⋮ of the member's page and of a manager's page; not for an administrator, who
removes themself on Members) runs the removal's own steps with its default for future bookings,
"hand them to other hosts" (`leaveTeam` in `features/teams/server/removal.ts`). Its confirmation
first rehearses the leave in a transaction that is rolled back, to say how many upcoming bookings
go to another host and how many are cancelled (it stops after the bookings, waits at most 3 s for a
lock, and is rate limited per person). The team's last manager who can act (not disabled) is refused
(LAST_MANAGER). Someone not in the team is refused before any lock; then a per-team advisory lock
makes leaves of one team run one at a time, the leaver's own membership row is locked as a removal
locks it, and the other managers' rows are read FOR SHARE, so two managers leaving at once are
counted in turn. The audit log records `team.member_left` with the person as actor. Nobody else is
notified, as for a removal.

For an administrator or one of its managers, a team's page (`/teams/<id>`) is the team's work and its
configuration home. Its tabs go from eight to six:

| Tab | Holds | Who changes | Was |
| --- | --- | --- | --- |
| Event types | the team's event types | manager | the same |
| Routing forms | the team's forms | manager | the same |
| Workflows | the team's workflows | manager (webhook steps: administrator) | the same |
| Members | who is in the team, their attributes' values | administrator adds and removes, sets managers; manager sets values | the same |
| Availability | the team's schedules, then each member's availability, with a member's time off | manager (time off: see below) | two tabs: Availability and Schedules |
| Settings | name and address, logo, private (administrator); limits and member attributes (manager); webhooks, delete (administrator) | as named | two tabs: Settings and Attributes |

- **Schedules joins Availability**: both answer when the team can be booked.
- **Attribute definitions join Settings** as the section "Member attributes": they are the team's
  own fields, set up once, the way Twenty keeps its data model under Settings. The values stay on
  Members, where the people are.
- A manager's Settings tab holds only what a manager can change. What only an administrator can
  change is not drawn for them.
- Old `?tab=schedules` and `?tab=attributes` links open the tab that now holds them.
- **A member's time off on Availability.** A ⋮ by a member's name in the members' grid has Add time
  off and Time off (their list), in the sheet (`?tab=availability&timeOff=<user>`, `&entry=<id|new>`).
  It uses the person's own Time off list and sheet, and the same actions with the member's id. Who:
  the time off service's rule, the API's too (`timeOffManageable` draws the ⋮ by `requireManage`'s
  rule): yourself, and anyone in a team you manage; the administrator role adds no one. An
  administrator who manages none of a member's teams sees the grid without that member's ⋮, and the
  address alone opens no sheet. The manager sees what the API shows them: the days, reason, note,
  named teammate and who added it; nothing about bookings on those days, which stay as they are.
  The member's list says "Added by <name>"; the audit log records `ooo.*_by_admin` with the manager
  as actor. No notice is sent.
- **The members' grid shows time off.** Everyone who may open the grid (the team's managers and an
  administrator) sees a member's time off (their entries and public holidays, `timeOffIntervals`, what
  the booking engine reads as `ooo`) hatched, as "Time off", with their working hours left out on those
  hours. It says only when: never the reason or note, which an administrator who manages none of the
  member's teams may not read.

### Settings > Your account

| Section | Holds | Change |
| --- | --- | --- |
| Profile (`/settings`) | name, booking page address, group bookings, email (read only), sign out, delete account | the person |
| Preferences | language, time zone, week start, time format, theme | the person |
| Security | two-factor, whether an administrator may sign in as you, recent administrator sign-ins | the person |
| Integrations | apps that may act for you, webhooks that receive your bookings | read only; an administrator manages them |

### Settings > Organization (administrators)

| Section | Holds |
| --- | --- |
| General | defaults for new accounts; the organization's domains |
| Users | accounts, invitations, roles, sign in as |
| Access | who can create an account, sign-in rules, single sign-on, the blocklist |
| Branding | identity, theme, emails, pages |
| Payments | the payment account; payments to check |
| Billing | the organization's own plan and seats (self-signed-up organizations) |
| Integrations | webhooks, apps, calendars connected for everyone |
| Audit log | what was changed, by whom |

**What one more account does to the bill.** Every screen that adds an account, or makes one count
again, says what that does to the organization's bill, and says it only where it is true: billing
is on, the organization signed itself up and its subscription pays or its trial leads to paying (not
cancelled, not set to end), and one more account goes past the seats billed now (the seats in use,
at least the plan's minimum; `seatNote` in `features/billing/plan.ts`). The screens: Settings >
Users > Invite, the welcome steps' Invite, a team's Members > Invite (by email, link or file), and
Enable on a disabled account's page; the operator's `cli add-member` prints the same in English. A
person without an account takes the seat when they accept and their account is made, so the line
says "when they accept", not now; inviting someone who already has an account adds no seat, and the
line says "someone without an account". The amount is what the subscription itself pays a seat, as
Stripe last said (`seat_amount`, `seat_currency` and `seat_interval` on `hosted_account`, stored on every
sync; `paidSeatPrice`), never the server's billing settings, which may have changed since it was
bought, nor the text. Where Stripe's price doesn't say what is paid (a discount on the subscription or the customer, a tiered price, a
period other than one month or year) the line goes without an amount. Paying, the bill goes up from then and the rest of the
period is prorated on the next invoice (Stripe's default; the seats follow within a quarter of an
hour); in a trial, the price applies from the trial's end. Only administrators invite and only they
see billing today; the version without amounts is also there for a viewer who may not open billing
(`addedSeatBill`).

## 6. Off, with its reason

A control that a person can see but not use is drawn switched off, and one line under it says why
and who can change it (`LockedReason` in `components/locked-reason.tsx`; the line is the control's
description for a screen reader). It is used only where the reason helps; otherwise the control is
not drawn.

| Where | What is off | Reason shown |
| --- | --- | --- |
| Profile | Delete account, for the only administrator | make someone else an administrator first |
| Profile | Email | it is the address the account signs in with and cannot be changed |
| Security, Profile | account controls while an administrator is signed in as the member | only the member can change these |
| Your account | every field while signed in as a member to look only | the member allowed looking, not changing |
| Access | "Sign in through the provider only", when the operator has fixed it | set for this server by its operator |
| General > Domains | Verify now on a domain not yet verified, when the plan has no own domains | not part of the organization's plan |
| Event type editor | a managed copy's locked settings | set by the team's template |
| Event type editor, Availability | a team schedule on a managed template | each member's copy keeps their own hours |
| Event types, editor | Duplicate and Delete of a member's managed copy | set up for you by the team; only its managers can |
| Bookings | Ask to reschedule, while the organization is paused | bookings are paused |
| Availability > Calendars | a calendar the organization connected has no Disconnect; its line says why | connected by your organization |

## 7. The command menu

**⌘K / Ctrl K**, or "Go to…" at the top of the sidebar, opens a list to search: the places, the
Availability views, the Settings sections, the teams a person runs, and what they can make ("New
event type", "New schedule", "Invite someone"). The layout builds the list on the server from the
same lists as the sidebar and the Settings nav, for the person's role, so it never offers a page
they cannot open. It adds no way in: every entry is a link to a page that is in the navigation.

## 8. Old addresses

Nothing that was bookmarked or sent in an email breaks. A page that moved is in
`lib/navigation/moved-paths.ts`; a tab that moved inside a team's page is answered by the page itself,
after its access check, so a person who may not open the team still gets "not found".

| Old | Opens |
| --- | --- |
| `/calendars` (and `/settings/calendars`) | `/availability/calendars`, query string kept (a calendar provider's return, a link in an email) |
| `/teams/<id>?tab=schedules` | the team's Availability tab |
| `/teams/<id>?tab=attributes` | the team's Settings tab, at its Member attributes section |

The API, the command line and public booking pages have no address that moved.

## 9. Not on the map yet

Things the server can do that have no screen, and where they go when they get one: none today.

Waiting for a decision, because it would give a role more than it has today:

- **A member cannot see the teams they are in**, who else is in them, or leave one. A Teams place for
  every member (read only: the team, its members, its event types, with Leave) would be their home.
