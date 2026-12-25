# Event Types

Event types are bookable meeting templates. You can have multiple event types with different durations, locations, questions, and policies.

## Create an event type

1. Click **Event types** in the sidebar, then **+ Event type** in the top bar.
2. Enter a **Title** (e.g., "30-min intro call"). The **URL** is filled in from the title; you can change it.
3. Set the **Default duration (minutes)** (5–720).
4. Optionally add a **Description**. It supports Markdown (bold, italic, code, links, lists and headings).
5. Optionally add a location under **Locations** (see [Add a location](#add-a-location)).
6. Click **Save** at the foot of the page. The editor opens on **Basics**, with every other setting.

New event types are turned on. People can book them once your email is verified and you have a username.

New event types start with these defaults: 2 hours minimum notice, bookable up to 60 calendar days ahead, up to 5 additional guests, and a "24-hour reminder" workflow.

## Edit an event type

Click an event type in the list to open its editor. The sidebar becomes the editor's: **Back to
Event types** at the top, a search over the settings, then the sections in four groups, each at its
own address (e.g. `/event-types/<id>/limits`). On a phone they are in the menu.

| Group | Section | Holds |
| --- | --- | --- |
| Setup | **Basics** | Title, description, URL, durations, locations, the calendar new bookings go to |
| | **Availability** | The availability schedule and the calendars checked for conflicts |
| Booking experience | **Booking form** | One name field or first and last name; questions after name and email; how many guests a booker may add |
| | **Confirmation** | The event's name in calendars; a page to send bookers to after booking; a reply-to address for the booker's emails |
| | **Appearance** | The layout the booking page opens in; the first day of its week; a fixed time zone for times |
| | **Payments & seats** | A price to pay when booking; several bookers per time |
| | **Recurring** | Weekly or monthly repeats a booker can book at once |
| Policies | **Limits & buffers** | Buffers, minimum notice, start times, how far ahead, booking and time limits, only the first free time of each day |
| | **Reschedule & cancel** | Whether invitees can cancel or reschedule online, until when, and who must give a reason to cancel |
| | **Privacy & security** | Requires confirmation, who can book (email domains), confirming the booker's email with a code, hiding your email, leaving notes out of calendar events, single-use links |
| Automation | **Apps** | The calendar and meeting accounts it uses |
| | **Workflows** | Reminder and follow-up emails |
| | **Webhooks** | The webhooks told about its bookings (an admin adds them under Settings > Integrations) |

A team event type has **Hosts** (or **Assignment**, for a managed one) under Setup instead, and no
Recurring or Workflows. Older links to the editor (`?section=…`) still open the right section.

Your copy of a team's managed event type opens in the same editor. What the team's template sets is
shown but off, with one line at the top of the section: "Set by the team's template. Sales's managers can
change it." Everything else is yours to change and save, and a section with nothing locked says so. The
**URL** always follows the template. You can turn your copy off, but only the team's managers can
delete or duplicate it. See [Managed](./teams.md#managed).

Beside the settings, a **live preview** shows what bookers see as you type: the booking page, the
filled-in form under **Booking form**, and the confirmation page under **Confirmation** and
**Reschedule & cancel**. Times come from the last save. On a narrow screen, switch between
**Settings** and **Preview** above the settings.

What you change stays while you move between sections; the bar at the foot of the settings says
**Unsaved changes**, and its **Save** saves every section at once (a team's hosts too). A section
holding a value that was refused gets a red dot in the sidebar. The top bar has the **Hidden**
switch (see [Hidden event types](#hidden-event-types)) and a ⋮ menu with **Preview page**,
**Embed**, **Copy link**, **Duplicate** and **Delete**.

## Manage your event types

On **Event types**, each event type has a switch: turn it off and the event type disappears from
your booking page and can't be booked, with its settings kept; turn it on to make it bookable
again. Its ⋮ menu has:

- **Copy link** — Copies the booking page's address.
- **Edit** — Opens the editor.
- **Embed** — Code to put it on your website (see [Embedding](./embedding-and-integrations.md)).
- **Duplicate** — Copies it to a new event type.
- **Move up** and **Move down** — Change the order on your booking page.
- **Delete** — Removes it after asking. This isn't possible while it has upcoming bookings; turn it off instead, or cancel those bookings first. Paid bookings deleted with it are settled first ([details](bookings.md#paid-bookings)).

## Durations

### Set multiple durations

Some meetings might be 30 minutes or 1 hour, and you want the booker to choose.

1. In the editor, under **Basics**, turn on **Allow multiple durations** and tick durations under **Also let bookers choose** (15, 20, 30, 45, 60, 90 or 120 minutes).
2. Click **Save**.

The booking page shows a **Duration** choice with all options.

### Start times

By default, start times are spaced by the meeting duration. For example, with a 30-minute meeting and start times every 15 minutes, the booker sees 09:00, 09:15, 09:30, 09:45, etc.

To change it:
1. In the editor, under **Limits & buffers**, set **Start times every (minutes)** (5–720). Leave it empty to use the meeting duration.
2. Click **Save**.

## Buffers and timing

### Add before/after buffers

A buffer is time before or after a booking that is blocked on your calendar but isn't part of the meeting.

1. In the editor, under **Limits & buffers**, set **Buffer before (minutes)** and/or **Buffer after (minutes)** (0–240).
2. Click **Save**.

Example: a 30-minute meeting with a 10-minute after-buffer blocks 40 minutes of your time.

### Minimum notice

Prevent bookings that are too close to the start time.

1. Under **Limits & buffers**, set **Minimum notice** as a number of minutes, hours or days (up to 365 days).
2. Click **Save**.

Example: with 4 hours' notice, a booker at 09:00 can't book a time before 13:00.

### Booking window

Control how far in the future bookings can be made.

1. Under **Limits & buffers**, choose **Bookable**:
   - **Up to N calendar days ahead** — e.g., the next 60 days.
   - **Up to N business days ahead** — weekends are not counted.
   - **Within a date range** — set **From** and **To** dates.
   - **Indefinitely** — no limit.
2. For the first two, enter the number of **Days** (1–730).
3. Click **Save**.

## Add a location

Each event type can have several locations; with more than one, the invitee chooses when booking. Each location type can only be added once.

### Supported location types

- **In person** — Enter an address.
- **Phone call (invitee calls you)** — Enter your phone number in international format (e.g., +90 555 123 4567).
- **Phone call (you call the invitee)** — Invitees enter their phone number when booking.
- **Custom meeting link** — Enter an http(s) link.
- **Video call** — Only when your administrator has set up the instance's own meeting server; it may have another name there. A room is created for every booking.
- **Jitsi Meet** — A unique Jitsi room is created for every booking.
- **Google Meet** — Requires Google Calendar connected and set as the destination calendar; a link is created per booking.
- **Microsoft Teams** — Requires Microsoft 365 connected and set as the destination calendar; a link is created per booking.
- **Zoom** — Requires a connected Zoom account; a link is created per booking.

To add a location:
1. In the editor, under **Basics** → **Locations**, choose a type in **Add a location** and click **Add**. A location's remove button takes it off again.
2. Enter the address, phone number or link if the type needs one.
3. Click **Save**.

Meeting links appear on the booking's confirmation page and in the confirmation email.

## Booking questions

Ask custom questions on the booking form to gather information (e.g., "What's your company name?", "How did you hear about us?"). Name and email are always asked.

1. In the editor, under **Booking form**, choose a type in **Add a question** and click **Add question**:
   - Short text, Long text, Number, Email, Phone, Link (URL)
   - Dropdown, Multiple choice (dropdown), Radio buttons, Checkboxes — need options
   - Yes / no
2. Enter the **Question** ("Company name").
3. Check the **Identifier** (e.g., `company`). It is used for URL prefill and webhooks.
4. For option-based types, enter the **Options (one per line)** (up to 30).
5. Tick **Required** if needed, or **Hidden (prefill only)** for a question that is only filled from the URL (hidden questions can't be required).
6. Click **Save**.

To ask for the booker's first and last name in two fields instead of one name, tick **Ask for first and last name** at the top of **Booking form**. Prefill links can then use `firstName` and `lastName` (a `name` is split at its first space).

Use the arrows next to a question to reorder it, and its remove button to delete it. You can add up to 30 questions. Answers are shown with the booking in **Bookings** and in the host's emails. You can prefill answers with URL parameters named after the identifier (e.g., `?company=acme`), and the booker's details with `name`, `email` and `notes`.

### Reserved identifiers

You can't use these question identifiers: `name`, `email`, `notes`, `guests`, `phone`, `duration`, `date`, `month`, `slot`, `embed`, `reschedule`, `token`, `link`.

## Set booking and duration limits

Limit how many bookings or booked minutes an event type accepts per day, week, month, or year.

1. In the editor, under **Limits & buffers**, set:
   - **Limit booking frequency** — max bookings per period (e.g., 2 per day).
   - **Limit total booked time** — max booked minutes per period (e.g., 480 per week).
2. Leave a field empty for no limit.
3. Click **Save**.

Example: to allow at most 40 hours a week, set **Minutes per week** to 2400.

## Enable seats

Seats let several people book the same time slot (group events, workshops). The time stays available until all seats are taken, and the booking page shows how many seats are left.

1. In the editor, under **Payments & seats**, set **Seats per time slot** (e.g., 4). Leave it empty for 1:1 meetings.
2. Optionally tick **Attendees can see each other**.
3. Click **Save**.

**Limitations:**
- Seats can't be combined with recurring bookings or requiring confirmation.
- Booked seats can't be rescheduled; cancel the seat and book again instead.
- Team event types don't have seats.

## Recurring bookings

Let bookers reserve a series of meetings in one go (weekly or monthly).

1. In the editor, under **Recurring**, set **Recurring bookings** to **Invitees can book weekly repeats** or **Invitees can book monthly repeats**.
2. Set **Maximum occurrences** (2–52).
3. Click **Save**.

The booking form shows a **Number of occurrences** choice, from **Just this once** up to the maximum. The series starts at the time the booker picked.

**Limitations:** A recurring series can't be rescheduled as a whole; cancel one or all remaining occurrences instead. Team event types don't have recurring bookings.

## Require confirmation

New bookings stay pending until you accept them. Pending bookings keep their time blocked.

1. In the editor, under **Privacy & security**, tick **Requires confirmation**.
2. Optionally set **Only when the booking starts within (hours)**. Bookings that start later than that are confirmed right away. Leave it empty to always require confirmation.
3. Click **Save**.

You get an email with **Accept** and **Decline** links, and pending requests appear in **Bookings** → **Unconfirmed**. Click **Accept**, or **Decline…** and then **Decline booking**.

## Policies

These settings are in the **Reschedule & cancel**, **Confirmation** and **Appearance** sections.

### Cancellation and rescheduling

1. Under **Reschedule & cancel**, set any of:
   - **Invitees can't cancel online** — hides self-service cancelling. This also turns off online rescheduling.
   - **Invitees can't reschedule online** — hides self-service rescheduling.
   - **No self-service changes within (hours of the start)** — invitees can't cancel or reschedule online within this many hours of the start.
   - **Cancellation reason** — optional for everyone, or required from the booker, the host, or both. Whoever must give one cannot cancel with the field left empty (this also applies to the REST API, which acts as the host). A seat holder giving up their seat is asked like the booker, and you get their reason in the email.
2. Click **Save**.

### Reply-to address

Under **Confirmation**, set **Reply-to address** to have the booker's replies (to confirmations, reminders, cancellations and reschedule requests) go to that address instead of to the host. It is used even when **Hide my email address from bookers** is on. Emails to the host still reply to the booker.

### Booking page layout and week

Under **Appearance**, **Opens in** picks the layout the booking page shows first (month, week or column); bookers can still switch, and a link with `?layout=` still wins. **Week starts on** sets the first day of the week on the booking page; by default it follows the host's own setting.

### Redirect after booking

Send bookers to your own page after they book (e.g., a thank-you page).

1. Under **Confirmation**, set **After booking, redirect to** to an https:// address.
2. Optionally tick **Add booking details to the redirect URL** to add uid, title, start, end, status, type, name and email as query parameters.
3. Click **Save**.

### Only the first free time of each day

Under **Limits & buffers**, tick **Only the first free time of each day** to offer one time per day: the earliest that is free, counted in the host's schedule time zone (for a team, the first fixed host's, or the first host's). A later time on the same day cannot be booked, even with a direct link.

### Confirm the booker's email

Under **Privacy & security**, tick **Confirm the email with a code**. The first press on **Confirm** emails the booker a code; the booking is made once they enter it. A code is used up only by a booking that is made: if the booking is refused (the time was just taken, say), the booker can try again with the same code. Rescheduling through the booking's own link does not ask again.

### Leave notes out of calendar events

Under **Privacy & security**, turn on **Leave the booker's notes out of calendar events** to keep what the booker wrote under **Notes** out of the calendar event written to your calendars and the invitation attached to emails. The notes stay in MeetPad and in the email text.

### Lock time zone

Show times in a fixed time zone, instead of the booker's own time zone.

1. Under **Appearance**, set **Always show times in** to a time zone (e.g., `Europe/Istanbul`), or keep **The invitee's time zone**.
2. Click **Save**.

### Custom event name

Change the booking's title, used in calendars and emails.

1. Under **Confirmation**, set **Event name in calendars**.
2. Use variables: `{event}` (event type title), `{host}` (host name), `{attendee}` (booker name), `{location}`. When empty, the name is `{event} between {host} and {attendee}` (`{event} with {host}` for seats), worded in each reader's language. A name you set is used as you typed it.
3. Example: `{attendee}'s {event} with {host}`.
4. Click **Save**.

## Payment

Ask bookers to pay a fixed price before their booking is confirmed. They pay on Stripe's checkout
page; the money goes to the server's Stripe account.

Payments must be set up for the server first: an administrator connects Stripe under
**Settings > Payments** (see [Administration](./administration.md#payments)). Until then, an
event type can't ask for a price.

1. In the editor, open the **Payments & seats** section and turn on **Require payment**.
2. Enter the **Price** and choose its **Currency**. The price applies to every duration of the event
   type. Each currency has a smallest amount Stripe can charge (for example €0.50 or $0.50).
3. Under **Refund when the booker cancels**, choose:
   - **Full refund** (the default).
   - **No refund**.
   - **Depends on notice**: a full refund up to a number of hours before the start, and a
     percentage of the price after that (for example: full refund up to 24 hours before, 50 % after).
4. Click **Save**.

To make the event type free again, turn off **Require payment** and save. Bookings that were already paid keep
their payment.

**What bookers see.** The booking page shows the price, and the form's button reads **Continue to
payment**. After paying on Stripe they come back to their booking's page. Their booking holds the
time while they pay: 15 minutes unless the server's administrator set another hold time. If they
don't pay in time, the time is released and nobody gets an email about it. Until then their
booking page says the booking is awaiting payment, with a **Pay now** link.

**How it works with other settings.**

- **Requires confirmation**: the booker pays first; then the request waits for you. If you decline
  it, the booker gets the full price back.
- **Refunds**: your refund policy applies only when the booker cancels. When you cancel a paid
  booking, the booker always gets the full price back. Refunds are sent automatically to the card
  or account they paid with.
- **Rescheduling** a paid booking keeps the payment; nobody pays twice. A booking still awaiting
  payment can't be rescheduled.
- **Payment methods**: cards and wallets such as Apple Pay, Google Pay and Link, as enabled in the
  server's Stripe account. Methods that take days to settle (bank debits, vouchers, bank transfers)
  aren't offered, because the time is held only briefly.
- **Bookings you make for someone** (for example through the REST API) are not charged.
- **Limitations:** a paid event type can't have seats and can't be recurring. People and teams
  can't connect their own Stripe accounts: one account takes the payments for the whole server.

## Single-use links

Create links that can each book this event type once.

1. Save the event type, then open the **Privacy & security** section of its editor; single-use links are listed under its settings.
2. Click **New link**. A sheet opens.
3. Optionally set **Expires on (optional)**.
4. Click **Create**.

Links are listed with their status (**Unused**, **Used** or **Expired**); in a link's ⋮ menu, **Copy link** copies an unused link and **Delete** removes it. To require such a link, tick **Only bookable with a single-use link** under **Privacy & security** and save. Single-use links are for personal event types only.

## Workflows and reminders

Automatically send emails when bookings change or before/after meetings (e.g., a reminder 24 hours before the meeting).

1. In the editor, open the **Workflows** section.
2. Click **New workflow**. A sheet opens.
3. Enter a **Name** and choose **When**: **When a booking is confirmed**, **When a booking is cancelled**, **When a booking is rescheduled**, **Before the event starts** or **After the event ends**. For the last two, set **Minutes before** or **Minutes after**.
4. Choose **Send to**: **Me (the host)**, **Attendees**, or **A fixed email address**.
5. Enter the **Subject** and **Message**. You can use variables such as `{event_name}`, `{host_name}`, `{attendee_name}`, `{date}`, `{time}`, `{timezone}`, `{location}`, `{booking_url}`, `{cancel_url}` and `{reschedule_url}`; the full list is shown under the message.
6. Click **Save workflow**.

Each workflow in the list has a switch to turn it on or off, and a ⋮ menu with **Edit** and **Delete**. Every new event type starts with a "24-hour reminder" workflow sent to attendees. Times in the emails are shown in each recipient's time zone. A fixed address or phone number has no time zone of its own here: its emails and texts use the host's (for a form, its owner's) time zone, language and 12- or 24-hour clock, and `{timezone}` names that zone. A routing form's submitter gets the time zone and language their browser had when they sent the form, as an attendee does; when those weren't sent (or a response is older than MeetPad 0.54.0), they get the form owner's. For the routing form triggers the editor offers only what a submission fills in: `{event_name}` (the form's name), `{attendee_email}`, `{answer:<key>}`, `{answers}`, `{date}`, `{time}` and `{timezone}`. A new workflow starts with the reminder's text. Until you change the subject or message, they follow **When**: each trigger has a short text that is true for it, such as "Confirmed: …" when a booking is confirmed or "Cancelled: …" when it is cancelled, and only **Before the event starts** is a reminder. The texts for a cancelled or declined booking have no link, since there is nothing left to open. For a routing form trigger the text lists the answers. A subject or message you edited stays as you wrote it, and a saved workflow keeps its text when you change **When**. When a saved workflow without minutes moves to **Before the event starts** or **After the event ends**, its minutes start at 1440 (one day), as a new workflow's do. `{event_name}` is the booking's name as calendars show it, set by the event type's **Event name in calendars** (by default the event type's title, "between", the host and "and" the attendee, such as "Intro call between Hana and Bob"), so the texts MeetPad writes give the host a line of their own instead of adding "with <host>" to it. In a text MeetPad wrote, a line made of a label and one variable, such as "Location: {location}", is left out when the booking has nothing for it; in a text you wrote, it shows a dash. A text that already uses another variable still shows what it did: `{end_time}` the submission's time, the others nothing or a dash. A routing form's emails have no button, since nothing was booked. The one exception is the email to the form's owner, which has a **Responses** button that opens the form's responses while the owner can still open them (their own form, or a team's form when they still manage the team). An event type's workflow can't run on a routing form, so its **When** list doesn't offer those triggers; a team's workflow can. In an email to a fixed address, `{booking_url}` is the booking's read-only page, as in a text to a fixed number: it carries no token, and `{cancel_url}` and `{reschedule_url}` show a dash.

**Note:** If you change a workflow, already-scheduled reminders aren't moved; they re-check the booking but keep their original send time.

## Hidden event types

Hide an event type from your booking page but still allow bookings via its direct link.

1. In the editor, turn on **Hidden** in the top bar.
2. Click **Save**.

The event type won't appear on `/{username}` but is still bookable at `/{username}/{slug}`. Use single-use links for more control.
