# Teams

Work with colleagues on shared event types, schedules, routing forms and workflows.

A MeetPad server is one organization. Its administrators create the teams, decide who is in each
team and who manages it. Each team has zero or more **managers**: people in the team who run how it
works. Everyone else in a team is a **team member**, who hosts the team's event types they are
picked for.

## Who does what

| | Administrator | Manager (of this team) | Team member |
|---|---|---|---|
| Create and delete teams | yes | no | no |
| Add and remove people, make someone a manager | yes | no | no |
| Invite people (email, link, CSV file) | yes | no | accepts their own invitation |
| Team name, URL, logo, color, private | yes | no | no |
| The team's page: its event types' public links and who is in it | yes | yes | yes, read only |
| Leave the team | yes | yes, while another manager stays | yes |
| Team event types, hosts and managed event types | yes | yes | sees the ones they host |
| Team schedules, routing forms, workflows, attributes and limits | yes | yes | no |
| Attribute values of the team's members | yes | yes | no |
| A member's time off (add, change, remove) | only for members of a team they manage | yes | their own |
| See every host's bookings; cancel, mark no-shows, reassign | yes | yes | their own bookings |
| Webhooks that send the team's bookings elsewhere | yes (Settings > Integrations) | no | no |

An administrator opens and changes any team without being in it. A manager is always someone in
the team, either an administrator or a member. A team works without a manager; then only
administrators change it.

## Where teams are

- **Administrators**: **Teams** in the sidebar (`/teams`) lists every team, with its members,
  managers, event types and whether it is private. **Search** finds a team by name or URL. Click a
  team to open its page. The top bar reads **Teams / <name>**, and **Teams** leads back to the list.
- **Managers**: **Teams** in the sidebar opens **Teams you manage** (`/teams`). Click a row to open
  the team's page. The top bar reads **Teams / <name>**, and **Teams** leads back to the list.
- **Team members**: **Teams** in the sidebar appears once you are in a team, and lists the teams
  you're in (the ones you manage first, with their counts). Click a team to open its page, which
  you can read but not change: the event types its public page offers, each with its public link,
  and **People**, everyone in the team by name, with **Manager** or **Member** (no email addresses;
  a private team lists only you). Its ⋮ copies the team's public link, opens the public page, and
  holds **Leave team**. The team event types you host are also listed under **Event types**, read
  only, with "You host this"; their ⋮ copies the booking page's link (**Copy link**) or opens it
  (**Preview page**). Your copy of a managed event type is among your own event types, with
  "Managed by team": you can turn it off, but only the team's managers can delete or duplicate it.

Someone in no team has no **Teams** item; a team they are not in gets "page not found" at its
page's address. A manager of one team who is a member of another gets each team's own page: the
manager's tabs for the first, the read-only page for the second.

## Create a team

Only administrators create teams.

1. Open **Teams** and click **+ Team** in the top bar. A side panel opens.
2. Enter a **Name** (e.g., "Sales team").
3. Check the **URL** (e.g., `sales`); it's filled in from the name. It creates a public team page
   at `/team/sales`.
4. Optionally turn on **Private** (off by default): only administrators and the team's managers
   then see who is in the team.
5. Click **Create team**. The team's page opens.

A team starts with nobody in it, not even you. Add its people on the **Members** tab, and make one
or more of them managers. Every new team starts with a "24-hour reminder" workflow sent to
attendees.

## The team page

The team page has six tabs: **Event types**, **Routing forms**, **Workflows**, **Members**,
**Availability** and **Settings**. Tabs that don't fit fold into **More**. Each tab has its own
address (for example `/teams/<id>?tab=members`). The team's schedules are on **Availability** and
its attributes in **Settings**, under **Member attributes**; links to the former **Schedules** and
**Attributes** tabs open them there. The ⋮ menu of the
top bar has **Bookings** (opens **Bookings** filtered to this team, `/bookings?team=<id>`),
**Embed** and **Copy link** (the team's public page).

An administrator who is not in the team sees "You are not in this team." at the top, with **Add
me**. You don't need to join to change the team.

## Members

The **Members** tab lists who is in the team, with **Name** (beside their profile picture, or their
initials when they have none), **Email**, **Manager** and **Attributes**.

### Add someone who has an account

Administrators only.

1. Open the team, tab **Members**, and click **Add member** in the top bar. A sheet opens.
2. Pick the **Person**. If the list is long, search by name or email.
3. Turn on **Manager** if they should run the team (off by default).
4. Click **Add member**. They are in the team at once.

### Make someone a manager

Administrators only. In the person's ⋮ menu, click **Make manager**, or **Not a manager** to take it
back. You can make yourself a manager too.

### Invite people

Administrators only. Click **Invite** in the top bar. The sheet offers three ways under **Invite
by**. Everyone invited joins as a team member; make them a manager afterwards.

- **Email**: enter one **Email address** and click **Send invite**. We email an invitation. It
  stays open for 14 days. Once they sign in (or create an account) with that address and it is
  verified, the invitation shows on their **Home** page with **Accept** and **Decline**.
- **Link**: set **Expires after** (1 to 30 days, default 7) and **Max uses** (empty for no limit,
  or 1 to 1,000), then click **Create link**. Anyone with the link and a verified account can join:
  the link opens a page that names the team, with **Join**. Signed out, they sign in first and come
  back. Share it only where the right people see it.
- **CSV file**: upload a file with an `email` column (other columns are ignored; up to 100 rows,
  64 KB) and click **Send invitations**. The sheet shows how many were invited and skipped, and
  each line that failed.

Below the members table, **Pending invitations** lists the email invitations not yet answered
(**Cancel invitation** in a row's ⋮ menu withdraws one), and **Invite links** lists the links with
when they expire and how often they were used. **Copy** copies an open link; **Revoke** in its ⋮
menu stops it (people who already joined stay).

### Remove someone

Administrators only.

1. In the person's ⋮ menu, click **Remove**.
2. Choose what happens to their upcoming bookings of the team's event types:
   - **Hand them to other hosts**: a round-robin booking goes to another pool host who is free at
     that time; a collective booking continues without them. If nobody is free, the booking is
     cancelled.
   - **Cancel them**: their upcoming team bookings are cancelled and the attendees are emailed.
3. Click **Remove**.

People can also leave a team themselves (see [Leave a team](#leave-a-team)). When an account is
deleted, it leaves all its teams.

What happens on removal:
- Their personal event types are unaffected.
- They stop hosting the team's event types.
- Pending booking requests change hands quietly: the new host finds them under **Unconfirmed**, and
  the attendee isn't emailed.
- Reassigned confirmed meetings email the attendees and hosts and move the calendar event.
- When a collective co-host leaves, the meeting continues without them and nobody is emailed.
- A booking they organize that is still awaiting payment is never handed over: it is released
  (cancelled, its checkout closed), as when its hold ends.

### Leave a team

Anyone in a team can leave it, from the team page's ⋮ menu: **Leave team**.

1. The confirmation says what leaving does now: how many of your upcoming bookings of the team's
   event types go to another host (or go on without you, where everyone attends), and how many are
   cancelled because nobody else is free then or their payment is still open. The people who
   booked a cancelled meeting are told.
2. Click **Leave team**. You are out of the team at once, and Teams leads Home if it was your last.

Leaving does what a removal with **Hand them to other hosts** does (see the list above): you stop
hosting the team's event types, your own workflows on them are deleted, and your copies of its
managed event types stay with you as your own event types. Coming back takes a new invitation.

A team's last manager can't leave: the confirmation says so. An administrator makes someone else a
manager first. When two managers leave at the same moment, one leaves and the other is told the same.
The audit log records "Member left".

### Attribute values

Managers and administrators set each member's attribute values: **Set attributes** in the
person's ⋮ menu opens a sheet with one field per attribute (see [Member attributes](#member-attributes)).

## Event type scheduling types

Administrators and the team's managers create team event types: on the **Event types** tab, click
**New team event type** in the top bar and choose **Collective**, **Round robin** or **Managed**.
Each kind changes how availability is calculated. Hosts must be in the team.

### Collective

All hosts attend each booking. A time is offered only when all of them are free.

**Use case:** Team calls where all members must attend.

**How it works:**
1. On the team page, choose **New team event type** → **Collective** and set up the event type.
2. Saving it opens its editor on **Hosts**: tick the members who attend, or turn on **Assign all team members**, and click **Save**.
3. A time is available only when every host is free.

A new team event type has no hosts, so its booking page shows no times until you add some. The event type page and the team page warn about this (**No hosts · no times offered**).

**Assign all team members** makes everyone in the team a host, including people who join later (they're added when they join, and dropped when they're removed). For collective event types this means a time is offered only when the whole team is free, which gets harder as the team grows. Turning it off keeps today's hosts; tick or untick members from there.

### Round robin

Each booking goes to one free host from the pool. Bookers see a time if any pool host is free.

**Use case:** Support queue, sales demos (rotate fairly).

**How it works:**
1. On the team page, choose **New team event type** → **Round robin** and create it.
2. In its **Hosts** section, tick the members in the pool (or turn on **Assign all team members** to include everyone, now and later). For each, set a **Weight** (their share of bookings) and a **Priority** (lowest, low, medium, high, highest).
3. Set **Balance over the last (days)** (default 30): bookings in this period count when balancing.
4. Optionally tick **Fixed** for hosts who attend every booking in addition to the rotating host.
5. Click **Save** at the foot of the settings.

**Example:** Three hosts with weights 1, 2 and 3. Over 60 bookings, host 1 gets about 10, host 2 about 20, and host 3 about 30.

The host is picked by weighted load first; **Priority** breaks ties between equally loaded hosts (higher priority wins), then fewer recent bookings.

### Managed

A template that is copied to each assigned member. The team's managers and administrators decide which fields members can't change.

**Use case:** Standardized event types across the team.

**How it works:**
1. On the team page, choose **New team event type** → **Managed** and set up the template.
2. Saving it opens its editor on **Assignment**: under **Assignment and locked fields**, tick the **Assigned members**.
3. Under **Locked fields**, tick what always follows the template: Title, description and event name; Durations; Locations; Booking questions; Buffers, notice and booking window; Limits and guests; Requires confirmation; Cancellation and redirect policies.
4. Click **Save** at the foot of the settings.
5. Each assigned member gets their own copy among their personal event types, at their own URL with the template's slug. Members can change the unlocked settings; the locked ones and the URL are shown in their editor but are off, with a line saying that the team's managers can change them.

A member can turn their copy off and on, but not delete or duplicate it: in its ⋮, **Duplicate** and **Delete** are off, with a line saying the team set it up and only its managers can. The team's managers take a copy away by unticking the member under **Assigned members**. A manager of the team, and an administrator, can still delete or duplicate their own copy. Once the member leaves the team or is removed from it, the copy is their own again, to delete or duplicate.

If a member you tick already has an event type of their own at the template's URL, the list says so next to them ("Cy already has an event type at /intro."), and a save stops there, with nothing saved. Right below it, **Take over /intro** says what happens to theirs: it is renamed (to `/intro-personal`) and hidden, nothing is deleted, its bookings stay, and the member gets an email. Tick it and save. The answer counts for that save only. A member's copy of another team's managed event type is never taken over: change this template's URL, or leave that member out.

**Assign all team members**, above the list, gives every member a copy, including people who join later. Its boxes then show who has a copy after saving and can't be ticked by hand. A member who already uses the URL is left out and named in the list with the same offer, so the rest still saves; the same goes for someone left out when they joined. Turning the switch off keeps today's members ticked, so nobody loses a copy by that click alone.

With the switch on and the team using [member attributes](#member-attributes), an **Attribute filter** narrows it: **Add condition**, pick the attribute and what it must be (for a select, tick the options), and with several conditions choose whether all or any must match. Only matching members get a copy. A member whose attributes come to match later gets theirs then; one who stops matching keeps theirs until the next save.

Before you save, the list says how many members the save gives a copy ("Saving gives 2 members a copy.") and how many lose theirs. A copy with upcoming bookings is kept as the member's personal event type, switched off, so those bookings stay.

When you update the template, the locked fields are pushed to all copies.

**Limitation:** Team event types have no seats, recurring series, or single-use links (these are personal-only features).

## Dynamic group links

Let people book several colleagues together without a team event type. For example, `/alice+bob/intro` lets visitors book Alice's "intro" event type with both Alice and Bob attending.

Everyone in the link must be in a shared team and have opted in:

1. Each person opens **Settings** (**Profile**).
2. Turns on **Allow group bookings with you** (saved at once).

Now visitors can open `/alice+bob` to see the first person's event types and book them with everyone, each on their default schedule. A group link can have up to 5 people. Event types with seats, recurring bookings or single-use links can't be booked as a group.

## Team availability view

See at a glance when the team's members are available.

1. Open the team, tab **Availability**, and go to **Members' availability**.
2. View each member's working hours (from their default schedule), time off and busy blocks (from bookings and connected calendars), in your time zone.
3. Switch between **Day** and **Week**, and use **Previous** and **Next**.

**Time off** (hatched) covers the days a member is away: their time off entries and, if they
turned them on, their public holidays. Nothing can be booked with them then, so their working
hours aren't shown on those days. The view says only **Time off**, never the reason or the note.

This view shows busy time only, not meeting details. Two notes say when it can't be sure, again
with nothing about the calendar itself:

- **Calendar can't be read** (striped): one of the member's calendars can't be read just now, so
  that time counts as busy and nobody can book it.
- **Calendar not checked**, under the member's name: one of their calendars waits to be connected
  again. Until they do, it isn't checked for conflicts, so their time looks free and bookings can
  overlap what is in that calendar.

### Time off for a member

When someone calls in sick, their manager can mark the days for them, so nobody books them.

1. Open the team, tab **Availability**. Under **Members' availability**, open the ⋮ by the
   member's name.
2. Click **Add time off**, pick the days under **From** and **To**, and if you like a **Reason**
   and a **Note**. The days are whole days in the member's own time zone. Under **Send people to**
   you can pick someone from the teams you run with the member: their booking page then says until
   when they are away and links there, without the reason or the note. With **No one**, their
   booking page shows nothing of the time off.
3. Click **Save**. The panel then lists the member's time off; **Time off** in the same ⋮ opens
   that list at any time, with **Edit** and **Delete** in each entry's ⋮.

The member sees the days on their own **Availability > Time off** page, with **Added by** and your
name, and can change or delete them. Bookings they already have on those days stay as they are,
as when they add time off themselves: cancel or reassign them from **Bookings** if needed. The
member isn't sent an email; the organization's audit log records who added, changed or removed
the days.

The ⋮ is there only for people whose time off you may manage: yourself, and anyone in a team you
manage. Being an administrator alone doesn't let you change someone's time off.

## Team bookings

Administrators and the team's managers see all of the team's bookings in **Bookings**: click **Filter**
and pick the team under **Team**. The list then shows every host's bookings, each with a **Hosted by …**
line, under the chip **Team: <name>, all hosts**. From a booking's sheet they can cancel it, mark no-shows, or
**Reassign** a round-robin booking to another host of its event type in the team. Members see only the team
bookings they host. See [A team's bookings](bookings.md#a-teams-bookings).

**Download a report** in the ⋮ menu of the team's page (at the end of its top bar; the **Teams** list has no menu
per team, so open the team first) downloads the team's bookings as a CSV file: over time,
per event type, per member (all members, or one) and, for the team's routing forms, how answers were routed. See
[Download a report](bookings.md#download-a-report).

## Schedules

A team schedule is one set of working hours that hosts of a team event type can share, instead of
each keeping their own in step.

1. Open the team, tab **Availability**. The list under **Schedules** shows each schedule's name,
   hours and time zone.
2. Click **+ Schedule**, enter a name, check the time zone and click **Create**.
3. The schedule editor opens: set the weekly hours and date overrides as for your own schedules
   (see [Availability](./availability.md)), then click **Save**.

Click a schedule in the list to change it. The editor's ⋮ menu deletes it; team event types that
used it go back to each host's own hours.

### Give a team event type a team schedule

1. Open the team event type (a collective or round robin one) and go to **Availability**.
2. Under **Availability schedule**, pick one of the team's schedules. The week it offers shows below,
   with **Edit schedule** to change it. **Each host's own hours** goes back to everyone's own.
3. Click **Save**.

A team schedule replaces every host's own hours; their bookings and calendars still block times.
Only the team's own schedules can be picked. If the team has none, the section links to the team's
**Availability** to add one. A managed event type takes no team schedule: each member's copy keeps
their own hours, and the section says so. Through the API (`scheduleId`), the same rules apply.

## Routing forms

The **Routing forms** tab lists the team's forms. **New form** in the top bar makes one for the
team; it can send people to the team's event types. A team form opens under its team: its top bar
names the team, which links back to this tab. See [Routing forms](./routing-forms.md) for questions, rules and
responses.

## Team workflows and reminders

Send automated emails for every event type of your team (e.g., a reminder 24 hours before the meeting).

1. Open the team, tab **Workflows**.
2. Click **New workflow** in the top bar. A sheet opens.
3. Enter a **Name**.
4. Choose **When**, **Send to**, and for timed workflows the minutes before or after.
5. Enter the **Subject** and **Message** (template variables are listed under the message).
6. Click **Save workflow**.

See [Workflows and reminders](./event-types.md#workflows-and-reminders) for all options. Workflow
steps that send booking data to a URL (webhook steps) are for administrators only.

## Member attributes

Attributes describe what sets the team's members apart, such as region, languages or seniority.
Routing forms and managed event types use them to choose hosts.

1. Open the team, tab **Settings**, and click **+ Attribute** beside **Member attributes**.
2. Enter a **Name** and check the **Key** (the column name in CSV files: lowercase letters, digits
   and `_`, starting with a letter).
3. Choose the **Type**: text, number, single select or multiple select. For a select, enter the
   **Options**.
4. Click **Create**.

Click an attribute in the list to open its page, where you change it and click **Save**, or delete
it (every member's values for it go too).

To set many values at once, the ⋮ menu beside **+ Attribute** has **Export CSV** (a file with the
current values) and **Import CSV**. The file's first row reads `email`, then each attribute's key; each
further row is one member. For a select attribute, separate options with `|` and add a weight with
`*`, as in `EMEA*200|APAC`. An empty cell removes that value. The import lists any lines it
couldn't use.

## Team settings

On the **Settings** tab, change what you need, then click **Save** at the foot of the page. Member
attributes are saved on their own, when you create or change one.

Administrators see:
- **Name and URL**: the **Team name** and **Team URL**. Links shared with the old address stop
  working when the URL changes.
- **Logo and color**: a **Logo URL** (https:// only) shown on the public team page, and a **Brand
  color** (a hex code like #2563eb) used on the team's booking pages.
- **Private**: hides who is in the team. Hosts see only themselves on its event types, and people
  booking can't pick a host.
- **Limits** (below).
- **Member attributes** ([above](#member-attributes)).
- **Webhooks**: **Webhooks for this team** opens **Settings > Integrations** filtered to this
  team.
- **Danger zone**: **Delete team** deletes the team, its event types and routing forms after you
  confirm. It isn't possible while there are upcoming bookings. Paid bookings deleted with its
  event types are settled first ([details](bookings.md#paid-bookings)).

Managers see **Limits** and **Member attributes** only.

### Limits

Caps for each host across all of the team's event types, on top of each event type's own:
**Bookings per host** and **Booked minutes per host**, each **Per day**, **Per week**, **Per
month** and **Per year**. Leave a field empty for no limit.

## Public team page

Your team page at `/team/{slug}` shows:
- The team name and logo.
- All collective and round-robin event types that are turned on and not hidden.

It works just like a personal profile, but for the team. Managed event types are booked through each member's own copy instead.
