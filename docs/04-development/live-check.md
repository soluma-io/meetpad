# Live check

A short Playwright run that proves a running MeetPad works end to end: the health endpoints
answer, a test account signs in, a guest books on its booking page, the booking shows up under
Bookings and is cancelled again. It needs only the instance's URL and the test account: no
database access, no Mailpit, nothing started locally. Run it after every deploy and on a
schedule.

Last updated: 2026-12-06

## What it checks

1. `GET /api/health/ready` answers 200 with `status: "ok"`, and `GET /api/health/worker` answers
   200 (a worker wrote its heartbeat in the last two minutes; see
   [health checks](../03-architecture/self-hosting.md#health-checks)).
2. The test account signs in with its password at `/login`.
3. In a separate browser with no session, the guest opens the account's booking page, picks the
   first free day and time, and confirms with a unique name ("Live check 2026-12-06 10:15 a1b2").
4. The account opens **Bookings**, finds that booking, and cancels it from the booking's menu with
   the reason "Live check".

If a step after the booking fails, the run cancels the booking through the guest's own booking
page, so a failed run does not leave a meeting in the calendar.

The spec is `tests/live/live-check.spec.ts` with its own config, `playwright.live.config.ts`. The
normal E2E run (`npm run test:e2e`) reads only `tests/e2e` and never picks it up.

## The test account

Create an ordinary account on the instance for this, not a real person's account:

- It signs in with a password (not only through single sign-on), and its email is verified.
- It has a username and at least one event type that a guest can book straight away: no
  confirmation required, no email verification of the booker, and some availability in the next
  few weeks. Name it in `LIVE_CHECK_EVENT`, or make it the first one on the account's page.
- Every run sends a booking confirmation and a cancellation to the guest address and to the
  account. Use an address you own for both, and filter them into a folder; they also show that mail
  goes out.
- Leave booking limits per booker off for this event type: the check books with the same address
  every time.

## Running it

From a checkout of the release you run, with Node 24:

```bash
npm ci
npx playwright install --with-deps chromium
BASE_URL=https://cal.example.com \
LIVE_CHECK_EMAIL=live-check@example.com \
LIVE_CHECK_PASSWORD='…' \
npm run live-check
```

| Variable | Required | Meaning |
|---|---|---|
| `BASE_URL` | yes | The instance, as people reach it (`https://cal.example.com`) |
| `LIVE_CHECK_EMAIL` | yes | The test account's email |
| `LIVE_CHECK_PASSWORD` | yes | Its password |
| `LIVE_CHECK_EVENT` | no | Slug of the event type to book (`intro-call`); default the first on the account's page |
| `LIVE_CHECK_GUEST_EMAIL` | no | The guest's address; default `LIVE_CHECK_EMAIL` |

The command exits 0 when every step passed and non-zero otherwise, and prints the step that
failed. A failed run keeps a Playwright trace under `test-results/live/`; open it with
`npx playwright show-trace <file>`.

Keep the password out of shell history and crontabs: put the variables in a file readable only by
the user that runs the check, and load it with `set -a; . ./live-check.env; set +a`.

## Scheduling it

Every 15 minutes is enough to catch an outage before people do, and adds at most 96 test bookings
a day to the account (each one cancelled). A cron entry on a machine other than the server:

```cron
*/15 * * * * cd /opt/meetpad && set -a && . ./live-check.env && set +a && npm run live-check > /var/log/meetpad-live-check.log 2>&1 || curl -fsS -m 10 --data-binary @/var/log/meetpad-live-check.log https://alerts.example.com/meetpad
```

Replace the `curl` with whatever raises an alert for you (an uptime service's heartbeat URL, a
chat webhook, mail). With a heartbeat-style monitor, call its URL only on success instead
(`npm run live-check && curl -fsS <heartbeat URL>`), so a check that stops running also alerts.

A systemd timer, a CI schedule (for example a GitHub Actions workflow with `on: schedule`) or a
Kubernetes CronJob work the same way: check out the tag you run, install, set the variables from a
secret, run `npm run live-check`.

Keep the live check next to, not instead of, an uptime monitor on `/api/health` and
`/api/health/worker`: those answer in milliseconds and can be polled every minute.
