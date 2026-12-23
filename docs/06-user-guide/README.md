# User Guide

How to use MeetPad to schedule meetings with your team and the world.

**Last updated:** 2026-12-07

This guide is for the people who use MeetPad day to day: hosts, team managers and
administrators. It names the buttons and menus as they appear on screen.

## Getting started

Start here if you're new to MeetPad: [Getting started](./getting-started.md) covers account setup, email verification, and your public booking page.

## Finding your way around

- The **sidebar** on the left has three parts. At the top, the app's name, and your picture,
  which opens your **Settings**. In the middle, the places: **Home**, **Bookings**, **Event
  types**, **Routing forms** and **Availability**, plus **Teams** for administrators and for
  people who manage a team. At the bottom, **Settings**.
- **Availability** has four tabs: **Schedules**, **Calendars**, **Time off** and **Limits**.
- A number next to a place counts what needs you: requests to confirm in **Bookings**, calendars
  to reconnect in **Availability** (the **Calendars** tab shows it too). Nothing is shown when
  there is nothing to do.
- On screens narrower than a laptop the sidebar shrinks to its icons. On tablets and phones it
  opens from the menu button in the top bar.
- Each page's address matches its name: `/home`, `/bookings`, `/event-types`, `/routing-forms`,
  `/availability`, `/teams`, `/settings`. Addresses from older versions (such as `/dashboard`,
  `/calendars`, `/admin/users` or `/settings?tab=security`) still lead to the right page.
- Each page has a **top bar** with its title, at most one dark button to make something new (such
  as **+ Event type**), and a **⋮** menu with the rest. Lists have a ⋮ menu on each row.
- Opening an item in a list (a booking, a workflow) often shows it in a **side panel** beside
  the list, with its action at the panel's foot.
- Settings pages (your **Settings**, a team's **Settings** tab, the **Organization** sections)
  save each change as you make it and say **Saved.** Editors (event types, schedules, routing
  forms, webhooks) have their **Save** button at the foot of the page.
- Keys: **⌘K** (Ctrl K) opens a search over the pages and what you can make, **N** makes something new (the top bar's dark button), **Esc** closes a panel or menu, and
  **⌘↵** (Ctrl+Enter) saves an editor or a panel. **Settings > Help** lists them.

## Settings

In **Settings** the sidebar lists the Settings sections instead of the app's pages, with **Back to MeetPad** at its top (on a phone, in the menu).

| Section | Who | What |
|---|---|---|
| **Profile** | everyone | Name, booking page address, group bookings, email, sign out, delete account |
| **Preferences** | everyone | Language, time zone, first day of the week, clock, theme |
| **Security** | everyone | Two-factor sign-in, whether admins may sign in as you to help |
| **General** | administrators | The server's default language, time zone, week start and clock |
| **Users** | administrators | Every account, invitations |
| **Access** | administrators | Who can sign up, sign-in options, required two-factor, single sign-on, the blocklist |
| **Branding** | administrators | Name, logo, colors, emails, landing page |
| **Payments** | administrators | The Stripe account for paid event types |
| **Integrations** | everyone | Members: the apps that may act for you and the webhooks that get your bookings, read only. Administrators: set up webhooks, apps and calendars connected for a whole domain |
| **Audit log** | administrators | Sign-ins and administrative changes |
| **Help** (at the foot) | everyone | This guide, reporting a problem, keys, the version |

See [Administration](./administration.md) for the sections only administrators see.

## Who can do what

| | Member | Team manager | Administrator |
|---|---|---|---|
| Own bookings, event types, routing forms, availability, calendars | yes | yes | yes |
| Own Settings (Profile, Preferences, Security, Help) | yes | yes | yes |
| See the apps and webhooks that reach them | yes | yes | yes |
| **Teams**: the teams they're in, read only (their event types' public links, who is in them), and Leave | yes | yes | every team |
| **Teams**: run the teams they manage (event types, schedules, routing forms, workflows, attributes, limits) | no | yes | every team |
| Create and delete teams, add people, make managers | no | no | yes |
| Set up webhooks and apps | no | no | yes |
| Users, invitations, Access, General, Branding, Payments, Audit log | no | no | yes |

A page a person can't use is not shown to them; its address opens Home or "not found". A setting they
can see but not change is switched off, with a line that says why.

## Key concepts

- **Availability** - When you accept bookings, defined by schedules (weekly working hours), date overrides, time off, public holidays and your own limits. See [Availability](./availability.md).
- **Event types** - Bookable meeting templates, such as "30-minute intro" or "1-hour consultation". See [Event types](./event-types.md).
- **Bookings** - Meetings booked through your event types. View, accept, cancel them, or ask the invitee to pick a new time. See [Bookings](./bookings.md).
- **Calendars** - Connect Google Calendar, Microsoft 365 / Outlook, a CalDAV calendar or an ICS feed to block availability when you're busy elsewhere. See [Calendars](./calendars.md).
- **Teams** - Work with colleagues using collective (everyone attends), round-robin (one host per booking) or managed event types. Administrators create teams and choose each team's managers. See [Teams](./teams.md).
- **Routing forms** - Ask qualifying questions and send visitors to the right event type, an external URL or a message. See [Routing forms](./routing-forms.md).

## Common tasks

- [How do I publish my booking page?](./getting-started.md#publish-your-booking-page) — Verify your email, choose a username and create an event type.
- [How do I set my working hours?](./availability.md#create-or-edit-a-schedule) — Define a schedule with weekly hours.
- [How do I block time off?](./availability.md#take-time-off): add the days under **Availability > Time off**.
- [How do I keep public holidays free?](./availability.md#keep-public-holidays-free): pick your country under **Availability > Time off**.
- [How do I change my hours for one day?](./availability.md#add-a-date-override): add a date override to the schedule.
- [How do I set up a meeting link (Zoom, Google Meet, Microsoft Teams)?](./event-types.md#add-a-location) — Add a location to the event type.
- [Can I limit how many times I'm booked per week?](./availability.md#limit-how-much-you-can-be-booked): yes, over all your event types under **Availability > Limits**, or [for one event type](./event-types.md#set-booking-and-duration-limits).
- [How do I know why no slots are showing?](./availability.md#troubleshoot-your-availability) — Use the troubleshooter to see every possible start time of a day and why it is or isn't available.
- [Can multiple people be booked at once (group events)?](./event-types.md#enable-seats) — Yes, with seats.
- [How do I require approval before bookings are confirmed?](./event-types.md#require-confirmation) — Turn on **Requires confirmation** on an event type.
- [How do I connect my calendar?](./calendars.md#connect-a-calendar): click **Connect calendar** under **Availability > Calendars**.
- [How do I invite a colleague?](./administration.md#invite-people) — An administrator clicks **+ Invite** under **Settings > Users**, or **Invite** on a team's **Members** tab.
- [How do I ask an invitee to pick a new time?](./bookings.md#manage-upcoming-bookings) — **Reschedule** in the booking's ⋮ menu.

## Integrations & references

- **Embedding** - Place your booking page on your own website. See [Embedding and integrations](./embedding-and-integrations.md).
- **Webhooks** - Notifications to other services when bookings happen, set up by administrators. See [Webhooks](./embedding-and-integrations.md#webhooks) and the [webhook reference](../03-architecture/api-and-webhooks.md#webhooks).
- **Apps** - Services an administrator installed, such as your webmail, can read and change your bookings and event types through the REST API, never with administrator rights. **Settings > Integrations** lists them. See [Apps](./embedding-and-integrations.md#apps).
- **Administration** - Administrators run every team under **Teams**, and the server under **Settings**: accounts and invitations under **Users**, sign-ups under **Access**, defaults and language under **General**, the look under **Branding**, webhooks and apps under **Integrations**, Stripe under **Payments**, and the record of sign-ins and changes under **Audit log**. See [Administration](./administration.md), and for single sign-on [Single sign-on with Keycloak and authentik](./single-sign-on.md).
- **Self-hosting** - Run MeetPad on your own infrastructure. See the [Self-hosting guide](../03-architecture/self-hosting.md).

## Need help?

Check the [troubleshooter](./availability.md#troubleshoot-your-availability) first — it explains why slots are or aren't available.

For problems with signing in, email delivery or a provider that isn't offered, ask your MeetPad administrator. Administrators find the technical details in the self-hosting guide and the webhook reference.
