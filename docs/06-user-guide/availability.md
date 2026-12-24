# Availability

Control when people can book you by defining schedules and blocking off time when you're unavailable.

**Availability** has four tabs:

- **Schedules**: your weekly hours and date overrides.
- **Calendars**: the calendars checked for conflicts. See [Calendars](./calendars.md).
- **Time off**: days away, and the public holidays of your country.
- **Limits**: how much you can be booked over all your event types.

## Create or edit a schedule

A schedule is a set of weekly working hours in a specific time zone. You can have multiple schedules and assign them to different event types. Event types use your default schedule unless you pick another.

When you first open **Availability** (or create an event type), MeetPad creates a default schedule called "Working hours": Monday to Friday, 09:00–17:00, in your profile time zone.

### Add a new schedule

1. Click **Availability**, then **New schedule** in the top bar. Give it a **Name** (e.g., "Summer office hours") and a **Time zone**, and click **Create**. It starts with Monday to Friday, 09:00–17:00, and opens.
2. Under the weekly hours, turn a day on to make it available and set its start and end times. Add another time range to the same day, or copy a day's hours to other days with **Copy to other days**.
3. Click **Save** at the foot of the page. Everything on the page is saved at once; **Discard**, beside the note about unsaved changes, goes back to what was saved.

The new schedule can now be picked under **Availability schedule** when you edit an event type. If you don't pick one, the event type uses your **default** schedule.

### Edit an existing schedule

1. Click **Availability** and open the schedule from the list.
2. Change the **Name** or **Time zone** in the row under the top bar, or the weekly hours.
3. Click **Save**.

Event types using this schedule use the new hours right away.

### Set the default schedule

Your default schedule is marked **Default** in the list. To make another schedule the default:

1. Click **Availability**.
2. Open a schedule that isn't the default.
3. In the ⋮ menu of the top bar, click **Set as default**.

All event types without an explicit schedule use the default.

### Delete a schedule

Open a schedule that isn't the default and click **Delete** in the ⋮ menu of the top bar. Event types that used it fall back to your default schedule. The default schedule can't be deleted.

## Add a date override

Change your hours for specific dates, or mark a date as unavailable, in one schedule. For days when
nobody should book you at all, use [Time off](#take-time-off).

1. Click **Availability** and open the schedule.
2. Under **Date overrides**, pick a date in **Add an override for** and click **Add override**. The date starts with 09:00–17:00.
3. Tick **Unavailable all day** to block the entire day, or change the time ranges (**Add hours** adds another one).
4. Click **Save**.

The override replaces the normal weekly hours for that day. You can add up to 400 overrides per schedule, with up to 10 time ranges each.

### Remove a date override

Open the override's menu and click **Delete** (**Edit** changes its hours), then click **Save**.

## Take time off

On days away nobody can book you, whatever the event type or schedule. Bookings you already have
stay as they are.

1. Open **Availability > Time off** and click **+ Time off** in the top bar.
2. Pick the first day under **From** and the last day under **To**. Both count as whole days in your
   time zone. For a single day, the first pick fills in both.
3. If you like, pick a **Reason** and write a **Note**. The managers of your teams can read them.
4. If you like, pick a teammate under **Send people to**: someone in one of your teams (a private team
   only if you manage it) who can take
   your meetings. Your booking pages and your profile page then say until when you are away and link
   to their page. They never show your reason or your note. With **No one**, if the teammate's own
   page is off, or once they are no longer in a team you share, your pages show nothing of your time
   off: the days are just not bookable. If you are in no
   team, the field says who can add you to one.
5. Click **Save**.

Two entries can't overlap, and time off starts today or later. An entry that has already begun
keeps its first day; you can still change the rest of it, or delete it. To change or remove one,
use **Edit** or **Delete** in its ⋮ menu.

A manager of one of your teams can also add, change and remove days away for you, on the team's
**Availability** tab (see [Teams](./teams.md#time-off-for-a-member)) or through the
[API](./embedding-and-integrations.md#api-access). They appear in the same list, with **Added by**
and the manager's name, and you change or delete them like your own. Nobody is told by email when
a manager does this; the organization's audit log records it. A manager can also pick who to send
people to, from the teams they run; a teammate you picked from another of your teams stays when
they change your days. **No one** under **Send people to** takes a teammate off. A
teammate whose account was turned off, or who left your teams, can't be picked: an entry that
still names one asks for someone else, or no one, when it is saved again. Through the API, a
change that doesn't send `forwardToUserId` leaves the teammate as it is.

## Keep public holidays free

1. Open **Availability > Time off** and pick your **Country** under **Public holidays**.
2. The holidays of the next 12 months appear, each marked **Day off**: nobody can book you on that
   day.
3. Switch a holiday off to work that day. It then says **Working**, and people can book you.

Every change is saved at once. Pick **None** to stop keeping holidays free.

## Limit how much you can be booked

Under **Availability > Limits** you can set the most **Bookings** and the most **Booked minutes** per
day, week, month and year. They count all your event types together. Each field is saved as you
change it; leave one empty for no limit.

An event type can have [its own limits](./event-types.md#set-booking-and-duration-limits), and a team
can have limits too. The strictest one applies.

## How availability is calculated

When someone views your booking page for an event type, they see start times within:

1. **Your working hours** — from the event type's schedule (or your default), including date overrides.
2. **Minus busy time**, including:
   - Your existing bookings (plus any buffer before/after).
   - Events on connected calendars that are set to check for conflicts.
   - Your time off and the public holidays you keep free.
   - Slot holds: a time someone has picked and is filling in the form for is held for 5 minutes.
3. **Constrained by event type settings**, like:
   - **Minimum notice** — how soon before the start a booking can be made.
   - **Bookable** — how far ahead people can book (a number of calendar or business days, a date range, or indefinitely).
   - **Start times every (minutes)** — the step between possible start times.
   - **Limit booking frequency** — max bookings per day/week/month/year.
   - **Limit total booked time** — max booked minutes per day/week/month/year.
   - **Seats per time slot** — a time disappears when all seats are taken.
4. **Constrained by your own limits** under **Availability > Limits**, and by the team's for a team event type.

If a month has no available times, the booking page says "No times available this month. Try the next month."

## Troubleshoot your availability

If no times are showing for an event type, use the troubleshooter to see why: open **Availability** and click **Troubleshooter** in the ⋮ menu of the top bar.

1. Pick an **Event type** and a **Date** in the row under the top bar. Team managers can also pick the event types of the teams they manage and a **Host**.
2. The table updates as soon as you change one.

The table lists every possible start time on that day, its **Status**, and what it's **Because of** (for example the schedule, or the booking that blocks it).

Possible statuses:

- **Available** — the time can be booked (seated events show how many seats are left).
- **Outside your working hours** — Not in your schedule.
- **Date override** — A date override removes this time.
- **Too soon (minimum notice)** — Less than the required notice.
- **Outside the booking window** — Beyond how far ahead the event type can be booked.
- **Another booking** — Another booking takes this time.
- **Buffer around another booking** — The buffer before or after another booking.
- **Busy in a connected calendar** — An event on a connected calendar.
- **Held by someone filling in the form** — A slot hold is active.
- **Booking limit reached** — A booking frequency or total booked time limit is reached.
- **All seats taken** — Every seat of this time is booked.

If your schedule looks correct but times aren't showing, check:
1. Is the schedule's time zone the one you expect?
2. Are there unexpected date overrides or busy events on your calendar?
3. Does the event type's booking window reach far enough into the future?
