# Bookings

Manage bookings from both sides: the booker's scheduling flow and your host dashboard.

## The booker's flow

A person visiting your booking page goes through this flow:

1. **Pick an event type** — From your public profile at `/{username}`.
2. **Choose a date** — The calendar shows one month; days with at least one available time can be clicked.
3. **Choose a time** — Times are shown in the booker's detected time zone. They can change it in the **Time zone** field and switch between **12h** and **24h**.
4. **See the event details** — Your name, the event title, duration, locations and description are shown next to the calendar.
5. **Fill in the form** — Their name and email, optionally guests (up to the event type's limit) and notes, and answers to any booking questions you configured. Then they click **Confirm booking** (or **Request booking** if the event type requires confirmation).
6. **Confirmation page** — After booking, they see "You are scheduled" (or "Waiting for the host to confirm") with:
   - The date and time in their time zone.
   - **Add to calendar** links: **Google**, **Outlook** and **Apple / .ics**.
   - **Reschedule** and **Cancel booking** buttons, when allowed by the event type.

The booker, their guests and you receive a confirmation email with a calendar invitation (.ics). The booker's email contains their personal manage link.

For a [paid event type](./event-types.md#payment), the button in step 5 reads **Continue to
payment**. The booker pays on Stripe's checkout page and comes back to their booking's page, which
shows the booking confirmed (or waiting for you, if you confirm bookings) and a **Payment** row with
the amount paid. Emails go out only once the payment is confirmed.

## Your booking dashboard

View, manage, and respond to all bookings.

### Access your bookings

Click **Bookings** in the sidebar. Its number is the **Unconfirmed** tab's count: the requests waiting for your
decision. The page opens on **Upcoming**. Times are shown in your time zone, named on the first line of the list. The
**Troubleshooter** and **Download a report** are in the ⋮ menu of the top bar.

### Booking tabs

The row under the top bar holds four tabs. **Upcoming** and **Unconfirmed** show how many bookings they hold (all of
them: filters narrow the list, not the counts). Each
tab has its own address (for example `/bookings?tab=past`), so reloading the page or going back keeps it, and
switching tabs keeps your filters.

- **Upcoming** — Bookings that haven't ended yet, including requests still waiting for your decision and [bookings awaiting payment](#paid-bookings). You can cancel them or ask the invitee to pick a new time.
- **Unconfirmed** — Pending booking requests waiting for your approval (if you turned on **Requires confirmation**). Accept or decline them here.
- **Past** — Bookings that have ended. Mark no-shows if needed.
- **Cancelled** — Cancelled, declined and rescheduled bookings.

On a phone the tabs scroll sideways.

### Filter bookings

Click **Filter** at the right of the tab row (on a phone, the funnel icon). It opens three filters:
- **Event type** — Show only bookings for one of your event types.
- **Team** (when you're in a team, and always for an administrator) — **Personal and team**, **Personal only**, or one
  team. For a team you're only a host in, it narrows the list to your bookings of that team; for a team you run
  (an administrator runs every team, a manager the teams they manage) it lists every host's bookings of it. See
  [A team's bookings](#a-teams-bookings).
- **Date** — Show bookings in a date range: pick the first and last day, then click **Apply**.

An event type or team applies as soon as you pick it. Each filter in use shows as a chip in a line under the tabs,
such as **Event type: Intro call**, and **Filter** shows how many are set. Click a chip's **×** to remove that
filter, **Add filter** to set another, or **Reset** to remove them all.

Bookings are grouped by day (**Today**, **Tomorrow**, then the date). Each row shows the time, the
event and the invitee, the location, and badges such as **Needs confirmation**, **Awaiting payment**, **New time
requested**, **Recurring**, the number of guests and **Calendar sync failed** (the booking couldn't
be written to your calendar).

Bookings of team event types (collective, round robin, and your copies of a managed event type) carry a badge with the team's name, here and on **Home**, and the **Team** filter counts them as the team's, not as personal. You see the team bookings you host: every collective booking of an event type you're a host of, and the round-robin bookings assigned to you.

### A team's bookings

Administrators and a team's managers can see all of that team's bookings, whoever hosts them. Click **Filter**
and pick the team under **Team**. The chip reads **Team: Sales, all hosts**, the tabs count the team's
bookings, and the event type filter offers the team's event types. Each row adds a line such as **Hosted by
Ada Lovelace, Grace Hopper**, and the booking's sheet lists its **Hosts**.

In the ⋮ menu of a booking's sheet you can:
- **Cancel booking**, for an upcoming booking.
- **Mark no-show**, for a past booking; the host is named, such as **Ada Lovelace (host)**.
- **Reassign**, for a round-robin booking or request that hasn't started (not one still awaiting payment), when
  another host of its event type is in the team. Choose the **New host** (a host who is busy then shows as **(busy)** and can't be picked) or **Pick
  automatically**, add an optional reason, and click **Reassign**. A pending request just changes hands; a
  confirmed meeting emails the attendees and both hosts and moves the calendar event.

Accepting or declining a request, asking for a new time and joining the call stay with the booking's hosts.
Remove the team filter to go back to your own bookings.

### Download a report

**Download a report** in the top bar's ⋮ menu opens a sheet that downloads a CSV file of your bookings, to open in
a spreadsheet. Pick a **Report**:
- **Bookings over time**: one line per day, week or month (by the length of the period), with confirmed and
  cancelled bookings.
- **Bookings per event type**: confirmed bookings of each event type, the 20 most booked first.
- **Bookings per member**: confirmed bookings and no-shows of each member (a team's reports only).
- **Routing: per form**, **per route** and **per host**: how routing form answers were routed and booked (when
  there are routing forms to report on).

Pick the days with **From** and **To** (at most two years; the last 30 days at first; days are in your time zone),
narrow to one **Event type**, **Member** or **Routing form** if you like, and click **Download**. The file
downloads and the sheet stays open for the next one.

In a team's view of the list (Filter, the team's **all hosts**), the report is the team's: every host's bookings.
A team's managers and administrators also find **Download a report** in the ⋮ menu of the team's page. A cell that
a spreadsheet would run as a formula (starting with `=`, `+`, `-` or `@`) is written with a `'` in front, so it
opens as text.

### Booking details

Click a booking to open it in a sheet beside the list. It shows:
- **When**, the **Event type**, the **Attendee** (or **Attendees**) and any **Guests**.
- **Where** the meeting takes place, and its **Status**.
- Their **Answers** to your booking questions and their **Notes**.
- Who cancelled it and why, or that it was rescheduled or declined.

The sheet's footer holds **Close** (back to the list; the booking stays as it is), the main action,
**Accept** for a request or **Join the call** for an upcoming meeting with a video link, and a ⋮ menu
with the others. To cancel the booking, use **Cancel booking** in that menu.

### Book a meeting for someone

Click **+ Booking** at the top of Bookings (or **New booking** in **Go to**). Pick the event type, then a day and a
free time, shown in your time zone. Enter the person's name and email, and their time zone so their emails show the
right times. Add guests, a location, the event type's questions and a note as on the booking page, and click
**Book**. They get the usual confirmation with the link to reschedule or cancel, and the new booking opens beside
the list.

- **Any time** swaps the free times for a day and a time of your choosing: outside your working hours, on time off
  or past the event type's notice and limits. Other bookings and busy calendar times still block it.
- The list offers your own event types and the team event types you host. A team's managers get all of the team's
  event types, and administrators those of every team; a team booking goes to whoever the team's rules pick.
- The same limits as the booking page apply: an email address can be booked a few times an hour at most.

## Manage upcoming bookings

Open a booking in the **Upcoming** tab and use the ⋮ menu of its sheet:

- **Cancel booking** — Enter a **Reason for cancelling** (sent to the attendee) and click **Cancel booking**. The booking is cancelled and the attendee is notified by email (not for a booking still awaiting payment: see [Paid bookings](#paid-bookings)).
- **Reschedule** — Asks the attendee to choose a new date and time. A dialog explains that the attendee will get an email with a link to pick a new time; optionally add a message, then click **Send email** to confirm (or **Don't send**). The booking is **not cancelled**: it keeps its time and shows **New time requested** until the attendee picks a new one, then it moves and everyone gets the updated invitation. If they don't respond, the meeting stays as booked — cancel it yourself if you can't attend. Not available for recurring series, seated events, or event types with online rescheduling turned off.

While your organization's booking pages are paused (its trial or plan is over), **Reschedule** is off, because
the attendee could not pick a new time; an administrator sees **Add billing** under it. Cancelling still works.

### Change the location or add guests

In the ⋮ menu of an upcoming booking's sheet (accepted or waiting for your decision, not a seated event):

- **Change location**: choose **Video link**, **In person** or **Phone: they call a number**, enter the link, address
  or number, and click **Change location**. The meeting keeps its time.
- **Add guests**: enter up to 10 email addresses, one per line, and click **Add guests**.

Before you confirm, the dialog says who gets an email: for a new location everyone on the booking gets an updated
invitation (attendees, guests and its hosts, named); new guests get the invitation and everyone already on it an
update. A team's managers and administrators can change the team's bookings from the team's view.

### Act on several bookings at once

In the **Upcoming** or **Past** tab, click **Select** beside **Filter**. Each booking you can act on gets a box; tick
the ones you want, and the bar at the foot of the list offers:

- **Cancel** (Upcoming): your own bookings, or in a team's view the team's. Everyone on each booking is told.
- **Ask for new times** (Upcoming): the bookings you host. Each booker gets an email with a link to pick a new time.
- **Mark no-show** (Past): the bookings you host, for the attendees or yourself. No email goes out.

Each button shows how many of your selection it acts on. Its dialog says how many emails go out and how many of the
selected bookings it leaves as they are, before anything changes. Afterwards the bar says how many were changed and
how many could not be (for example one cancelled in the meantime); those stay selected. **Done** leaves selecting.
At most 100 bookings at a time.

## Approve or decline pending bookings

If you turned on **Requires confirmation** on an event type, new booking requests appear in the **Unconfirmed** tab, marked **Needs confirmation**. You also get an email with **Accept** and **Decline** links.

- Click **Accept** in the booking's sheet to confirm it.
- Or choose **Decline** in the ⋮ menu, optionally enter a **Reason (sent to the invitee, optional)**, and click **Decline booking**.

From the email, the page that opens offers **Accept** and **Decline…**, then **Decline booking**. The attendee gets an email with your decision. If accepted, they receive the calendar invitation.

## Mark a no-show

For confirmed bookings in the **Past** tab, mark attendees or yourself as a no-show.

1. Open the **Past** tab and click the booking.
2. In the ⋮ menu of its sheet, under **Mark no-show**, tick **No-show: You (host)** or the attendee who didn't show up.

The change is saved right away. Untick to undo it.

## The booker's manage link

After booking, the attendee receives an email with their manage link. It opens the booking's page, where they can:

- **View booking details** — What, when, host, invitees and location.
- **Reschedule** — Pick a new time. The original booking is shown as rescheduled and a new booking is created.
- **Cancel booking** — With an optional reason. For a pending request the button is **Withdraw request**.
- **Add to calendar** — Google, Outlook or an .ics file.

If you turned off online cancelling or rescheduling on the event type, those buttons are hidden. Turning off cancelling also hides rescheduling. Within the **No self-service changes within (hours of the start)** period, the page says the booking can't be changed online anymore.

## Recurring bookings

If a booker booked a recurring series, all occurrences are linked and marked **Recurring** in **Bookings**.

- From their manage link, the booker can cancel **Only this occurrence** or **This and all remaining occurrences**.
- You cancel occurrences one by one from **Bookings**.

**Limitation:** A recurring series can't be rescheduled as a whole; cancel one or all remaining occurrences and book again instead.

## Seated bookings (group events)

If you turned on seats for an event type:
- Each seat holder gets their own manage link.
- They see only their own details unless you ticked **Attendees can see each other**.
- **Cancel my seat** frees the seat for others; the event goes on for everyone else.

**Limitation:** Seated bookings can't be rescheduled; the booker must cancel their seat and book again.

## Paid bookings

Bookings of [paid event types](./event-types.md#payment) have a payment, shown in the booking's
sheet and on the booker's booking page.

**Awaiting payment.** A booking is awaiting payment from the moment the booker leaves for Stripe's
checkout page until the payment is confirmed. It already holds its time, so nobody else can book
it. If the booker closes the checkout page or comes back without paying, their booking page says
**Complete your payment**, marked **Awaiting payment**, with the time it is held until and a
**Pay now** link back to the checkout; they can also cancel it there, but not reschedule it.
When the hold ends (15 minutes unless the server's administrator set another time) the booking is
released: the time is
free again, it shows as cancelled by the system, and the booker's page says **Payment not
completed** and that they can book again. Nobody gets an email about it, because nothing was
confirmed. If the money still arrives after that, it is refunded in
full automatically, and the booker gets an email saying the booking was cancelled and the money is
on its way back.

You see a booking awaiting payment under **Upcoming** (and on **Home** under **Coming up**), marked
**Awaiting payment**; the sheet's **Payment** reads, for example, **€50.00, awaiting payment**. Until it is paid the only action is **Cancel
booking**: there is no call to join, nothing to decide, and it can't be moved to a new time or another host.
Cancelling it closes the checkout at once, so it can't be paid any more, and nobody gets an email, because
nothing was confirmed; the reason you enter is only kept with the booking. Nothing is refunded, since nothing
was paid (should the money arrive at that very moment, it goes back in full, and the booker is emailed so).

**Paid.** Once Stripe confirms the payment, the booking is confirmed (or waits for your decision,
if the event type requires confirmation) and the usual emails and calendar invitations go out. The
confirmation email says it was paid. The booker's page shows, for example, **€50.00 paid**.

**Charged another amount than the price.** Stripe can charge something other than the price, for
example when a price or a coupon was changed in Stripe. The booking is still confirmed, since the
money arrived, and its payment shows what was actually charged, which is also what any refund is
based on. The booking's row gets a **Check payment** badge, and the sheet says, for example,
**Charged €45.00, the price was €50.00. Check the payment in Stripe.** Look the payment up in the
Stripe Dashboard, sort it out with the booker if needed, then click **Mark as checked**: the badge
goes away. Until then **Home** lists the payment under **Needs you** for the booking's hosts, and **Open
booking** there opens the sheet. Administrators see every such payment under **Settings > Payments** and
can mark them too; their **Home** says how many there are on bookings other people host.

**Refunds.** Refunds are sent automatically:

| What happens | Refund |
|---|---|
| The booker cancels | What the event type's refund policy says: the full price, nothing, or the full price up to a number of hours before the start and a percentage after (of what was charged, when Stripe charged another amount) |
| You cancel | The full price |
| You decline a request | The full price |
| The hold ends unpaid, then the payment arrives | The full price |
| Your account is deleted (by you or an administrator) | The full price, for every upcoming paid booking |

Before a booker cancels, the cancel form tells them what they get back. The payment then shows as
refunded, for example **€50.00 paid, refunded**, or **€50.00 paid, €25.00 refunded** when only part
went back. A refund you make yourself in the Stripe dashboard shows here too. It
takes a few days to reach the booker's card or account.

**Deleting an account with paid bookings.** Deleting a host's account cancels their upcoming
bookings as the host would, so each paid one is refunded in full, and the bookers' cancellation
emails say so. A booker who is at the checkout at that moment can't pay any more: the checkout is
closed before the account goes, and nobody is emailed about a booking that was never paid. Should
a payment still go through, it is refunded in full and the booker is emailed that the booking was
cancelled and the money goes back, even when that happens after the account is gone. A booking the
booker cancelled shortly before, whose refund was not sent yet, gets it as the refund policy says,
and the booker is emailed what goes back (or, when the policy gives nothing back, that no refund is
due under the host's cancellation policy). The refunds and the checkout closes are made at Stripe
before anything is deleted, and the deletion waits for them. If Stripe refuses one or can't be
reached, nothing is deleted and you see a message saying so; the bookings it cancelled stay
cancelled and their invitees are emailed. Delete the account again a few minutes later: it carries
on where it stopped, and nobody is emailed twice. While payments are switched off, an account with
payments to refund or checkouts to close can't be deleted. MeetPad keeps the record of each payment
after the account is gone, without the booking, so refunds and Stripe's notifications still
complete.

**Deleting an event type or a team with paid bookings.** An event type (or a team) can only be
deleted when it has no upcoming bookings, so the bookings deleted with it are past, cancelled or
declined. The same goes for a managed event type's copy taken away from a member, and for the
copies deleted with their template. Before they go:
- A cancelled or declined paid booking whose refund was not sent yet gets it, as its refund policy
  says, and the booker is emailed what goes back, or that nothing does, unless they were told
  already. A booker is never emailed twice about the same refund.
- A checkout a booker still has open is closed. Should a payment still go through, it is refunded
  in full and the booker is emailed, even after the event type is gone.
- A paid request whose time passed without your confirmation is declined: it is refunded in full
  and the booker is told.
- A past paid booking that took place keeps its payment: nothing is refunded.

Removing a member from a team deletes none of their bookings: their copies of managed event types
stay as their own event types.

**Rescheduling** a paid booking (by the booker, or when you ask for a new time) keeps its payment: the new booking shows as paid and nothing is
charged again. The cancellation emails say what is refunded.

## Calendar sync

When you have a destination calendar, each confirmed booking is written to it as an event with:
- The attendee(s).
- The meeting location or video link.

If a booking is rescheduled, the calendar event is updated. If it's cancelled, the event is deleted.

If a booking couldn't be written to your calendar, it is marked **Calendar sync failed** in **Bookings**. If a calendar connection stops working, **Availability** in the sidebar shows a number and its **Calendars** tab asks you to reconnect it (see [Reconnect a broken calendar](./calendars.md#reconnect-a-broken-calendar)).

## Notifications and emails

- **Confirmation email** — The booker, their guests and you get it, with a calendar invitation (.ics).
- **Booking request email** — If the event type requires confirmation, the booker is told the request is waiting, and you get **Accept** and **Decline** links.
- **Decision email** — When you accept, the booker gets the confirmation with the calendar invitation. When you decline, they get an email saying the request was declined, with your reason, if you gave one.
- **Cancellation email** — Sent when a booking is cancelled (by you or the attendee), with a calendar cancellation (.ics).
- **New time request email** — When you use **Request reschedule**, the booker (not their guests) gets "Please pick a new time" with your message and a link that opens your booking page in reschedule mode with their details filled in.
- **Links to the booking** — Every email to you about a booking links to it (`/bookings?booking=…`): the link opens **Bookings** on the tab that lists it, with the booking open.
- **Reminders and other automatic emails** — Sent by the event type's [workflows](./event-types.md#workflows-and-reminders). Every new event type has a 24-hour reminder to attendees.
