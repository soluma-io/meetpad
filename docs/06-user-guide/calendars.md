# Calendars

Connect your calendars to block your availability and automatically add bookings to your calendar.

## Why connect a calendar?

- **Conflict detection** — Events on your calendars are treated as busy, so people can't book you at those times.
- **Automatic booking sync** — New bookings are added to your destination calendar as events.
- **Video link generation** — With Google Meet or Microsoft Teams as an event type's location, the meeting link is created on your destination calendar.

All of this is under **Availability > Calendars** (`/availability/calendars`): click **Availability**
in the sidebar, then the **Calendars** tab. The old address `/calendars` still leads there.

## Connect a calendar

Click **Connect calendar** in the top bar. A sheet opens; under **How**, choose **CalDAV**,
**Sign in** (Google, Microsoft or Zoom) or **.ics feed**, fill in what it asks and click
**Connect**. The ⋮ menu of the top bar has **Connect with CalDAV** and **Add a calendar feed** as
shortcuts.

The **Sign in** choices only list providers your administrator has set up.

## Connect Google Calendar

1. Click **Connect calendar**, then **Sign in**.
2. Pick **Google Calendar** and click **Connect**.
3. Sign in to your Google account and grant permissions.
4. You're redirected back to MeetPad and see "Connected." Your Google calendars now appear.

### Use Google Calendar features

- Choose which Google calendars to check for conflicts (by default, your primary calendar).
- Make one your destination calendar (where new bookings are added).
- Use Google Meet: meeting links are created per booking when Google Meet is the location and your destination calendar is a Google calendar.

## Connect Microsoft 365 / Outlook

1. Click **Connect calendar**, then **Sign in**.
2. Pick **Microsoft 365 / Outlook** and click **Connect**.
3. Sign in to your Microsoft account and grant permissions.
4. You're redirected back. Your Microsoft calendars now appear.

### Use Microsoft 365 features

- Choose which calendars to check for conflicts.
- Make one your destination calendar.
- Use Microsoft Teams: meeting links are created when Microsoft Teams is the location and your destination calendar is a Microsoft calendar.

## Connect Zoom

Click **Connect calendar**, then **Sign in**, pick **Zoom**, click **Connect** and sign in. Zoom has no calendars; it's used to create a Zoom link for every booking of event types with Zoom as a location.

## Connect CalDAV (iCloud, Fastmail, Nextcloud)

1. Click **Connect calendar**; **CalDAV** is chosen.
2. Choose a **Provider**: iCloud, Fastmail, Nextcloud, or Other CalDAV server. The **Server URL** is filled in for you (for Nextcloud and other servers, enter your own).
3. Enter your **Username** and **Password**. Use an app-specific password where your provider offers one.
4. Click **Connect**.

Your CalDAV calendars now appear. All of them are checked for conflicts by default.

**Note:** Google Meet and Microsoft Teams links need a Google or Microsoft destination calendar. Jitsi Meet, Zoom and custom links work with any calendar.

## Calendars from your sign-in provider

If your administrator set it up, signing in with your organization's single sign-on also connects
the calendars you have there. You don't connect anything yourself: after you sign in, the
connection appears under **Availability > Calendars**, marked "connected when you sign in", with all its
calendars checked for conflicts. Each later sign-in keeps it working.

- To stop using it, choose **Disconnect** in its ⋮ menu. Signing in again won't bring it back.
- To use it again, click **Turn on** under **Availability > Calendars**. You sign in once more and it connects.
- If you had already connected the same calendars with a password, you see them twice. Keep one
  and disconnect the other. Events already written for upcoming bookings through the connection
  you remove stay in your calendar but are no longer moved or deleted when those bookings change.

## Calendars connected by your organization

If your administrator set up a delegation for your organization's Google Workspace or Microsoft 365,
your work calendar is connected for you. It appears under **Availability > Calendars**, marked
"connected by your organization". Your main calendar is checked for conflicts, and it becomes your destination
calendar if you had none.

- You can turn conflict checking on or off for each of its calendars and choose it as destination,
  like any other calendar.
- You can't disconnect it; ask your administrator.
- If you connect the same account yourself, your own connection replaces it and keeps your choices.
- If your organization turns it off, it shows "needs attention" and isn't checked until they turn it
  on again.

## Subscribe to an ICS feed

Read events from a read-only calendar feed (e.g., a public holiday calendar or a team events feed).

1. Click **Connect calendar**, then **.ics feed** (or **Add a calendar feed** in the ⋮ menu).
2. Enter the **Calendar feed URL (.ics)** (`https://…` or `webcal://…`).
3. Click **Connect**.

Events from the feed block your availability like other calendar events. Nothing is written back to the feed.

## Manage connected calendars

The top of the page sums up how many calendars are **Checked for conflicts**, where **New bookings
go to**, and your **Connections**. Below, each calendar has its own row, with its color, its name
and its account, and two switches:

- **Check for conflicts** — When it's on, this calendar's events block your availability.
- **Add bookings here** — Makes this calendar your destination calendar (where bookings are added). You have one destination calendar in total: turning another one on moves it.

Calendars that can't receive bookings (such as ICS feeds) show a dash instead of the second
switch; a calendar in a writable account that is itself read-only is marked **Read-only**. Each
account's first row has a ⋮ menu with **Disconnect**.

### Per event type

When you have connected calendars, the event type editor has a **Calendars** section:

- **Check these calendars for conflicts** — pick specific calendars for this event type (none selected = your account defaults).
- **Add new bookings to** — a different destination calendar for this event type, or **My default destination calendar**.

## Reconnect a broken calendar

If a connection stops working (e.g., password changed, access revoked), **Availability** in
the sidebar and its **Calendars** tab show how many connections need you, the account's row says
**Needs attention**, and a banner at the top of the **Calendars** tab names the connection and what
went wrong.

To fix it, open the account's ⋮ menu:

1. For **Google, Microsoft, or Zoom**, click **Reconnect** and sign in again.
2. For **CalDAV** and ICS feeds, click **Reconnect**: the connect sheet opens with the provider chosen; enter the updated details.
3. For calendars from your sign-in provider, click **Sign in again** (or just sign in again next time).

Until you reconnect, bookings still work, but MeetPad can't check this calendar for conflicts or add bookings to it.

## A calendar that can't be read

Sometimes a calendar is still connected but MeetPad can't read it: its server is down, or answers
with an error. While that lasts, MeetPad doesn't know when you are free, so the event types that
check that calendar for conflicts show you as busy. A short outage clears up by itself. If every
read fails for more than 30 minutes, you are told: the calendar's row says **Can't be read**, a
banner on **Availability > Calendars** names it, it is counted on **Availability** in the
sidebar and listed on **Home**, and you get one email. Once a read works again, all of that goes
away.

If it doesn't clear up, connect the calendar again from its ⋮ menu, or turn off **Check for
conflicts** for it so it no longer blocks your times.

Your team's managers see that time on the team's **Availability** tab as **Calendar can't be
read**, with nothing about the calendar itself. A calendar that waits to be connected again is
shown there as **Calendar not checked** under your name instead: it no longer blocks your times.

## Set a destination calendar

New bookings are added to your destination calendar as events. When you connect your first writable calendar, MeetPad picks one automatically (the primary calendar if there is one).

1. Open **Availability > Calendars**.
2. Find the calendar you want to use.
3. Turn on its **Add bookings here** switch.

You have one destination calendar. To send a specific event type's bookings elsewhere, use **Add new bookings to** in that event type.

## Sync and conflicts

### How conflict detection works

When people view your booking page, MeetPad reads busy times from all calendars that check conflicts. To stay fast, results are cached: Google and Microsoft calendars are re-read at least every 2 minutes, CalDAV calendars and ICS feeds every 5 minutes by default. Just before a booking is made, the times are re-checked with data at most 30 seconds old.

### How booking sync works

When a booking is confirmed:
1. MeetPad creates an event on your destination calendar.
2. The attendees are added to the event.
3. The meeting location or video link is included.
4. If the booking is rescheduled, the calendar event is updated.
5. If the booking is cancelled, the calendar event is deleted.

**For team event types:** The event is written to the organizer's destination calendar only. Collective co-hosts are attendees of that event and get the calendar invitation by email; nothing is written to their own calendars.

If sync fails, the booking is marked **Calendar sync failed** in **Bookings**.

## Disconnect a calendar

1. Open **Availability > Calendars**.
2. Open the account's ⋮ menu, click **Disconnect** and confirm.

The account and its calendars are removed. If it held your destination calendar, another connected writable calendar becomes the destination, if you have one. Event types that sent bookings to one of its calendars go back to your default destination calendar.
