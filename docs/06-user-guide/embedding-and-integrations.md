# Embedding and Integrations

Embed your booking page on other websites and get notified of bookings via webhooks.

## Embed your booking page

Place your MeetPad booking page on your own website inline, as a popup, or behind a floating button.

The embed works with your profile, an event type, a team page or team event type, a dynamic group link, or a routing form. Visitors can see your availability and book you without leaving your site.

### Get the code from the embed builder

The easiest way: open **Event types** and choose **Embed** in an event type's ⋮ menu. For your whole booking page, open the ⋮ menu at the top of **Event types** and choose **Embed** under **Your booking page**. Team pages and team event types have **Embed** in their ⋮ menu, and a routing form has it on its **Share** tab.

The builder has a tab per embed type — **Inline**, **Floating button**, **Popup** and, for a single event type, **Email**. Pick the theme, brand color, layout (month, week or column), whether to hide the event details and optional prefill values; the live preview shows the real embed on a sample page. Then **Copy code** and paste it into your site. For sites that don't allow scripts, switch the inline code to **iframe** or a plain **Link**.

### Embed times in an email

In the builder's **Email** tab, pick up to 10 free times (browse the weeks, choose the time zone and 12/24-hour clock), add an optional message and click **Copy for email**, then paste into Gmail, Outlook or Apple Mail. Each time is a button that opens your booking page with that time already chosen; if someone else booked it in the meantime, the page opens that day and asks to pick another time. **Copy HTML** (or **Show HTML**) gives the raw source for email tools that take HTML.

The email is a snapshot: it lists the times free when you copied it.

### How to embed by hand

Add the embed script to your website HTML and a placeholder where the booking page should appear. Replace `https://cal.example.com` with your MeetPad address and `ada/intro` with `{username}/{event-slug}`:

```html
<div data-meetpad-inline="ada/intro"></div>
<script src="https://cal.example.com/embed.js" defer></script>
```

The frame's height follows the booking page automatically.

**Embed modes:**
- **Inline** — `<div data-meetpad-inline="ada/intro"></div>` shows the booking page inside your page.
- **Popup** — any element with `data-meetpad-link="ada/intro"` (e.g., a button) opens the booking page in a dialog when clicked.
- **Floating button** — call `Meetpad.floatingButton({ calLink: "ada/intro" })` to show a "Book a meeting" button in the bottom-right corner (or `position: "bottom-left"`).

The link (`calLink`) can be `username`, `username/event-slug`, `team/team-slug` or `team/team-slug/event-slug`, `user1+user2/event-slug`, or `forms/form-id`.

### Customize the embed

Add a `data-meetpad-config` attribute with JSON (or pass `config` in JavaScript), for example:

```html
<div data-meetpad-inline="ada/intro" data-meetpad-config='{"theme":"dark","brand":"#0f766e"}'></div>
```

Options include `theme` (`light`, `dark` or `auto`), `brand` (a hex color), `layout` (`month`, `week` or `column`), `hideDetails` (hides the event details column), prefill values such as `name`, `email`, `notes`, `duration`, `date` and booking question answers, and `utm_*` parameters.

### Booking links

Any booking link accepts `?layout=week` (or `month`, `column`), `?date=2026-10-02`, `?month=2026-10`, `?duration=45` and `?slot=` with an exact start time in UTC (for example `2026-10-02T07:00:00.000Z`), which opens the booking form on that time. Visitors can also switch between the month, week and column layouts themselves; on phones the page always uses the column layout.

Your website can also listen for events from the booking page, such as `bookingSuccessful`, with `Meetpad.on("bookingSuccessful", handler)`.

Embeds copied before the rename to MeetPad, with `data-opencalendar-*` attributes or `OpenCalendar.…` calls, keep working unchanged.

See the [Embeds reference](../03-architecture/embeds.md) for the JavaScript API, all options and events, auto-resize, and the framing policy.

## Webhooks

MeetPad sends an HTTP request to another service when bookings happen or routing forms are
submitted. Use webhooks to, for example, sync bookings to your CRM or trigger internal workflows.

Webhooks are set up by administrators, under **Settings > Integrations**, tab **Webhooks**
(see [Administration → Webhooks](./administration.md#webhooks)). A webhook covers the whole
organization, one team, one person's bookings or one event type. To see which webhooks receive
your bookings, open **Settings > Integrations**: **Webhooks that receive your bookings** lists each
one's scope and the server it sends to. Ask an administrator if one should not reach your bookings.

The events a webhook can send:
- **Bookings**: created, requested (needs confirmation), cancelled, rescheduled, declined,
  reassigned, no-show updated, location changed.
- **Meetings**: started, ended.
- **Routing forms**: submitted, submitted with no booking, fallback used.
- **Out of office**: created.

### Webhook payloads

When an event happens, MeetPad sends a POST request with a JSON body to your URL. The body contains:
- `version` (currently `1`), a delivery `id`, the `trigger` (e.g., `BOOKING_CREATED`) and `createdAt`.
- `payload` — for bookings, the booking details (title, status, start and end, time zone, location, event type, organizer, attendees, answers to booking questions, UTM parameters, no-show flags). A rescheduled booking's payload is the new booking and includes `rescheduledFromUid`, the uid of the original booking.

Each request has these headers:
- `X-Meetpad-Event` — the trigger.
- `X-Meetpad-Delivery` — the delivery id.
- `X-Meetpad-Signature` — `t=<unix seconds>,v1=<signature>`, where the signature is the hex HMAC-SHA256 of `<t>.<raw body>` with your signing secret.

The same three headers are also sent as `X-OpenCalendar-Event`, `X-OpenCalendar-Delivery` and `X-OpenCalendar-Signature`, so a receiver set up before the rename to MeetPad keeps working. These older names are deprecated; use the `X-Meetpad-*` headers for new receivers.

See the [webhook reference](../03-architecture/api-and-webhooks.md#webhooks) for payload schemas and signature verification.

### Retry and delivery log

A delivery succeeds when your endpoint answers with a 2xx status within 10 seconds. Redirects are not followed. If it fails, MeetPad retries automatically up to 10 times, with growing delays (starting at about a minute, and at most 6 hours apart). Deliveries to blocked addresses fail at once without retries.

Each webhook's page under **Settings > Integrations** shows its **Deliveries**, with time, trigger, status, response code, latency and number of attempts. For a delivery that finally failed, **Retry** in its ⋮ menu sends it again.

### Troubleshooting webhooks

- **Signature mismatch** — Check you use the current signing secret (after **Roll secret**, only the new one works) and sign the raw request body.
- **Timeout** — Make sure your endpoint responds within 10 seconds.
- **Delivery log shows errors** — Check the response code and your endpoint's logs.

## Apps

Apps such as your webmail can show your bookings and booking links, make meeting rooms for you,
and act on a booking the way you do here: accept or decline a request, cancel, ask the invitee for
a new time, mark a no-show.

An administrator installs an app once for the whole server, under **Settings >
Integrations**, tab **Apps** (see [Administration → Apps](./administration.md#apps)). You don't
connect it or copy any key: it works for you from your first sign-in. It acts as you, with what the
administrator allowed it to do, and never with administrator rights.

Open **Settings > Integrations** to see **Apps that may act for you** and when each last did.
Only an administrator can install, change or remove an app; ask one if an app should not reach
your account.

## API access

Apps use the REST API at `/api/v1`. They can read and change bookings, event types, schedules and
out-of-office entries, and read teams, routing forms and workflows, within the scopes the
administrator gave them and your own rights. The API describes itself in an OpenAPI document at
`/api/v1/openapi.json` (see the [API reference](../03-architecture/api-and-webhooks.md#openapi)).
There are no personal API keys.

## Third-party integrations

Currently, MeetPad integrates with:

- **Google Calendar** — Read busy times, add bookings, Google Meet links.
- **Microsoft 365 / Outlook** — Read busy times, add bookings, Microsoft Teams links.
- **CalDAV** (iCloud, Fastmail, Nextcloud and others) — Read busy times, add bookings.
- **ICS feeds** — Read busy times (read-only).
- **Zoom** — Create meeting links.
- **Jitsi Meet** — Create meeting links (no account needed).

Google, Microsoft and Zoom are available when your administrator has set them up. See [Calendars](./calendars.md) for connection instructions.

## Build custom integrations

Use webhooks, which an administrator adds, to connect MeetPad to other systems. Example use cases:

- Sync bookings to a CRM.
- Create a ticket in your support tool when a booking is made.
- Post a message to your team chat when a routing form is submitted.

See the [webhook reference](../03-architecture/api-and-webhooks.md#webhooks) for payloads and signature verification.

A service that should act for people (read and change their bookings) is installed as an app; see
[Apps and acting for a person](../03-architecture/api-and-webhooks.md#apps-and-acting-for-a-person).
