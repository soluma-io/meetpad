<div align="center">

# MeetPad

**Open scheduling you can host yourself.**<br>
Everything Cal.com does for scheduling, with no team or paid restriction.
No license keys, no telemetry.

[![CI](https://github.com/soluma-io/meetpad/actions/workflows/ci.yml/badge.svg)](https://github.com/soluma-io/meetpad/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/soluma-io/meetpad)](https://github.com/soluma-io/meetpad/releases)
[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](./LICENSE)
[![Docker image](https://img.shields.io/badge/docker-ghcr.io-2496ED?logo=docker&logoColor=white)](https://github.com/soluma-io/meetpad/pkgs/container/meetpad)

[Quick start](#quick-start-self-hosting) · [Features](#features) · [User guide](./docs/06-user-guide/README.md) · [Self-hosting](./docs/03-architecture/self-hosting.md) · [Changelog](./CHANGELOG.md)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/dashboard-dark.png">
  <img alt="MeetPad Home: the sidebar, a greeting with today's meetings and the week's numbers, what needs you (requests to confirm, connecting a calendar), your booking page link, and the next meetings grouped by day" src="docs/images/dashboard.png" width="100%">
</picture>

</div>

> Based on OpenCalendar by Kudret Yılmaz, changed by Soluma, 2026-12-04.
> See [NOTICE](./NOTICE) and [what changed](./CHANGELOG.md#010---2026-12-04).
>
> **LibreCal is now MeetPad.** Same app, same data: an existing LibreCal install switches by
> changing the image name to `ghcr.io/soluma-io/meetpad` ([how](./CHANGELOG.md#0120---2026-12-07)).

## Why MeetPad

MeetPad's purpose is open scheduling: everything Cal.com does for scheduling, with no team
or paid restriction. Round robin, collective events, routing forms, workflows, webhooks, embeds and
an API are all in the one free, self-hostable code base, for one person or a whole organisation.

- **Everything is in the open core.** Round robin, collective and managed event types, routing forms, workflows and webhooks are included. Nothing sits behind a paywall.
- **Self-host first.** One Docker image plus PostgreSQL, with no Redis. Configuration is at runtime, migrations run automatically, and health endpoints and Prometheus metrics are built in.
- **Your data stays yours.** AGPL-3.0, no license keys and no telemetry. Calendar credentials are encrypted at rest.
- **Accessible.** Built to WCAG 2.2 AA and checked with axe in the end-to-end suite, with light and dark themes and layouts that work down to phone width.

## A booking page people enjoy

Invitees see times in their own time zone, choose a duration and book in a few clicks. They can switch between **month**, **week** and **column** layouts.

<table>
  <tr>
    <td width="50%"><img alt="Booking page in month layout: the event details and length on the left, a month calendar with a day picked and its free times beside it" src="docs/images/booking-page.png"></td>
    <td width="50%"><img alt="Booking page in week layout: a column of free times under each weekday" src="docs/images/booking-week.png"></td>
  </tr>
  <tr>
    <td align="center"><sub>Month layout: pick a day, then a time</sub></td>
    <td align="center"><sub>Week layout: the whole week at a glance</sub></td>
  </tr>
</table>

## Run your day from one place

<table>
  <tr>
    <td width="50%"><img alt="Upcoming bookings with filters for event type, team and date, rows grouped by day, and one booking open in a sheet on the right" src="docs/images/bookings.png"></td>
    <td width="50%"><img alt="Event types with All, Active, Hidden and Off counts, an owner filter and search, each row with its link, length, location, an on/off switch and a menu" src="docs/images/event-types.png"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Bookings</b>: accept requests, reschedule, cancel, mark no-shows</sub></td>
    <td align="center"><sub><b>Event types</b>: durations, locations, questions, limits, private links</sub></td>
  </tr>
</table>

<img alt="Availability: a schedule's weekly hours with a switch per day, date overrides, and a week-at-a-glance chart" src="docs/images/availability.png" width="100%">
<p align="center"><sub><b>Availability</b>: weekly hours, date overrides, several schedules, and a troubleshooter that explains why a time is or isn't offered</sub></p>

## Embed it anywhere, even in an email

Open **Embed** on any event type, your profile, a team or a routing form. Pick inline, a floating button or a popup, adjust the theme, brand color and layout, and watch a live preview before you copy the code.

<table>
  <tr>
    <td width="50%"><img alt="The Embed sheet beside the event types list: inline, floating button, popup and email tabs, size, theme, brand color and layout settings, and Copy code" src="docs/images/embed-builder.png"></td>
    <td width="50%"><img alt="The Email tab of the Embed sheet: times picked from a week of days, a message, and a preview of the email with a button per time" src="docs/images/email-embed.png"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Embed</b>: a sheet beside the list, with inline, floating button and popup code</sub></td>
    <td align="center"><sub><b>Email embed</b>: paste free times into Gmail or Outlook; each one opens the booking form on that time</sub></td>
  </tr>
</table>

```html
<div data-meetpad-inline="alex/demo"></div>
<script src="https://cal.example.com/embed.js" async></script>
```

## On your phone, too

<table>
  <tr>
    <td align="center" width="50%"><img alt="Home on a phone: one bar with the menu button, the checklist and the tiles two by two" src="docs/images/mobile-dashboard.png" width="280"></td>
    <td align="center" width="50%"><img alt="Booking page on a phone: the event details, then a strip of open days" src="docs/images/mobile-booking.png" width="280"></td>
  </tr>
</table>

## Features

- **Booking pages.**
  - Time-zone detection, several durations and month, week or column layouts.
  - Locations: in person, phone, link, Jitsi, Google Meet, Microsoft Teams and Zoom.
  - Booking questions with URL prefill, seats and recurring bookings.
  - Requires-confirmation, limits, single-use links and cancellation policies.
- **Availability.**
  - Weekly hours and date overrides.
  - Connected calendars: Google, Microsoft 365, CalDAV (such as iCloud, Fastmail or Nextcloud) and ICS feeds.
  - A troubleshooter that explains *why* a time is or isn't bookable.
- **Teams.**
  - Collective and round-robin event types, with weights, priority and fixed hosts.
  - Managed event types with locked fields.
  - Dynamic group links, a team availability view and routing forms.
- **Automation.** Email notifications with calendar invites, reminder workflows, and signed webhooks with retries and a delivery log.
- **Embeds.**
  - An embed builder with a live preview: inline, popup, floating button, iframe and link.
  - An email embed with time links.
  - Versioned `postMessage` events and auto-resize.
- **Self-host first.**
  - One Docker image plus PostgreSQL (no Redis), with runtime configuration.
  - Automatic migrations, health endpoints and Prometheus metrics.
  - AGPL-3.0, no license keys, no telemetry.

## Quick start (self-hosting)

```bash
git clone https://github.com/soluma-io/meetpad.git && cd meetpad
cp .env.example .env   # set APP_URL, AUTH_SECRET, ENCRYPTION_KEY, POSTGRES_PASSWORD and SMTP
MEETPAD_IMAGE=ghcr.io/soluma-io/meetpad:0.33 docker compose up -d --no-build
```

An existing installation keeps its database names and environment variables, and embeds, webhook
receivers, API apps and links written for OpenCalendar or LibreCal keep working, so it switches by
changing only the image ([renamed internal names](./docs/03-architecture/self-hosting.md#renamed-internal-names)). The app listens on `127.0.0.1:3000`. Put a TLS reverse proxy (e.g. Caddy) in front and create your account right away: the first account becomes the administrator. Full guide: [self-hosting](./docs/03-architecture/self-hosting.md).

**Coolify:** paste [`deploy/coolify/meetpad.yaml`](./deploy/coolify/meetpad.yaml) into a *Docker Compose Empty* resource, set your SMTP values and deploy. Coolify generates the secrets and the domain ([details](./docs/03-architecture/self-hosting.md#coolify)).

## Documentation

- [User guide](./docs/06-user-guide/README.md): using MeetPad
- [Self-hosting](./docs/03-architecture/self-hosting.md): install, configure, upgrade, back up
- [Webhooks](./docs/03-architecture/api-and-webhooks.md#webhooks) and [embeds](./docs/03-architecture/embeds.md): reference
- [Security](./docs/03-architecture/security.md) · [Changelog](./CHANGELOG.md) · [Roadmap](./docs/05-roadmap/roadmap.md)
- Everything else (research, requirements, architecture, ADRs): [`docs/`](./docs/README.md)

## Development

```bash
npm install
npm run services:up   # PostgreSQL, Mailpit and a CalDAV server in Docker
cp .env.example .env  # then set AUTH_SECRET and ENCRYPTION_KEY
npm run db:migrate
npm run dev
```

- **Tests:** `npm test` runs the unit and integration suites (needs Docker for Testcontainers). `npm run test:e2e` runs Playwright.
- **README screenshots:** `npm run screenshots` fills a demo account with sample data and rewrites `docs/images/`.
- **More:** [setup](./docs/04-development/setup.md), [testing](./docs/04-development/testing.md) and [CONTRIBUTING.md](./CONTRIBUTING.md).

Tech stack: Next.js 16 (App Router) · React 19 · TypeScript · PostgreSQL 16 + Drizzle · Better Auth · pg-boss · Tailwind CSS 4 + shadcn/ui · Vitest + Playwright.

## Security

Please report vulnerabilities privately; see [SECURITY.md](./SECURITY.md).

## License and credit

MeetPad is based on [OpenCalendar](https://github.com/kudretyilmazz/opencalendar) by Kudret Yılmaz,
changed by Soluma (2026-12-04), and was called LibreCal up to version 0.11; see [NOTICE](./NOTICE).

[GNU Affero General Public License v3.0](./LICENSE). If you run a modified version as a service, you must offer its source to your users. Set `SOURCE_URL` to your fork; the page footer and the `/about` page link to it (admins can hide the footer link, but `/about` always offers the source).
