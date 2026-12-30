# Changelog

All notable changes to MeetPad (called LibreCal up to 0.11.0) are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/). Upgrades within a major version are "pull the new
image and restart"; migrations run automatically (see
[self-hosting](docs/03-architecture/self-hosting.md#upgrades)).

## [0.56.4] - 2026-12-30

Security update; update recommended.

### Security
- Takes the published security fixes for the web framework MeetPad is built on.
- Image optimization is off: MeetPad does not use it, and images are served as they are.
- Return addresses after signing in, after two-factor sign-in and after a routing form are checked more strictly, so they always stay on your MeetPad.

## [0.56.3] - 2026-12-25

"Not available" and "Page not found" pages now show in the right look from the start.

### Fixed
- When an organization is turned off, its "Not available" page now shows at once, also with JavaScript turned off, instead of starting blank.
- An unknown address on the sign-up site now shows "Page not found" at once, also with JavaScript turned off.
- With JavaScript turned off, pages follow your device's light or dark setting, or the server's default look, instead of always being light.
- "Page not found" for a missing person, event type, team, form or booking now appears in your device's look, or the look you chose, without flashing the other one first. It is still blank for a moment before it appears, and stays blank with JavaScript turned off.

## [0.56.2] - 2026-12-25

Embedded booking pages that fail to load now behave like the rest of the embed.

### Fixed
- An embedded booking page that fails to load now shows "Something went wrong" in the embed's own look, theme and brand colour, and the embed shrinks to fit it instead of keeping an empty area.
- The site that embeds the booking page is told the embed has loaded, so its own loading state ends; it is never told of a booking.
- An embedded "Page not found" now follows the embed's theme and brand colour too.
- On a dark device, the page shown when MeetPad itself cannot load is dark from the start instead of flashing light first.
- In dark mode, pages no longer flicker light for a moment while they finish loading.
- The "Page not found" page names the browser tab once instead of twice.

## [0.56.1] - 2026-12-25

Pages that are gone or fail to load now look like the rest of MeetPad and speak your language.

### Security
- An event type set to "Private links only", opened without a valid link, no longer gives away its name or its host's name in the page's source.

### New
- Download a report now offers Cancellation reasons: the 10 most common reasons given for cancelled bookings, with how often.

### Improved
- A link that leads nowhere (a mistyped address, a booking page or booking that no longer exists, a missing team or form) now shows "Page not found" in MeetPad's look and in your language, in light or dark.
- Guests are asked to get a new link from whoever sent it; people who are signed in get a way back to Home.
- Inside the app, a missing event type, team or routing form shows "Page not found" within the usual layout, with the menu still there on phones.
- An embedded booking page that no longer exists shows the notice inside the embed.
- When a page fails to load, MeetPad says "Something went wrong" in your language and offers Try again.
- On the sign-up site, an unknown address now shows the same "Page not found" page instead of a line of plain text.

## [0.56.0] - 2026-12-25

Booking names and the reasons MeetPad gives when it cancels now read in each person's own language.

### Improved
- A booking's default name ("Intro call between Ada and Lena", or "with" for group bookings) now reads in each person's language: in emails and their invitations, on the booking page, in Bookings, in workflow emails and texts, and in downloaded calendar files.
- The host's calendar event and video meeting for a booking are named in the host's language.
- When MeetPad cancels a booking because the host deleted their account or left the team, attendees and hosts read the reason in their own language.
- The event type's "Event name in calendars" hint and its preview show the default name in your language, and say it is worded in each reader's language.
- A name you set yourself in "Event name in calendars", and any reason a person types when cancelling, still read exactly as written.
- The REST API and webhooks still give a booking's name and cancellation reason as before.

## [0.55.1] - 2026-12-25

Team changes that happen at the same moment now end the way each of them says.

### Improved
- Setting the hosts of a managed event type through the REST API now takes up to 200 members, as its Assignment screen does; collective and round-robin event types still take up to 50 hosts.

### Fixed
- A member who joined while someone was switching "Assign all team members" on for a collective or round-robin event type could end up not being a host.
- A member removed from the team, leaving it, or deleting their account while a save, an attribute change or a join was handing out copies could keep a copy still tied to the team's managed event type, or stay a host of a collective or round-robin event type.
- Saving hosts, assignments or attributes no longer fails with an unexplained error when a member deletes their account at the same moment: the save leaves them out, or says they are no longer a member when you named them.
- Accepting an invitation, or joining by link, at the same moment an administrator adds you or deletes the team no longer fails with an unexplained error.
- Importing attributes from a file no longer fails when a member listed in it is removed from the team while it runs; they are reported as not a member.
- When a managed event type takes over a member's URL, the member now always gets the email saying their own event type was renamed, also when it happens as they join, when their attributes change, or through the REST API.
- When every attribute a managed event type's filter used has been deleted, the filter no longer disappears from the Assignment screen: each such condition says its attribute was deleted and offers "Remove condition".

## [0.55.0] - 2026-12-25

Giving a managed event type to every team member, from its Assignment screen.

### New
- A managed event type's Assignment screen now has the "Assign all team members" switch that collective and round-robin event types have: every member gets a copy, including people who join later.
- With the switch on, an attribute filter narrows it to the members whose attributes match, such as everyone in one region, built from conditions like a routing form's rules.
- Before you save, the Assignment screen says how many members get a copy and how many lose theirs; a copy with upcoming bookings is still kept as a personal event type.
- A member who was left out because they already use the event type's URL, for example when they joined, is now named on the Assignment screen with the offer to take the URL over.
- Through the REST API, the hosts of a managed event type can now be set, as for collective and round-robin event types, and reading a team event type now includes its attribute filter.

### Improved
- Switching "Assign all team members" off keeps today's members ticked, so nobody loses a copy by that click alone.
- A member already on the event type's URL never stops the save when every team member is assigned; they are named next to their name instead.

### Fixed
- A member who joined the team while someone was switching "Assign all team members" on could end up without a copy.
- A member whose attributes change so that they match a managed event type's filter now gets their copy then, instead of only at the next save.
- The emails saying a calendar needs reconnecting or can't be read now name a single sign-on calendar or a calendar feed in the reader's language.

## [0.54.7] - 2026-12-25

Assigning a managed event type to a member who already uses its URL.

### Fixed
- When a member you assign to a managed event type already has an event type of their own at its URL, saving now names that member and the URL next to them in the list, every such member at once, and saves nothing; before, it only said "Please fix the highlighted fields." with nothing highlighted.
- Right there you can now take the URL over for that member: their own event type is renamed and hidden, nothing is deleted, its bookings stay, and they get an email. It applies to that save only. A member's copy of another team's managed event type is never taken over.
- Saving the Assignment screen no longer switches off "every team member" or its attribute filter when they were set up elsewhere; the screen now says when every team member is assigned, and a member who already uses the URL no longer stops the save.
- "Saved. 1 member copy with upcoming bookings was kept as a personal event type." now reads in the singular or the plural, in English and German.

## [0.54.6] - 2026-12-25

Booking emails in the reader's language, line by line.

### Fixed
- The email sent when a booking's location changes or guests are added is now written in each reader's language, the host's and each attendee's apart, with its date, time and "to be announced" too. English readers get the same words as before.
- The organizer whose calendar already holds the booking no longer reads "The attached invitation replaces the earlier one." in that email, since nothing is attached for them.
- Yes and no answers to a booking question now read in the reader's language, such as "Ja" and "Nein" in German, in booking emails and in workflow messages.
- A workflow email's button, such as "View booking", is now in the attendee's language.
- The plain-text part of every email keeps its line breaks, so "Host:" and "Details:" each stay on their own line, and a long link stays whole.
- The booking code email is in the language of the page it was asked for on.
- The "Join:" line of an event MeetPad writes to the host's calendar, and the "Invitees:" line Outlook shows, are in the host's language.

## [0.54.5] - 2026-12-25

Workflow emails that read right, also on a phone.

### Fixed
- A new workflow's message no longer names the host twice ("Intro call between Hana and Bob with Hana"): the host now has a line of their own under the event, next to Location and Details.
- An email with a long link or word in it, such as a workflow email with its booking link, now wraps on a phone instead of running off the right edge.
- A workflow message that MeetPad wrote leaves out "Location:" when the booking has no location, instead of showing a dash. Messages you wrote are sent as you wrote them.
- The email telling a member that their event type was renamed for a team's managed event type is now written in the member's language, and its footer no longer says it was sent on behalf of a host.
- In a saved workflow, switching When to "Before the event starts" or "After the event ends" now starts at one day (1440 minutes) instead of 0, which could not be saved.

## [0.54.4] - 2026-12-24

A new workflow's message fits what starts it.

### Fixed
- When you set a new workflow to a booking trigger, its subject and message now say what happened, such as "Confirmed", "Updated", "Cancelled", "Declined", "Requested" or a follow-up, in English or German, instead of the 24-hour reminder. Only "Before the event starts" keeps the reminder. A subject or message you have changed stays as you wrote it, and saved workflows keep their text.
- The messages for a cancelled or declined booking have no booking link, since there is nothing left to open.
- The email telling a member that their event type was renamed for a team's managed event type now has an "Edit event type" button instead of "View booking".

## [0.54.3] - 2026-12-24

Routing form emails without a button to nowhere.

### Fixed
- A routing form workflow's email to the person who filled in the form, or to a fixed address, no longer has a "View booking" button that opened MeetPad's home page; it has no button.
- The same email to the form's owner has a "Responses" button that opens the form's responses, shown only while the owner can still open them.
- A booking code email whose booking page is gone by the time it is sent no longer has a button to MeetPad's home page.

## [0.54.2] - 2026-12-24

A routing form workflow starts with a message of its own.

### Improved
- When you set a new workflow to a routing form trigger, its subject and message become a short note that lists the form's answers, in English or German, instead of the booking reminder with its empty name, host, location and link. A subject or message you have changed stays as you wrote it.

### Fixed
- In a routing form's text messages, the booking link shows nothing, as it already did in its emails, instead of MeetPad's home page.
- Writing dates and times no longer keeps memory for every time zone and language it has written them in.

## [0.54.1] - 2026-12-24

Workflow editor offers what a routing form can fill in, and response times where you are.

### Fixed
- For routing form triggers, the workflow editor lists only the variables a form fills in, leaving out host, location, booking and cancel or reschedule links that always came out empty. Messages that already use them show what they did.
- An event type's workflow no longer offers the routing form triggers, which it could not save; a team's workflow still offers them.
- A routing form's Responses tab shows each time in your time zone, language and 12- or 24-hour clock instead of in UTC. The CSV download is unchanged.
- An email workflow to a fixed address now carries the booking's read-only page as its booking link, as the text message to a fixed number does, still without any way to cancel or reschedule.
- Checking a visitor's time zone no longer keeps memory for every way of writing a time zone name.

## [0.54.0] - 2026-12-24

Routing form messages written where the person who filled in the form is.

### Improved
- Emails and text messages a routing form workflow sends to the person who filled in the form show times in that person's time zone and language, as booking messages to attendees do. Messages to a fixed address or number keep yours.
- The public form and its embed take the visitor's time zone and language from their browser; nobody is asked for them. When they aren't known, messages use the form owner's, as before.
- The headless routing URL takes an optional time zone and language for the person it routes.
- The API's list of a routing form's responses shows each response's time zone and language.
- The workflow editor no longer offers the end time variable for routing form triggers, as a form has no end time. Messages that already use it keep showing the time the form was sent.

## [0.53.3] - 2026-12-24

Workflow texts written where the host is, not in UTC.

### Fixed
- A workflow text message to a fixed phone number shows the time in your time zone, language and 12- or 24-hour clock, as the email to a fixed address already did, instead of in UTC.
- Routing form workflows write times in the form owner's time zone, language and clock, in emails and text messages to a fixed address or number and to the person who filled in the form, instead of in UTC and English.
- In these messages, the time zone variable names the time zone the time is written in.

## [0.53.2] - 2026-12-24

Days written where you are, not in UTC.

### Fixed
- A single-use link's expiry is the day you picked where you are: the list shows that day, and the link works until that day ends in your time zone. Links made before keep the day they were made for.
- The single-use links list shows the day a link was used in your time zone, so a link used late in the evening no longer shows the next day.
- A used or expired single-use link no longer repeats its status beside the badge when there is no date to add.
- Settings > Users writes the days people joined, were last active and were invited in your time zone, as does an account's page.

## [0.53.1] - 2026-12-24

Dates written one way, and a few lines that read wrong.

### Fixed
- Event types no longer shows a managed team event type with a link that leads nowhere; it says it has no booking page of its own, as each member's copy has one.
- The troubleshooter, the date pickers and the single-use links list write a day the same way, in your language, instead of two different ways on one page.
- An account's page in Settings > Users starts its status with a capital ("Active", "Disabled"), as the list of users does.
- In mails, the link to paste into your browser now wraps on a phone instead of running off the screen, and stays one link you can tap or copy whole.

## [0.53.0] - 2026-12-24

The app's own MeetPad mark, the price your subscription really pays, and a cover who left no longer shown.

### New
- Your profile page says you are away and links to the teammate you send people to, as your booking pages do.

### Improved
- The app now draws MeetPad's linked-rings mark: in the header, on sign-in, as the browser tab icon, as the home screen icon and at the top of mails. Your own uploaded logo and icons still take its place, and mails from an instance with its own logo never carry MeetPad's.
- Inviting someone or turning an account back on says what one more seat adds at the price your subscription pays, not today's list price; where that can't be known, for example with a discount, the line goes without an amount.
- Bookings' "+ Booking" opens faster for administrators and managers with many event types, and a team event type's editor reads the team's schedules at once.

### Fixed
- Your pages no longer name a teammate to book with once that teammate has left the teams you share.
- A change made through the API that doesn't touch who an entry sends people to is no longer refused because that teammate's account was turned off since; when the teammate is the problem, the answer says so.
- A manager entering a member's time off can only name people from the teams they run, as the panel offers; a teammate the member picked stays when the manager changes the days.

## [0.52.0] - 2026-12-24

Give a team event type one of the team's schedules, and say you are away only when you send people to a teammate.

### New
- Availability in a team event type's editor offers each host's own hours or one of the team's schedules, with the week it gives and a link to change it.
- A team with no schedules gets a link to its Availability to add one.

### Improved
- A managed event type's Availability says why it takes no team schedule: each member's copy keeps their own hours.
- Through the API, a team event type takes only its own team's schedules, and a managed one none, with a message that says which.

### Fixed
- Your booking pages no longer say you are away when you chose no one to send people to, or when that teammate's page is off. Only the days stay closed, as before 0.51.0.

## [0.51.0] - 2026-12-24

Send people to a teammate while you are away.

### New
- Send people to, in the time off panel, names a teammate who takes your meetings while you are away.
- While you are away and send people to a teammate, your booking pages say until when and link to that teammate's page. They never show your reason or your note.
- A team's manager can pick who covers when they add a member's time off, from the teams they run.

### Fixed
- A teammate whose account was turned off can no longer be picked to cover.

## [0.50.1] - 2026-12-24

Time off on a team's availability, and mail that waits out a busy mail server.

### Fixed
- A team's Availability shows each member's time off and public holidays, where it used to show their working hours as free.
- A team event type with no hosts says to add one in its preview, instead of times that never finished loading.
- The booking page no longer leaves a request open when it can't load times.
- Mail that a mail server turns away for now, for example when it is busy, is tried again for about six hours instead of nine minutes.
- Mail that a mail server refuses outright is not tried again.

## [0.50.0] - 2026-12-24

Book a meeting for someone yourself.

### New
- Booking at the top of Bookings (also New booking in the Go to menu) books a meeting for someone: pick the event type, a free time, and their name and email.
- The person you book gets the usual confirmation, with the link to reschedule or cancel, and the new booking opens beside the list.
- Any time lets you pick a day and a time outside your working hours, time off and booking limits; other bookings and busy calendar times still block it.
- A team's managers and administrators can book the team's event types too, and the booking goes to whoever the team's rules pick.

### Improved
- The date picker is as tall as the other fields on a phone.

## [0.49.0] - 2026-12-24

Change a booking's place or guests, and act on several bookings at once.

### New
- Change location in a booking's ⋮ menu moves the meeting to a video link, an address or a number to call, keeping its time.
- Add guests in a booking's ⋮ menu adds up to 10 people by email address.
- Both say who gets an email before you confirm: everyone on the booking, by name.
- Select in the Upcoming and Past views ticks several bookings to cancel them, ask their bookers for new times, or mark a no-show.
- Before it goes, the selection says how many bookings change, how many emails go out, and how many of the selected ones it leaves as they are.
- A team's managers and administrators can change and cancel the team's bookings from the team's view, as from one booking's sheet.

## [0.48.0] - 2026-12-24

Download your bookings as a report, to open in a spreadsheet.

### New
- Download a report in the Bookings ⋮ menu saves a CSV file of your bookings: over time, per event type, and how your routing forms routed people.
- In a team's view of Bookings, and in the ⋮ menu of a team's page, a team's managers and administrators download the team's report, with bookings per member too.
- Pick the dates (up to two years), and narrow the report to one event type, member or routing form.

### Fixed
- A report with nothing in it still has its column names.
- A spreadsheet no longer runs a cell of a CSV export as a formula when it starts with a full-width sign or holds a semicolon.
- A team's report per member shows weights only for the team's own event types.

## [0.47.1] - 2026-12-24

A fix to 0.45.0's fix.

### Fixed
- Booking, holding a time and rescheduling no longer make the server log a database deprecation warning. 0.45.0 stopped it in tests but not in the built image.

## [0.47.0] - 2026-12-23

A team's manager can mark a member's time off, for example when they call in sick.

### New
- On a team's Availability tab, the ⋮ by a member's name adds time off for them, or opens their list of time off to change or delete an entry.
- The ⋮ is there only for people whose time off you may manage: yourself and anyone in a team you manage, as through the API. Being an administrator alone doesn't add it.
- On your own Time off page, an entry a manager added says "Added by" and their name; you can change or delete it as before.

### Improved
- The audit log calls these events "Time off added for someone", "changed" and "removed", with the manager as the one who acted.



Inviting someone says what it does to your bill.

### New
- Where one more account would raise your organization's bill, inviting someone says so with the price per seat: in Settings > Users, on a team's Members tab (by email, link or file) and in the first steps after signing up.
- It says the seat is taken when the person accepts, that the bill goes up within a quarter of an hour, and that the rest of the billing period is charged pro rata on the next invoice; during a trial, that the seat is charged from the trial's end.
- Enabling a disabled account says the same, since it takes a seat again.
- Adding someone from the command line says what it did to the bill.

## [0.45.0] - 2026-12-23

Your copy of a team's managed event type stays the team's, and two fixes to 0.44.0.

### Improved
- Your copy of a team's managed event type can still be turned off and on, but only the team's managers can delete or duplicate it; in its ⋮ menu, Duplicate and Delete are off and say why.
- Once you leave a team or are removed from it, your copies of its managed event types are yours to delete or duplicate again.
- A meeting server that makes the call rooms is now told which organization each room is for, on every new or moved booking, so it can limit how many people one organization has in calls at once.

### Fixed
- When a team's only manager opens Leave team, the confirmation shows only why they can't leave and Stay, without the text about leaving.
- Booking through the API no longer makes the server log a database deprecation warning.

## [0.44.0] - 2026-12-23

Everyone in a team now has Teams: the team's page to read, and a way to leave it.

### New
- Teams appears in the sidebar and in Go to… for everyone in a team, and lists the teams they are in.
- A team member who doesn't manage the team opens a read-only team page: the event types its public page offers, each with its link, and who is in the team with their role, without email addresses.
- Leave team, in the team page's ⋮ menu, first says how many of your upcoming team bookings go to another host and how many are cancelled, then takes you out of the team as a removal would.
- A team's only manager can't leave it and is told why; an administrator makes someone else a manager first.
- The audit log records "Member left" when someone leaves a team.

## [0.43.3] - 2026-12-23

Bookings keep their times clear of the title, and a server that bills organizations can choose the name on their card statements.

### New
- A server that bills organizations for MeetPad can choose the name their card statements show for the subscription, at the trial's end and on every renewal (see the self-hosting guide, Billing).

### Fixed
- In the bookings list, a long time such as "10:00 AM to 10:15 AM" no longer runs into the booking's title, with a booking's details open beside the list or closed; the times of every day line up in one column.

## [0.43.2] - 2026-12-23

Email addresses stay whole on a phone, and long read-only values show in full in every browser.

### Fixed
- On Availability > Calendars, a calendar named by an email address, such as the one that comes with signing in, and the account line under it stay whole or end in "…" with the full address on hover, instead of breaking mid-word on a phone.
- A booking's details, in the sheet and beside the bookings list, keep the booker's and guests' email addresses whole instead of breaking them mid-word.
- An email address cut short in the bookings list shows in full on hover.
- Long read-only values, such as the endpoint and the keys in Settings > Payments, show in full in browsers that could only scroll them inside their field, such as older versions of Firefox.

## [0.43.1] - 2026-12-23

A calendar whose password changed asks to be reconnected straight away, and a few screens read better on a phone.

### Fixed
- A CalDAV calendar whose password was changed elsewhere asks you to reconnect at the first failed read, instead of first being reported as a calendar that can't be read.
- A calendar server that is slow to refuse a sign-in no longer counts as one that can't be read.
- Changing a time off entry that was deleted at the same moment now says it no longer exists, instead of saying it was updated.
- On Availability > Calendars, a long server name in "New bookings go to" and in the Provider column stays whole instead of breaking mid-word; on a phone, "New bookings go to" has its own line.
- The hour labels on a team's Availability tab no longer run together (as "0006") where a day is narrow; fewer of them are shown instead.

## [0.43.0] - 2026-12-23

Unsaved changes are no longer lost by following a link, and many screens read better on a phone.

### New
- Leaving a page with unsaved changes asks first, whether you follow a link, use the command menu, press Back or Forward, or press Cancel; nothing asks when nothing changed.
- An event type's Workflows section says so when no workflow sends email for it.

### Improved
- Time off refuses days that are already over, in your own time zone; an entry that has begun can still be changed, and the API still takes a start that was recorded late.
- Saving time off without a connection says so in the sheet instead of failing silently.
- Paging a team's availability grid keeps the New schedule sheet open, with what you typed.
- A team's Availability tab marks a member whose calendar waits to be connected again as Calendar not checked, since their time looks free though bookings can overlap that calendar.
- The empty Teams page of an organization names the organization instead of "this server".
- Someone who runs no team and opens Teams goes to Home, as from a Settings section they don't have.
- Settings > Integrations has the same width on every tab, and an app's scopes wrap instead of being cut off.
- On a phone, an event type's Webhooks list shows who each webhook was made for, and the routing forms list says what its count counts.

### Fixed
- Long read-only values in Settings > Payments, such as the endpoint and the keys, show in full instead of being cut off.
- On a phone, a section's add button no longer covers its description, and a sheet's buttons no longer touch the edges of its footer.
- Two saves of time off at the same moment can no longer both pass the overlap check.
- The hour labels on a team's Availability tab now sit over their hours; 18 was near the end of the day, so working hours read several hours early.

## [0.42.1] - 2026-12-23

You now hear about a calendar MeetPad can't read, instead of quietly showing as busy.

### Improved
- When every read of one of your calendars fails for more than 30 minutes, its row says Can't be read, a banner on Availability > Calendars names it, it is counted in the sidebar and listed on Home, and you get one email.
- On a team's Availability tab, time blocked by a member's calendar that can't be read is striped and labelled Calendar can't be read, instead of looking like a plain busy day.

### Fixed
- A calendar whose sign-in the provider no longer accepts now asks you to reconnect it at once, by email and on Calendars, instead of leaving you unbookable without a word. Until you reconnect it, it isn't checked for conflicts.
- A settings fault on the server's side, such as a wrong client secret, no longer tells every person to reconnect their calendar.

## [0.42.0] - 2026-12-23

Availability now holds your calendars, time off and limits, and a team's page is down to six tabs.

### New
- Availability has a Time off view: add the days you are away and nobody can book you on them, whatever the event type.
- Pick your country under Time off to keep its public holidays free, and switch a single holiday back on to work that day.
- Availability has a Limits view: set the most bookings and booked minutes per day, week, month and year across all your event types.
- Home lists the payments you have to check on bookings you host. Administrators also see how many others are waiting, with a link to Settings > Payments.

### Improved
- Calendars is now a view of Availability, next to Schedules, Time off and Limits. Old links and bookmarks still lead there.
- A team's page has six tabs instead of eight: the team's schedules are on Availability, and its member attributes are a section of Settings. Old links open the tab that now holds them.
- On your copy of an event type your team manages, the settings the team locks are shown switched off, with one line saying why.
- While an organization is paused, asking a booker for a new time is shown switched off with the reason, and administrators get a link to add billing.
- The event type setting that keeps a booker's notes out of your calendar is now named for what it does: Leave the booker's notes out of calendar events.
- In the Go to… menu every page has its own icon, everything you can create carries a plus, and the search box looks like the other fields.

### Fixed
- Typing something that is not a number into a team's limit is now refused at the field instead of removing the saved limit.
- On a phone, a long title or name in Home's Coming up list now wraps instead of being cut.
- In dark mode, the search box in the event type editor's menu no longer turns white when it has the focus.

## [0.41.0] - 2026-12-23

Jump to any page or action from the keyboard, and Settings in a clearer order.

### New
- Press Ctrl K (⌘K on a Mac), or Go to… at the top of the sidebar, to search every page you can open and start something new, such as an event type, a schedule or an invitation.

### Improved
- Settings lists the organization's sections in a steadier order: General, Users, Access, Branding, Payments, Billing, Integrations, Audit log. Help is always at the foot of the list.
- A setting you can't change is shown switched off, with one line saying why and who can change it: your email address, a member's settings while an administrator is signed in as them, verifying a domain the plan doesn't include, and a sign-in rule fixed by whoever runs the server.

## [0.40.1] - 2026-12-23

An organization always keeps an administrator, and two smaller fixes.

### Security
- Fixed a security issue in Settings; update recommended.
- Takes the published security fixes for a library that writes the text version of emails.

### Fixed
- The only administrator of an organization can no longer delete their own account and leave it with nobody in charge. Profile says so and points to Users, where you make someone else an administrator first.
- When an event type can't be deleted, the reason now shows in your language.

## [0.40.0] - 2026-12-20

Paying for a plan on a hosted MeetPad now gives your business a proper invoice, in the price you were shown.

### Security
- Fixed a security issue in a system tool the server image ships with; update recommended.

### New
- Checkout asks for your billing address, and a business can add its VAT or other tax number; both are on your invoices.

### Fixed
- Checkout charges the price and currency shown under Settings > Billing, instead of switching to your local currency with a conversion fee.

## [0.39.0] - 2026-12-17

A hosted MeetPad can now let people start a free trial, set up their own organization and pay per seat. On your own server nothing changes unless you turn it on.

### New
- Start a free trial at /start with Google, Microsoft or your work email, name your organization and pick its address.
- First steps help you connect a calendar, create an event type from a template and invite your team; you can skip any of them.
- Home lists what is left to set up, and you can tick off what you don't need.
- Administrators see the days left in the trial, and add, change or cancel a plan under Settings > Billing, paid monthly or yearly.
- When a trial or plan ends, booking pages stop taking new bookings until billing is added; bookings already made stay.
- Emails tell administrators before a trial ends, when it has ended and before any data is deleted.
- Forgot your organization's address? Enter your work email at /start/login and get a link to it.

### Fixed
- Home greets people who haven't given their name yet without a stray comma.

## [0.38.1] - 2026-12-16

The 0.38.0 release did not build; 0.38.1 brings its changes.

### Fixed
- Same changes as 0.38.0, released: install this version to get them.

## [0.38.0] - 2026-12-16

Apps can make meeting rooms on any MeetPad site, not only one with its own meeting server.

### New
- Without a meeting server of its own, a site makes app rooms on your connected Zoom, or else on Jitsi.
- An app can ask for a room on Jitsi or Zoom, and each room says which video service it is on.

### Improved
- Disconnecting Zoom no longer stops you from moving or cancelling rooms made on it; they change in MeetPad alone.

## [0.37.0] - 2026-12-16

MeetPad is now spelled with a capital P.

### Improved
- MeetPad is now spelled with a capital P on every page, in every email and in the docs.
- A site that kept the built-in name or welcome text shows the new spelling after the update; a name you chose stays as it is.
- New two-factor set-ups show MeetPad in the authenticator app; ones set up before keep their name.

## [0.36.0] - 2026-12-15

Apps can match a booking with its event in your calendar.

### New
- A booking read through the REST API now includes the ID its event has in Google and CalDAV calendars and in its calendar file, so an app can show the two as one.

## [0.35.0] - 2026-12-15

Two new server commands set up an organization's apps and people without signing in to its site.

### New
- The create-app command installs an app for an organization, with the scopes you name or those of another organization's app, and writes its secret to a new private file instead of showing it.
- The add-member command adds a person to an organization as an active member with a verified address, or as an administrator, and sends no email unless you ask it to invite them.

## [0.34.2] - 2026-12-15

A fix for Settings > Integrations on a phone.

### Fixed
- On a phone, Settings > Integrations shows the full date and time an app was last used, on two
  lines where it needs them, instead of cutting it off.

## [0.34.1] - 2026-12-11

### Changed
- **The landing page shows one Sign in button** where sign-up would end at the same sign-in: when
  the organization signs in through its identity provider only (`OIDC_ONLY` or its own choice), or
  its sign-up is closed (`invite_only`, `disabled`). "Get started" stays beside "Sign in" only where
  `/signup` makes an account with an email address: sign-up open, or a new server's first account.
  `/signup` itself is unchanged.

## [0.34.0] - 2026-12-10

One server can sell organizations under more than one offer, each with its own base domain and,
optionally, its own sender: hosted Meetpad customers on `{slug}.meetpad.app` and Soluma Cloud
businesses on `{slug}.meet.soluma.io`, on the same server
([self-hosting](docs/03-architecture/self-hosting.md#offers-a-base-domain-and-sender-each),
[ADR-0023](docs/adr/0023-many-organizations-in-one-server.md)). A server with one organization, or
one that keeps `PLATFORM_BASE_DOMAIN`, behaves as before and needs no change. Migration
`0044_organization_offer`.

### Added
- **Offers.** `PLATFORM_BASE_DOMAINS=hosted=meetpad.app,soluma=meet.soluma.io` gives each offer a
  base domain, in place of `PLATFORM_BASE_DOMAIN`; `PLATFORM_DEFAULT_OFFER` (default: the first)
  is the offer of an organization created without one. Both are checked at startup, and setting
  `PLATFORM_BASE_DOMAIN` beside `PLATFORM_BASE_DOMAINS` is refused.
- **An organization's offer** (`offer` in the platform API's create, read and update; `--offer` in
  `cli create-organization` and `cli update-organization`). A new organization's primary host is
  `{slug}.{its offer's base domain}` unless a host is given. Changing the offer never moves the
  organization's hosts: serve it on the new base domain with `cli add-domain ... --primary`.
  The organization object also shows its `baseDomain`, and `organization.created` carries the offer.
- **`PLATFORM_SENDERS`:** an offer's sender on the shared SMTP server,
  `hosted=Meetpad <hello@meetpad.app>` (a bare name keeps `SMTP_FROM`'s address), so its
  organizations send as `"Acme via Meetpad"`. Offers not listed send as `SMTP_FROM`, as before.
- `cli list-organizations [<id>]`: organizations with their offer, base domain and hosts, as JSON.

### Changed
- Hosts at or under any offer's base domain can't be added as custom domains.
- The CNAME target shown for a custom domain is the organization's subdomain under its own offer's
  base domain, when it has one.

## [0.33.2] - 2026-12-10

No new configuration or migration.

### Fixed
- **A new organization's invitation names the sign-in it really has.** On a server with
  `OIDC_ONLY` and an `OIDC_*` provider, the first admin's invitation from `create-organization`
  or the platform API said "Sign in with {provider}", but that provider belongs to the `default`
  organization only, and the new organization's sign-in page has no such button. The invitation
  now names the organization's own provider when it signs people in only through one, and
  otherwise "Email me a sign-in link".
- **A suspended or cancelled organization's pages answer 403.** The "Not available" notice came
  with status 200; it is now 403, as the organization's API answers, and still `noindex`. The
  health endpoints keep answering 200 on its host.

## [0.33.1] - 2026-12-10

No new configuration or migration of its own. From 0.32.x, 0.33.0's migration
`0043_custom_domains` runs on start as usual.

### Fixed
- **The operator's own organization keeps the plain sender.** With `MULTI_TENANT=true`, an
  organization whose name is `SMTP_FROM`'s own brand (the same name, or its first whole words, any
  case: "Soluma" and `Soluma Meet <no-reply@soluma.io>`) sends as `SMTP_FROM` again, not as
  "Soluma via Soluma Meet". Other organizations, and every workflow step's own sender name, keep
  "{name} via {app}".

### Added
- `cli update-organization <id> --slug <slug>` changes an organization's slug, with the same rule
  as at creation (2 to 63 lower-case letters, digits and dashes) and no other organization's. Its
  id, data and hosts stay.
## [0.33.0] - 2026-12-10

An organization on a server with several organizations can serve its booking pages on a domain of
its own, proven with a DNS TXT record, with certificates from the reverse proxy on demand
([ADR-0023](docs/adr/0023-many-organizations-in-one-server.md), Stage 7). A server with one
organization behaves as before and needs no change. Migration `0043_custom_domains`.

### Added
- **Custom domains** under Settings > General > Domains (administrators, `MULTI_TENANT=true`
  only): add a domain such as `book.acme.com`, see the TXT record
  (`_meetpad-challenge.book.acme.com`) and the CNAME to create, verify it, make it the primary
  domain, remove it. Once verified it serves the organization's booking, team and form pages and
  embeds; as the primary domain, links in emails, calendar files and embed snippets use it.
  Sign-in and the app stay on the organization's own subdomain: those pages redirect there from a
  custom domain, so identity providers and OAuth apps keep their registered addresses.
- **Re-checks:** an hourly job looks every custom domain's record up again. A domain whose record
  has been gone for 72 hours stops serving (the subdomain becomes primary again if needed); a
  domain waiting for verification is verified once its record shows.
- **`GET /api/platform/v1/domains/allowed?domain=`** for the reverse proxy's on-demand TLS check
  (Caddy's `ask`): 200 only for hosts the server serves. Cached and rate limited. A tested Caddy
  setup is in `deploy/caddy/Caddyfile`, documented in
  [self-hosting](docs/03-architecture/self-hosting.md#custom-domains-and-on-demand-tls).
- **`DOMAIN_DNS_SERVERS`** (optional): the DNS servers for the TXT lookups; default the system's.
- **CLI:** `verify-domain <host> <organization> [--primary]`; `add-domain --custom` prints the TXT
  record to publish.

### Changed
- A plan without custom domains (`customDomains: false` through the platform API) refuses adding
  and verifying them, and stops the organization's verified custom domains serving at once.
- The platform API's organization `hosts` lists only hosts that serve (unverified custom domains
  are left out).
- With `MULTI_TENANT=true`, sign-in, its callbacks and SAML always use the organization's
  subdomain, even when a custom domain is its primary.

## [0.32.0] - 2026-12-10

A server with several organizations can be run by a control plane: a platform API and CLI create,
update and suspend organizations and read their usage, and the plan's limits apply through one
place ([ADR-0023](docs/adr/0023-many-organizations-in-one-server.md), Stage 5). A server with one
organization behaves as before, has no limits and needs no change. Migration
`0042_organization_platform`.

### Added
- **Platform API** at `/api/platform/v1` ([docs/api/platform.md](docs/api/platform.md)), on only
  with `MULTI_TENANT=true` and `PLATFORM_API_TOKEN`, and only on a host no organization has:
  create, list, read and update organizations, and read an organization's seats and bookings for a
  period. The CLI does the same: `create-organization --admin-email`, `update-organization`,
  `organization-usage` and `add-domain --custom`.
- **A new organization starts invite-only** and its first administrator gets an email invitation
  from the organization's own host (`{slug}.PLATFORM_BASE_DOMAIN` unless a host is given).
- **Plan limits per organization:** seats (accounts that aren't disabled), SMS per day, and
  whether custom domains are allowed. Set through the platform API or the CLI; none by default.
- **Suspended and cancelled organizations** keep their data; their pages show "Not available",
  their sign-in and API answer 403, and their scheduled work (workflows, SMS, webhooks) is dropped
  while emails, payments and refunds still settle.
- **Platform events** (`organization.created`, `organization.suspended`,
  `organization.seats_changed`) POSTed to `PLATFORM_EVENTS_URL`, signed with
  `PLATFORM_EVENTS_SECRET` like webhooks.

### Changed
- With `MULTI_TENANT=true`, an organization's first account no longer becomes its administrator by
  itself; the platform invites the administrator. A server with one organization keeps the rule.

### Deprecated
- `/api/payments/stripe/webhook` without an organization still serves the `default` organization
  in 0.32 and goes in a later release. Point the Stripe endpoint at
  `/api/payments/stripe/webhook/default`.

## [0.31.0] - 2026-12-10

Each organization on a server signs in through its own identity provider, connects calendars and
sends email under its own name ([ADR-0023](docs/adr/0023-many-organizations-in-one-server.md),
Stage 4). A server with one organization behaves as before and needs no change. Migration
`0041_tenant_sso`.

### Added
- **An identity provider per organization**: `cli set-oidc-provider` and `remove-oidc-provider`.
  `OIDC_*` stays the `default` organization's.
- **The organization claim** (`--required-org`): with several organizations of one Zitadel instance,
  a sign-in whose `urn:zitadel:iam:user:resourceowner:id` claim names another organization is
  refused before any account is created, with "This account belongs to another organization".
- **`--oidc-only`** locks an organization to its identity provider, whatever its administrator
  chooses under Settings > Access.
- **An SMTP server per organization**: `cli set-smtp` and `remove-smtp`.
- `SMS_SERVER_DAILY_LIMIT` (optional): a daily SMS cap for all organizations together.

### Changed
- On a server with several organizations, email is from `"{organization} via {app}"` at the
  `SMTP_FROM` address, and a workflow's sender name gets the same suffix.
- The calendar OAuth callback (Google, Microsoft, Zoom) carries the organization in its state and
  sends the browser on to the organization's host; the redirect URI stays `APP_URL`'s.
- SAML's service provider URLs are on the organization's own host, and two organizations may claim
  the same email domain for SAML and for delegation.
- The SMS per-number cap also counts across all organizations.
- `cli rotate-keys` covers identity provider secrets and SMTP settings.

### Deprecated
- `/api/payments/stripe/webhook` without an organization still serves `default`, past the 0.31
  announced in 0.30: a later release removes it and says so in its upgrade notes.

## [0.30.0] - 2026-12-10

Each organization on a server has its own settings, links and payment account
([ADR-0023](docs/adr/0023-many-organizations-in-one-server.md), Stage 3). A server with one
organization behaves as before and needs no change. Migration `0040_organization_settings`.

### Added
- **Access settings that were environment variables.** Under **Settings > Access**, an
  administrator chooses the booking check (captcha), the websites allowed to embed booking pages,
  and whether people sign in only through the identity provider. "Server default" keeps
  `CAPTCHA`, `EMBED_ALLOWED_ORIGINS` and `OIDC_ONLY` in charge, as before; `SIGNUP_MODE` was
  already a setting.
- **A Stripe account per organization**, with its webhook at
  `/api/payments/stripe/webhook/<organization>`, checked with that organization's secret.
  Settings > Payments shows the URL.
- `ICAL_UID_DOMAIN` (optional): the domain in calendar invitations' `UID`s. Defaults to the host of
  `APP_URL`, as before.
- `cli rotate-keys` without `ENCRYPTION_KEY_PREVIOUS` binds values sealed before 0.30 to their
  organization.

### Changed
- `instance_settings` is now `organization_settings`, one row per organization; `payment_settings`
  is keyed by organization too.
- Links in emails, reminders, invitations and calendar files point at the organization's own host
  (`APP_URL` on a server with one organization).
- Sealed values (calendar tokens, payment keys, webhook secrets) carry their organization, so one
  copied into another organization's row doesn't open. Values sealed by 0.29 keep opening.
- Limits on public booking endpoints count per organization, and one address across all
  organizations up to four times one organization's allowance.
- Saving settings clears only that organization's cached pages.

### Deprecated
- `/api/payments/stripe/webhook` without an organization serves the `default` organization until
  0.31. Point the Stripe endpoint at `/api/payments/stripe/webhook/default`.

## [0.29.0] - 2026-12-09

One server can serve several organizations, each on its own hosts and with its own accounts
([ADR-0023](docs/adr/0023-many-organizations-in-one-server.md), Stage 2). It is off unless you set
`MULTI_TENANT=true`: a server with one organization keeps its setup and behaves as before.
Migration `0039_tenant_requests`.

### Added
- **Organizations on their own hosts.** With `MULTI_TENANT=true`, the request's host names its
  organization (`organization_domain`), and a host no organization has answers 404. Booking paths
  stay the same on every host. See [database roles](docs/03-architecture/self-hosting.md#database-roles).
- **An account per organization.** The same email signs up separately on two organizations' hosts,
  with its own password and session; sign-in cookies never leave their host. Emailed links point at
  the organization's own host.
- **Two database roles.** `DATABASE_URL` can be an app role under row-level security, with the
  owner in `DATABASE_OWNER_URL` for migrations, the job queue and metrics. With `MULTI_TENANT=true`
  the server refuses to start on a role that would skip row-level security.
- **CLI:** `grant-app-role`, `create-organization` and `add-domain`; `create-admin` and
  `reset-two-factor` take `--organization`.

### Changed
- Emails, usernames, team slugs, blocklist entries, SSO provider ids, delegation domains, instance
  invitations and sign-in rate limits are unique per organization instead of per server. On a
  server with one organization this is the same.
- Jobs carry their organization and run as it. Jobs queued by 0.28 run as the one organization.
- Caches and the API's rate limits are kept per organization.

## [0.28.2] - 2026-12-09

Six small fixes found in the 0.28.1 release screenshots. No migration.

### Fixed
- **Tabs on a phone show that there are more.** A row of tabs wider than the screen (a team's
  Event types, Members, Availability, Schedules…; Bookings' Upcoming, Unconfirmed, Past, Cancelled)
  cut its last tab at the edge with nothing to say more followed. The edge that hides tabs now
  fades under a chevron; tap it, or swipe, to see the rest. Keyboard and screen reader users reach
  every tab as before.
- **Long usernames and addresses stay whole.** An email or a username too long for its line was
  broken in the middle ("/luis-mxgeyyw" then "s"). It now ends in "…" with the full text shown on
  hover, and an account's email and username wrap between them, not inside.
- **Event types: a team's event type has its ⋮ for everyone.** A host who doesn't run the team saw
  an empty space where other rows have ⋮. It now offers **Copy link** and **Preview page**; those
  who run the team also get **Edit**.
- **One look for field labels.** Routing form editors (and a few sheets and dialogs) labelled their
  fields in bold dark text while settings forms use small grey labels. Every signed-in form now
  uses the small grey label. Booking and sign-in pages keep theirs.
- **The event type editor's Hidden switch says "Hidden" on a phone.** Below 600 px it showed only
  the switch.
- **Development:** the test seed behind the release screenshots and the layout check leaves one set
  of example data per run, not a second copy beside the first.

## [0.28.1] - 2026-12-09

A sheet's footer no longer offers "Cancel" where nothing can be cancelled, and two fixes found in
the release screenshots. No migration.

### Fixed
- **Bookings: the booking sheet's footer says Close.** Its first button only goes back to the list,
  but it said "Cancel", which read as cancelling the booking. It now says **Close**; cancelling
  stays where it was, under ⋮ > **Cancel booking**, with its dialog, reason and emails to the
  attendees. The **Embed** sheet, which saves nothing either, says Close too. Sheets with a form
  keep Cancel, which drops what you typed.
- **Managed event types: Availability points to Assignment.** It said "Choose the hosts in Hosts",
  but a managed event type has no Hosts section; its members are chosen under **Assignment**.
- **German:** six texts of the event type editor addressed you with "du"; they now use "Sie" like the
  rest of the app.

## [0.28.0] - 2026-12-09

The database is ready for several organizations in one server
([ADR-0023](docs/adr/0023-many-organizations-in-one-server.md)). Nothing changes for a server with
one organization: same setup, same behaviour. Migration `0038_organizations`.

### Added
- **Organizations in the database.** A new `organization` table, with every existing row in the
  organization `default`. Every other table carries `organization_id`, and PostgreSQL row-level
  security shows a database user that is subject to it only the rows of its own organization.
  References between tables include the organization, so a row can't point into another one.
- **Two database roles** are documented ([database roles](docs/03-architecture/self-hosting.md#database-roles)):
  the owner, which runs migrations, and an app role for a server with several organizations. The
  app keeps connecting as the owner in this release.
- Tests that read the database catalog and fail for any table that skips isolation, and a test,
  generated for every table, that one organization can't read, change or create another's rows.

### Changed
- **PostgreSQL 15 or later is required** (the bundled database is 16). The migration stops with a
  message on an older server, before changing anything.
- `sso_provider`'s unused `organization_id` column, from the SSO plugin, is now
  `sso_organization_id`.

### Upgrade notes
- Pull and restart, as usual. If the app connects as a database user that does not own the tables
  (not a documented setup), point it at the owner: such a user sees no rows from this release on.
  See [upgrading to 0.28](docs/03-architecture/self-hosting.md#upgrading-to-028-organizations-in-the-database).

## [0.27.3] - 2026-12-09

Polish left by 0.27.2: empty cells, hints, the save footer on team settings and apps, and a few
places that did not follow the app's own patterns. No migration.

### Changed
- **Team settings and an installed app save from the footer** like every item's page: Cancel and
  Save at the foot, "Unsaved changes · Discard" while you edit, "Saved." after a save. They no
  longer save each field as it changes.
- **A sheet's footer has Cancel** beside its action (single sign-on, webhooks…), and a focused field
  draws one ring, its border.
- **Signed-out pages start at the top** (sign-in, sign-up, the landing page), like the booking pages
  and the signed-in app, instead of sitting in the middle of the window.
- **Home's "Your booking page"** is a row like the others: Copy link beside the link, under it on a
  phone.
- **"+ Add an override"** is the section's add button, at the end of the Date overrides heading.
- **Event types on a phone**: a count says what it counts ("3 this week"), and a team row's "On"
  sits on the title's line where the switch is.
- **Routing form questions** have visible Question and Identifier labels.

### Fixed
- An empty table cell shows "—" (a user's username, a blocklist reason, an audit IP, attribute
  options, a member's manager and attribute values) instead of nothing.
- The Access "Invite only" hint describes invite-only sign-ups, and each sign-up mode has its own
  hint; the event type's time zone select no longer talks about leaving it empty.
- A URL parameter in a hint (`?layout=week`, `?company=ACME`) no longer breaks after its "?".

## [0.27.2] - 2026-12-09

Every field in the app looks the same, one setting on or off is always a switch, the event type
editor's column lines up, the troubleshooter reads on a phone, a seat holder is asked why they
leave, and a refused booking keeps the booker's email code. No migration.

### Changed
- **One field look** (UI-SHELL). Text fields, selects, the searchable lists (time zone, people) and
  date pickers share one border, corner and background, and a list field ends with one chevron (⌄),
  the Preferences time zone too. The schedule's filled time fields and the lighter searchable lists
  are gone, and a field with a prefix (your username's address) looks like the event type's URL.
- **A switch turns one setting on or off; a checkbox picks from a list.** The event type editor's
  settings, a question's Required and Hidden (also a routing form question's Required), a host's
  Fixed and a date's "Unavailable all day" are switches now.
- **Event type editor:** selects fill the column and the Locations Add button ends on its edge; the
  Workflows heading sits where every section's does, and Hosts and Assignment put their intro where
  the others do; the round robin's balance window is a row like the other settings; a setting that applies only when another is on
  (confirm close to the start, the allowed email domains) is a row of its own with its hint under its
  name; the time slots in the preview read "9:45 AM" again.
- **A managed copy's notice speaks of the section shown**: what follows the team there, or that its
  settings are your own, instead of always the booking page's address.
- **The troubleshooter on a phone**: the event type, host and date fill the width one under the
  other, and the reason a time is not offered sits under its status instead of a squeezed column.
- **Routing forms:** the add-question list fills its line up to Add, and Questions and Rules read like
  the form's other labels.

### Fixed
- **A seat holder giving up their seat is asked for the cancellation reason** (EVT-012). When the
  event type asks bookers for a reason to cancel, a seat holder could still give up their seat
  without one, and a reason they gave never reached the host. The seat's cancel form now asks like
  the normal one, the server refuses an empty required reason, and the host's email says why. When
  the last seat goes, the cancelled booking keeps the reason.
- **A refused booking no longer uses up the booker's email code** (EVT-022). The code was used up as
  soon as it was checked, so a booking refused afterwards (the booker's limit reached, the time just
  taken, a repeated submit) left the booker needing to press Resend. The code is now used up only
  when the booking is made; the same code works for the next try, and wrong codes still count
  against its five attempts.

## [0.27.1] - 2026-12-09

A deletion's cancellation emails can't be lost any more, a booker who cancels just before their
host's deletion gets their own cancellation email, and an administrator's **Open booking** in
Settings > Payments opens the booking. No migration.

### Fixed
- **A deletion's cancellation emails survive a crash** (ADM-006). Deleting an account emailed the
  invitees of the bookings it cancelled only after its transactions, so a server stopping in
  between (a longer window since 0.24.0 waits for Stripe) lost those emails. Each cancellation now
  queues its invitees' emails in the same transaction, with the refund and the record that the
  booker was told of it.
- **A booker who cancels just before their host's account is deleted gets their own cancellation
  email** (PAY-004). If that deletion then stopped (Stripe refused or couldn't be reached), the
  booker got the deletion's refund notice instead, without the calendar cancellation. The deletion
  now leaves the telling to the booking's own job and tells the booker itself only when it goes
  through; a fallback 30 minutes later tells anyone still not told (also when a booking's job died
  before its emails).
- **An administrator's Open booking in Settings > Payments opens the booking**, also when someone
  else hosts it: its details and payment beside the administrator's bookings, with **Mark as
  checked** and none of the host's actions. Before, it opened the administrator's own bookings.

### Changed
- When Stripe keeps refusing a deletion's refund or checkout close, the message now says what to
  do: an administrator refunds the payment or expires the checkout in Stripe's Dashboard, then
  deletes again; a person deleting their own account asks an administrator.

### Upgrade notes
- Update the worker as well as the web service: it runs the new `payment.tell` queue. No
  migration and no new setting. Rolling back to 0.27.0 needs nothing else (0.27.0 leaves queued
  `payment.tell` jobs alone).

## [0.27.0] - 2026-12-09

Every page follows the same layout rules at desktop and phone widths, and the names kept from before
0.21 for upgrades are gone. No migration.

### Changed
- **Save sits under the form it saves.** On a settings page, a schedule, a routing form or the event
  type editor, the save bar's buttons end on the form column's right edge instead of the screen's,
  and a tab row's end slot (a routing form's owner) ends on the content's edge.
- **Every editor has Cancel** beside Save, a button of the same size, back to the list the item
  belongs to: schedules, routing forms and every section of the event type editor.
- **Short tables stay in the column.** Integrations > Apps and Calendars and a member's Integrations
  are settings pages: their tables (calendar delegation, connected apps) keep to the 760 px column.
- **A nested page names itself on a phone**: the top bar says "Working hours" or "Project intake",
  with the back arrow to Availability or Routing forms, instead of only the place's name.
- **Rows on a phone are drawn one way**: Home's "Needs you" puts each action under its text; a
  routing form question's type, Required and ⋮ share one line; a rule's ⋮ stays beside its name.
- **The audit log on a phone**: the time wraps instead of being cut, and the filters fill the
  width (From and To half each).
- **Signed-out pages are one card**: sign-in, sign-up, password reset, the booking pages and the
  public routing form are a centred, rounded card from 600 px and the whole width on a phone, like
  the landing page.
- **Booking pages keep the way back** to the host's or team's page on a phone.
- **A routing form's fields use the form column**: Name takes the whole line when there is no Owner
  field beside it.
- **Time fields show their time as soon as the page loads**, not an empty box until it is ready.

### Removed
- **The compatibility names from before 0.21**: the `opencalendar_*` metric aliases (only the
  `meetpad_*` names are published), the old first-admin lock key, and the `oc_oauth` cookie read
  during calendar and app connections. An OAuth connection started on 0.20 or earlier and finished
  after this upgrade has to be started again.

## [0.26.0] - 2026-12-08

Six settings the event type editor lacked, each in its section. Migration 0037 adds their columns;
existing event types keep today's behaviour.

### Added
- **Booking form: first and last name.** Ask for them in two fields instead of one name; prefill
  links can use `firstName` and `lastName`. Event types that had this turned on through the API
  can now be booked from the booking page.
- **Privacy & security: confirm the booker's email with a code.** The first press on Confirm
  emails a code; the booking is made once it is entered. A reschedule through the booking's own
  link is not asked again.
- **Privacy & security: leave the booker's notes out of calendar events** written to connected
  calendars and attached to emails. The emails and Meetpad still show them.
- **Reschedule & cancel: require a cancellation reason** from the booker, the host, or both. The
  server refuses an empty reason on every path (booking link, dashboard, team admins, bulk cancel,
  REST API); cancellations Meetpad makes itself are never asked.
- **Limits & buffers: only the first free time of each day.** Counted in the host's schedule time
  zone; a later time cannot be booked with a crafted link either, and the troubleshooter explains
  the hidden times.
- **Confirmation: reply-to address** for the booker's emails (confirmations, reminders,
  cancellations, reschedule requests), used even when the host's email is hidden.
- **Appearance: the layout the booking page opens in, and the first day of its week.** A
  `?layout=` link still wins; the week follows the host's setting unless one is chosen.

### Changed
- A reschedule request email follows "Hide my email address from bookers" like the other booker
  emails.

## [0.25.0] - 2026-12-08

The event type editor takes over the sidebar, like Settings: its sections in four groups, each at
its own address, with a live preview of what bookers see beside the settings. No migration.

### Changed
- **The event type editor has its own sidebar.** Opening an event type replaces the app's nav with
  **Back to Event types**, a search over the settings, and the sections grouped as Setup (Basics,
  Availability, or Hosts / Assignment for a team), Booking experience (Booking form, Confirmation,
  Appearance, Payments & seats, Recurring), Policies (Limits & buffers, Reschedule & cancel,
  Privacy & security) and Automation (Apps, Workflows, Webhooks), with **Help** at the foot. A
  section holding a refused value gets a red dot. On a phone the same nav is in the menu.
- **Each section has its own address** (`/event-types/<id>/limits`,
  `/teams/<team>/event-types/<id>/hosts`). What you type stays while you move between sections,
  and the Save bar at the foot of the settings saves them all at once, a team's hosts or a managed
  type's assignments included ("Save hosts" and "Save assignments" are gone). The old addresses
  (`/event-types/<id>` and its `?section=` tabs) redirect to the matching section.
- **Every setting moved to the section it belongs to**: durations and locations under Basics; the
  schedule and conflict calendars under Availability; questions and guests under Booking form;
  event name and redirect under Confirmation; layouts and a fixed time zone under Appearance;
  payment and seats together; buffers, notice, start times, the booking window and limits under
  Limits & buffers; cancel and reschedule rules under Reschedule & cancel; requires confirmation,
  email domains, hiding your email and single-use links under Privacy & security.
- **Hidden is a switch in the editor's top bar**, beside the ⋮ menu, and is saved with the rest.
- **A new event type** asks only for its title, length, description and locations; saving opens
  the editor on Basics (a team's on Hosts or Assignment).

### Added
- **A live preview beside the settings**: the booking page as it will look (title, description,
  durations, layouts and fixed time zone follow what you type; times come from the last save), the
  filled-in booking form under Booking form, and the confirmation page under Confirmation and
  Reschedule & cancel. Below 1120 px of room a Settings / Preview switch shows one at a time.
- **Apps** lists the calendar and meeting accounts the event type uses, and **Webhooks** lists the
  webhooks told about its bookings (by host; an admin manages them from there).

### Fixed
- **A calendar change shows on the booking page at once.** Connecting, removing or turning
  conflict checking on or off for a calendar (or changing an event type's own list) no longer
  waits out the few seconds the booking page keeps the busy times it read.
- **Saving a team event type says "Event type saved."**, as a personal one does.

## [0.24.0] - 2026-12-08

Deleting an account settles its money with Stripe before anything goes, a charge other than the
price is marked for review, and a booker is told of a refund exactly once. Migration 0036.

### Changed
- **Deleting an account waits for Stripe, and stops if Stripe says no** (ADM-006, PAY-003/004).
  Before the account goes, every open checkout of its bookings is closed and every refund due is
  sent at Stripe (in full for the bookings the deletion cancels; by the event type's policy for a
  booking the booker cancelled earlier), and the deletion waits for the answers. If Stripe refuses
  a refund or a close, or can't be reached, nothing is deleted and a message says so: the account
  is left as it was (deleted by an administrator, it stays disabled and without administrator
  rights), the bookings cancelled so far stay cancelled and their invitees are emailed,
  and deleting again carries on. While payments are switched off, an account with payments to
  settle can't be deleted (nothing changes). Payment records stay after the account, as before.

### Added
- **A payment charged at another amount than the price is marked for review** (PAY-003). The
  booking is still confirmed; the payment records what Stripe charged (refunds are based on it) and
  keeps the price. Its host sees **Check payment** on the booking, with the charge and the price
  and **Mark as checked**; administrators see a **To review** list in **Settings > Payments**. The
  audit log records `payment.amount_mismatch` and `payment.reviewed`. The REST API's `payment`
  object has `expectedAmount`, `expectedCurrency` and `reviewedAt`.

### Fixed
- **A booker is never emailed twice about the same refund** (PAY-004). Whoever tells the booker
  first (the booking's job, a deletion, a late payment's notice) records it on the payment, in the
  same transaction as the email, so a retried job or a deletion much later sends nothing more, even
  after the queue forgot the email.
- **A paid booking deleted while its job waited to retry, with nothing to refund, now tells its
  booker** that no refund is due under the host's cancellation policy. Before, nobody was emailed.
- **On a phone, a booking row keeps its time on one line** when it carries two badges.

### Upgrade notes
- Migration `0036_payment_review_and_refund_told` adds four nullable columns to `payment`, a
  partial index and a check, and records as told the refunds of bookings cancelled or declined more
  than a day before the upgrade. Update the worker as well as the web service: the booking job
  changed. Rolling back to 0.23.0 needs no schema change (it ignores the new columns).
- Reassigning a booking that is awaiting payment stays refused by the server (since 0.18.0).

## [0.23.0] - 2026-12-08

Single sign-on tested against real identity providers: Keycloak in CI, authentik in a lab run.
Keycloak's metadata now saves, and each SAML provider can allow sign-in started at the identity
provider. No migration.

### Added
- **Sign-in started at the identity provider, per SAML provider** (AUTH-007). **Settings > Access
  > Single sign-on**, a provider's **Allow sign-in from the identity provider**: people can then
  start from the identity provider's app list (Keycloak's account console, authentik's library,
  Entra's My Apps) and land on **Home**. Off by default. A provider that doesn't allow it now says
  so on the sign-in page ("This sign-in was started at the identity provider…") instead of a
  general failure. The responses pass every other check as before: signature, audience,
  recipient, timestamps, single use and domains.
- **Single sign-on guide for administrators**: Keycloak and authentik, SAML and OpenID Connect,
  click by click, plus Google Workspace and Entra ID
  ([docs/06-user-guide/single-sign-on.md](docs/06-user-guide/single-sign-on.md)).
- **SSO lab** (`tests/sso/lab.sh`): Meetpad's production build against Keycloak 26.8 (realm
  from `dev/keycloak/meetpad-realm.json`) in a new CI job, and against authentik 2026.8
  (`dev/authentik/meetpad-blueprint.yaml`) on demand. It signs in by SAML from both ends and by
  OIDC, and checks the refusals: unsigned, wrong certificate, tampered, replayed, wrong domain,
  expired, and clocks more than 5 minutes apart.

### Fixed
- **Keycloak's SAML metadata is accepted.** Keycloak's realm metadata says
  `WantAuthnRequestsSigned="true"` for every client, and Meetpad refused it ("asks for signed
  requests"). It is now saved with `false`; the guide has the Keycloak client setting that
  matters ("Client signature required" off).
- **A sign-in link opened twice explains itself.** Opening a Google, Microsoft or single sign-on
  callback again (a second tab, a link pasted into another browser) sent people to the landing
  page with nothing said. They now come back to the sign-in page, which says "Sign-in didn't
  complete" (AUTH-007).

### Upgrade notes
- No migration and no new setting. Existing SAML providers keep refusing sign-ins started at the
  identity provider until an admin turns the switch on. Rolling back to 0.22.0 needs no schema
  change; a provider saved with the switch on is then refused again at those sign-ins.

## [0.22.0] - 2026-12-08

People show with their pictures in Users and Members, bookings of a managed event type's copies
carry their team, the routing-form export names the event type, and every section that lists
records has its own add button in its heading. No migration.

### Added
- **Settings > Users shows each account's username** in a column of its own (the address of their
  booking page).
- **The routing-form responses CSV has a `target_id` column** with the event type's ID (empty for a
  link or a message).

### Changed
- **Settings > Users and a team's Members tab show each person's profile picture**, like the rest of
  the app; initials only when there is none.
- **Bookings of your copy of a managed event type carry the team's badge** on Bookings and Home,
  in the team's own bookings list, and as `team` in the REST API's bookings. The Bookings page's
  Team filter files them under the team, not under Personal.
- **The routing-form responses CSV's `target` column names the event type** by its title ("Deleted
  event type" when it no longer exists) instead of "event type <ID>". A spreadsheet that read the
  ID from `target` should read `target_id` now.
- **Add buttons sit in their section's heading.** On pages that hold several lists (Settings >
  Access: single sign-on and the blocklist; Settings > Integrations: webhooks, apps and
  delegations), each section's **Add provider**, **Add entry**, **Create webhook**, **Install app**
  and **Add delegation** moved from the section's foot (or its search row) to the end of its
  heading's line. The top bar keeps one primary action per page. The blocklist's button now reads
  **Add entry**.

### Upgrade notes
- No migration and no new setting. Rolling back to 0.21.0 needs no schema change.

## [0.21.0] - 2026-12-08

The last OpenCalendar and LibreCal names become Meetpad names. Everything written for the older
names keeps working. No migration.

### Changed
- **App secrets start with `mp_app_`** (API-001). Secrets issued before, starting with `lc_app_`,
  are still accepted; rotate them when convenient.
- **Prometheus metrics are named `meetpad_*`** (NFR-010): `meetpad_bookings`,
  `meetpad_job_queue_jobs`, `meetpad_calendar_sync_errors`, `meetpad_invalid_credentials` and
  `meetpad_slot_request_duration_seconds`. Every metric is also still published under its
  `opencalendar_*` name with the same values, marked deprecated; 0.22 drops those aliases.
- **Embed frames post `source: "meetpad"`** (EMB-003) when their URL has `embedSource=meetpad`,
  which `/embed.js` and the embed builder's iframe code now add. A frame without it keeps posting
  `source: "opencalendar"`, so pages that listen to a frame directly keep working, and the loader
  accepts both. Routing forms pass the parameter on to the booking page. A page that uses the
  loader and also listens to its frames itself now gets `"meetpad"`; use `Meetpad.on` instead.
- **New installs get `meetpad` database names.** `docker-compose.yml` reads `POSTGRES_USER` and
  `POSTGRES_DB` from `.env`, and `.env.example` sets both to `meetpad`; without them Compose falls
  back to `opencalendar`, so an existing install keeps its database. The Coolify template's
  service, URL variable, volume and database are now `meetpad`. The development database
  (`docker-compose.dev.yml`, CI) is `meetpad`.
- Internal names: the admin role lock is `meetpad:first-admin` (0.21 also takes the older key, so
  processes of both versions exclude each other during a rolling upgrade), the OAuth connect
  cookie is `meetpad_oauth` (`oc_oauth` is still read), and the proxy's language header is
  `x-meetpad-lang`.
- A unit test (`lib/old-names.test.ts`) fails when an older project name appears outside the
  compatibility shims, the history and the attribution.
- The Coolify template pinned `0.13`; it now follows `0.21`.

### Upgrade notes
- **Nothing to change on upgrade.** No migration, no new required setting.
- **Compose installs made before 0.21:** do not add `POSTGRES_USER` or `POSTGRES_DB` to your
  `.env`. Your install keeps its `opencalendar` database and user; Postgres reads those variables
  only when it creates an empty volume
  ([database and volume names](docs/03-architecture/self-hosting.md#database-and-volume-names)).
- **Coolify deployments made before 0.21:** change the two image tags in the file you deployed;
  do not paste the new template over it, or Coolify starts an empty database beside the old one.
- **Prometheus:** move dashboards and alerts to `meetpad_*` before 0.22.
- **Development:** a `pgdata-dev` volume made before 0.21 keeps the `opencal` user; keep the older
  `DATABASE_URL` in `.env`, or start with a fresh volume.
- Rolling back to 0.21.0 needs no schema change. 0.20.2 does not know the `mp_app_` prefix: an
  app given a secret by 0.21 sends it with `lc_app_` in place of `mp_app_` (the rest is the same)
  until you upgrade again.

## [0.20.2] - 2026-12-08

A booker is told of their refund when the booking is deleted while its job waits to retry. No
migration.

### Fixed
- **A refund decided before a calendar sync retry still reaches the booker by email** (PAY-004).
  A cancelled or declined paid booking's job decides the refund, syncs the calendars, then emails.
  When the sync failed and the job stopped to retry, and the booking was deleted before the retry
  (with its event type, its team or its host's account), the refund was sent but the booker was
  never told. The job now keeps the booker's notice on the payment until it has emailed; a
  deletion that finds it sends it instead. The booker gets one email either way: the job's email
  and the deletion's notice share one job id, so a deletion that lands while the job emails sends
  nothing more.

### Upgrade notes
- No migration and no new setting. Update the worker as well as the web service: the booking job
  changed. Rolling back to 0.20.1 needs no schema change.

## [0.20.1] - 2026-12-08

Deleting an event type or a team settles its paid bookings the way deleting an account does. No
migration.

### Fixed
- **Deleting an event type no longer loses track of a booker's money** (PAY-003/004). The bookings
  deleted with an event type are past, cancelled or declined (upcoming ones still block the
  deletion). A cancelled booking whose checkout was still open (payments switched off, or Stripe
  unreachable) was deleted without its booker's refund notice, so a payment made then was refunded
  without an email; a paid booking cancelled moments before had its refund decided by a job that
  then found the booking gone. Now, before the bookings go, every open checkout is closed (at once,
  or by a queued retry) and keeps the booker's notice, and a refund not decided yet is decided by
  the refund policy and emailed to the booker. A paid request whose time passed without the host
  confirming it is declined, so it is refunded in full and the booker told. A past paid booking
  keeps its payment.
- **The same for every deletion that takes bookings with it**: a team event type with its members'
  managed copies, a managed copy taken away from a member, and a team. Removing a member deletes no
  booking (their copies stay as their own event types).
- **Deleting an account** now also emails the booker of a paid booking they cancelled shortly
  before whose refund was not sent yet, and declines and refunds a paid request never confirmed.

### Upgrade notes
- No migration and no new setting. Rolling back to 0.20.0 needs no schema change.

## [0.20.0] - 2026-12-08

Every booker whose money goes back is told so, and payments the server gives up on show in the
audit log. One migration, applied automatically on start.

### Fixed
- **A late payment is refunded and the booker is emailed** (PAY-003/004). A payment that comes in
  after its booking ended (the hold ran out, the booking was cancelled before it was paid, or its
  host's account was deleted while the booker was at the checkout) was refunded in full without a
  word. The booker now gets the cancellation email with the refund line ("Refund: €50.00 is on its
  way to your original payment method."), in their language, also when the payment arrives after
  the host's account is gone.

### Added
- **Payments the server could not settle are in the audit log** (ADM-010). A checkout close or a
  refund that spent its retries (for example while payments were switched off) is recorded as
  **Checkout could not be closed** or **Refund could not be sent**, under **All payment events**,
  with the reason, the amount and the Stripe checkout or payment ID to finish it in the Stripe
  Dashboard. See [Administration](docs/06-user-guide/administration.md#payments-the-server-could-not-settle).

### Upgrade notes
- Migration `0035_payment_refund_notice` adds the nullable column `payment.refund_notice_sealed`.
  No row is changed. Rolling back to 0.19.0 needs no schema change: 0.19.0 ignores the column.
- Key rotation (`rotate-keys`) re-encrypts the new column too.

## [0.19.0] - 2026-12-08

One app shell: every page has the same sidebar, the same top bar and the same content width.
No migration.

### Changed
- **Settings replaces the sidebar.** Inside **Settings** the sidebar becomes the Settings nav, with
  **Back to Meetpad** at its top, instead of a second column of sections beside the app's nav. On a
  phone the menu shows the Settings nav.
- **One content width.** Lists and tables (Bookings, Event types, Availability, Teams, Users, the
  audit log) use the full width; configuration pages and editors (Settings, an event type, a
  schedule, a routing form) are one column of at most 760 px. Both start at the same left edge on
  every page; nothing is centred any more.
- **One top bar.** Every page shows the icon and name of the sidebar item it belongs to (inside
  Settings, the Settings section), then the levels below it, such as "Event types / Intro call" or
  "Teams / Support / Office hours". The primary action sits at the right, with the ⋮ last.
- The event type editor's sections are a row of tabs under the top bar, as on other pages with
  tabs, instead of a column beside the form.

### Fixed
- Team event types on **Event types** had no booking link, and their **Where** and **This week**
  were empty. They now show their link (`/team/<team>/<event>`), their locations and this week's
  bookings (all of them for those who run the team, your own for a host). A hidden team event type
  is listed under **Hidden**.
- A used or expired single-use link now says when ("Used 2026-09-28").
- A routing form's **Responses** name the event type a response was routed to, instead of its ID.
- **Set up two-factor** in **Settings > Security** is a secondary button, like the other buttons on that page.
## [0.18.0] - 2026-12-08

Money stays right when an account is deleted or a booking would change hands. One migration,
applied automatically on start.

### Fixed
- **Deleting an account with paid bookings** (ADM-006, PAY-004). Deleting a host (by themselves or
  by an administrator) cancels as the host: every upcoming paid booking is refunded in full, and the
  bookers' cancellation emails say so. A checkout a booker still has open is closed before the
  account goes, and nobody is emailed about a booking that was never paid; a payment that still
  completes is refunded in full. A booker's own cancellation whose refund had not been worked out yet
  is refunded by the event type's policy. Before, open checkouts stayed payable for a booking that
  no longer existed, and paid bookings were never refunded.
- **Payments outlive their booking** (PAY-003). The record of a payment is kept, without the
  booking, when the booking goes with its host's account or its event type, so refunds, the end of
  a hold and Stripe's notifications (a late payment, a refund made in Stripe) still resolve.
- **Reassigning a booking awaiting payment** (TEAM-011, PAY-003) is refused by the server too, in
  the dashboard and the REST API (409, "This booking is waiting for its payment and stays with its
  host."). Removing its organizer from a team with "reassign" releases it instead of handing it on.

### Upgrade notes
- Migration `0034_payment_outlives_booking` makes `payment.booking_id` nullable and changes its
  foreign key from `ON DELETE CASCADE` to `ON DELETE SET NULL`. No row is changed. Rolling back to
  0.17.0 needs no schema change: the relaxed column and foreign key accept everything 0.17.0 writes.

## [0.17.0] - 2026-12-08

Follow-ups to 0.14.0 to 0.16.0: the audit log records what it missed, members hear when an admin
signs in as them, bookings awaiting payment show where they belong, and every old Administration
address opens its Settings page. No migration.

### Added
- **Impersonation email** (ADM-016). When an admin signs in as a member, the member gets an email
  in their language: who, when, until when at the latest, view only or with changes, the reason
  given, and a link to **Settings > Security** for the history and their consent.
- **Change an installed app** (API-007). Its page now saves a new name and other scopes as you
  change them, like other configuration pages; a scope change applies from the app's next request,
  with the same secret. Each change is in the audit log as "App changed", with the old and new
  values.

### Changed
- **Audit log** (ADM-010). Also records wrong two-factor codes at sign-in (as a refused sign-in of
  that account, never the code), server invitations sent, sent again, revoked and accepted (with the
  role they gave), cancelled team invitations, and team invite links made or revoked (never their
  token). Changes to team invitations and links now carry the request's address.
- **Bookings awaiting payment** (PAY-003) show to the host under **Upcoming** (own list, team views,
  counts and Home's Coming up), marked "Awaiting payment", instead of nowhere until they were paid.
  Their only action is Cancel, and the cancel dialog says that nobody is emailed.

### Fixed
- Old Administration addresses that had no redirect, such as `/admin/settings`, answered "Not
  found". They now open their Settings page (General, Access, Payments, Audit log, a team), and any
  other `/admin/...` address opens Settings.
- The reschedule-request email no longer puts a stray period after its "View or cancel the booking"
  link.

## [0.16.0] - 2026-12-08

Administration and security: an audit log, a blocklist, impersonation with the member's consent,
SAML single sign-on and calendars connected for a whole domain. The last internal OpenCalendar names
become Meetpad names.

### Added
- **Audit log** (ADM-010, [ADR-0017](docs/adr/0017-audit-log.md)). Sign-ins, refused sign-ins and
  sign-outs, two-factor changes, role and account changes, teams, members and managers, invitations,
  apps, webhooks, server settings, reassignments, out of office set by someone else, the blocklist,
  single sign-on, delegation and impersonation are recorded with who, when, from which address and
  on what. The database refuses changes and deletions of recorded events. Admins filter the log by
  action, person and dates and download it as CSV, under **Settings > Audit log**.
- **Blocklist** (ADM-015). Admins block email addresses and domains under **Settings > Access** (a domain includes its
  subdomains). Blocked people can't book, be added as guests or move a booking, through the booking
  page, embeds, the API or a host.
- **Impersonation** (ADM-016, [ADR-0022](docs/adr/0022-impersonation.md)). A member can let admins
  sign in as them, to look only or to make changes too (Settings > Security; off by default). An
  admin then signs in as them from the person's page (its **⋮** menu) for at most an hour, view only unless they ask
  for changes and the member allowed it. A banner shows while it runs; passwords, two-factor and
  sessions are never changed; every session and change is recorded, and the member sees them.
- **SAML single sign-on** (AUTH-007, [ADR-0020](docs/adr/0020-saml-single-sign-on.md)). Admins add
  SAML identity providers per email domain under **Settings > Access**; the sign-in page then offers **Sign in with SSO**. It
  works beside passwords, email links, Google, Microsoft and the OpenID Connect provider. Responses
  must be signed, answer a request Meetpad sent and come from the provider of the person's domain.
- **Calendars connected by your organization** (INT-020,
  [ADR-0021](docs/adr/0021-delegation-credentials.md)). With Google Workspace domain-wide delegation
  or a Microsoft 365 app, an admin connects the work calendar of everyone in a domain at once
  (**Settings > Integrations**, tab **Calendars**). Only active accounts whose address Meetpad has
  proven are connected.

### Changed
- **Meetpad names for the embed, webhooks and emails.** `window.Meetpad`, `data-meetpad-*`
  attributes, `meetpad:*` events, `X-Meetpad-*` webhook headers, the `X-Meetpad-Booking` email header
  and the API's `realm="meetpad"`. The OpenCalendar names keep working: `window.OpenCalendar`,
  `data-opencalendar-*` and `opencalendar:*` events, and webhooks and emails still carry the
  `X-OpenCalendar-*` headers too. See
  [renamed internal names](docs/03-architecture/self-hosting.md#renamed-internal-names).

### For hosts: upgrading
Pull `ghcr.io/soluma-io/meetpad:0.16.0` (or `0.16`) and restart. Migration 0033 (`admin_security`) adds the audit log, blocklist, single
sign-on and delegation tables and three columns (a member's impersonation consent, and the session's
impersonation fields); nothing is dropped. There is no new environment variable. Webhook receivers
can switch to the `X-Meetpad-*` headers at their own pace.

## [0.15.0] - 2026-12-08

**A new layout: one sidebar, one Settings, and every page framed the same way.** Home shows what
needs you, Settings holds everyone's own sections and, for administrators, the organization's,
people choose their language, and administrators invite people by email. Old addresses redirect,
no data changes, and the API is unchanged.

### Changed
- **Sidebar.**
  - The top holds the app's name and your picture, which opens your Settings. The email address and
    the account menu are gone.
  - The middle lists the places: Home, Bookings, Event types, Routing forms, Availability,
    Calendars, and Teams for administrators and team managers.
  - Settings is pinned at the foot.
  - A number beside a place counts only what needs you: requests to confirm, calendars to
    reconnect.
  - From 1024 to 1279 px wide the sidebar is a rail of icons, and below that a drawer.
  - The sidebar and page take warmer colors. A theme chosen under Branding still applies.
- **Top bar.** The title is on the left. Next to it is at most one dark "+ object" button
  (**+ Event type**, **+ Form**, **+ Schedule**, **+ Team**, **+ Invite**, …) that **N** presses,
  then the ⋮.
- **Save moved out of the top bar.** Editors (event types, routing forms, schedules, attributes,
  webhooks, apps) have Save at the foot of the page, with **⌘↵**/**Ctrl+Enter**. Side panels
  keep theirs in their footer.
- **Settings** has a section list: Profile, Preferences, Security, Integrations and Help for
  everyone. Administrators also see an Organization group:
  - **Integrations**: webhooks and apps.
  - **General**: the default language, time zone, week start and clock.
  - **Users**: accounts and invitations.
  - **Access**: sign-ups, sign-in buttons, required two-factor.
  - **Branding**.
  - **Payments**: the Stripe account (new in 0.14.0).

  The Administration group in the sidebar is gone: its pages live here, and Teams is in the
  sidebar.
- **Profile** gathers the name, booking page address (with Copy link and Open page), group
  bookings, sign out and account deletion on one page. **Preferences** gathers language, time
  zone, week start, clock and theme. The account's page under Users is one page instead of three
  tabs.
- **Home** lists what needs you (requests to confirm, calendars to reconnect, team invitations,
  set-up steps), your booking page link and the next 7 days of meetings. This replaces the tiles
  and cards.
- **Availability** opens a list of your schedules: **+ Schedule**, and the Troubleshooter in the ⋮.
  A schedule's page shows each day's hours inline, with the time zone beside the name.
- **Event types**' ⋮ has your booking page's Copy link, Preview and Embed.
- Tables wrap long values (team URLs, event type paths, emails) instead of cutting them off.
- Empty lists show one consistent empty state.

### Added
- **Language per person.** Settings > Preferences offers English and Deutsch. Administrators set
  the server's default under Settings > General; it applies to new accounts, the sign-in pages,
  and visitors whose browser asks for a language Meetpad lacks.
- **Invite people.** Settings > Users > **+ Invite** emails up to 20 addresses at a time, as
  Member or Admin. An invitation lasts 14 days, works while sign-ups are **Invite only**, and can
  be resent or revoked from **Pending invitations**. The invitee creates their account with an
  email sign-in link.
- **Settings > Help**: the user guide, where to report a problem, the keyboard shortcuts and the
  version.

### Old addresses
Every former address redirects, query string included:
- `/admin` and `/admin/users` go to `/settings/users`, and `/admin/users/<id>` to
  `/settings/users/<id>`.
- `/admin/users?tab=signups|security` and `/admin/platform` go to `/settings/access`.
- `/admin/teams` goes to `/teams`.
- `/admin/branding`, `/admin/theme` and `/admin/emails` go to `/settings/branding` (on the right
  tab).
- `/admin/integrations/...` goes to `/settings/integrations/...`.
- `/settings?tab=region|appearance` goes to `/settings/preferences`, and `?tab=security` to
  `/settings/security`.
- `/settings?tab=integrations` goes to `/settings/integrations`.

API paths are unchanged.

### For hosts: upgrading
Pull the image and restart. Migration 0032 adds one table, `instance_invitation`, and changes
nothing else. Rolling back to 0.14.0 needs no restore: the old version ignores the table.
Bookmarks to `/admin/...` keep working through the redirects. To set the language for everyone,
use Settings > General > Default language (or `DEFAULT_LOCALE`).

## [0.14.0] - 2026-12-08

**Paid event types**: bookers pay a fixed price on Stripe Checkout before their booking is
confirmed, and get money back automatically when a booking is cancelled.

### Added
- **Price on an event type**: the editor's new **Payment** section takes a price, a currency (18
  of Stripe's currencies) and a refund policy: full refund, no refund, or a full refund up to a
  number of hours before the start and a percentage after. One price applies to every duration.
  Paid event types can't have seats or be recurring.
- **Paying**: the booking form's button reads **Continue to payment** and leads to Stripe
  Checkout. The booking is **awaiting payment** and holds its time meanwhile (15 minutes by
  default); its page offers **Pay now** until it is paid. Only Stripe's signed webhook confirms
  it, and only then do emails, calendar events, workflows and webhooks go out. An unpaid hold is
  released without emails; a payment that arrives after that is refunded in full.
- **Refunds**: cancelling a paid booking refunds what the policy says; cancellations by the host,
  declined requests and released holds are always refunded in full. Refunds made in the Stripe
  dashboard show in Meetpad too, and count towards what the policy gives back.
- **Payment methods**: cards and wallets (Apple Pay, Google Pay, Link). Methods that settle days
  later (bank debits, bank transfers, vouchers) aren't offered while a time is held.
- **Payment status** on the booking page, in Bookings and in the emails. Rescheduling a paid
  booking keeps its payment (a booking awaiting payment can't be rescheduled), and bookings a
  host makes for someone (REST API, booking any time) are not charged.
- **Settings > Payments** (administrators): enter the server's Stripe secret key and webhook
  signing secret, stored encrypted with `ENCRYPTION_KEY`. The page shows test or live mode.
- **Webhooks**: the `BOOKING_PAID` trigger can now be subscribed to; it fires next to
  `BOOKING_CREATED` (or `BOOKING_REQUESTED`). Booking payloads of paid event types carry a
  `payment` object (`amount`, `currency`, `status`, `refundedAmount`, amounts in minor units).

### For hosts: upgrading
Pull `ghcr.io/soluma-io/meetpad:0.14.0` (or `0.14`) and restart. Migration 0031 (the `payment` and `payment_settings` tables, and `price_amount`, `price_currency`
and `refund_policy` on event types) runs automatically on start; existing event types stay free.
Payments stay off until you configure them. New, optional environment variables:

- `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`: the server's Stripe account (set both or
  neither). They win over keys an administrator saves under Settings > Payments.
- `PAYMENT_HOLD_MINUTES`: how long an unpaid booking holds its time (5–1380, default 15).
- `STRIPE_API_BASE`: for tests and local mocks only.

To take payments, create a Stripe webhook endpoint at `{APP_URL}/api/payments/stripe/webhook` for
`checkout.session.completed`, `checkout.session.async_payment_succeeded`,
`checkout.session.async_payment_failed`, `checkout.session.expired` and `charge.refunded`; start
with test-mode keys. One Stripe account takes the payments for the whole server; Stripe Connect
(an account per person or team) is not supported. See
[self-hosting](docs/03-architecture/self-hosting.md#taking-payments).

## [0.13.1] - 2026-12-07

Dependency updates. Nothing changes in how Meetpad looks or works.

### Changed
- **Framework:** Next.js 16.5.1, React 19.3.1, next-intl 4.16.4.
- **Database:** drizzle-orm 0.45.4, pg 8.23.1, pg-boss 12.41.0.
- **Sign-in and security:** better-auth 1.7.30, altcha-lib 2.10.0.
- **Interface:** radix-ui 1.8.3, lucide-react 1.88.0, Tailwind CSS 4.3.5.
- **Email, calendars and the rest:** nodemailer 10.6.4, tsdav 2.5.2, undici 8.14.1,
  date-holidays 3.40.1, and every indirect dependency within its allowed range.
- **Development:** TypeScript 6.0, Vitest 5.1.2, autocannon 9 for the load test scripts.
  Playwright stays at 1.63: the Firefox build in 1.65 crashes on the Availability page.

### For hosts: upgrading
Pull `ghcr.io/soluma-io/meetpad:0.13.1` (or `0.13`) and restart. There is no Meetpad migration and
no new environment variable. On start, the job queue (pg-boss) updates its own tables from schema
version 43 to 48: it adds a table, columns and indexes and drops nothing. Older versions run on the
updated tables, so rolling back to `0.13.0` needs no restore.

## [0.13.0] - 2026-12-07

**Every page's address matches its name in the menu, every setting has one home, and one idea
has one word**, in English, German and the docs. Old addresses keep working; the API is
unchanged.

### Changed
- Home is at **`/home`**, Settings at **`/settings`** and Calendars at **`/calendars`**. The old
  addresses (`/dashboard`, `/settings/profile`, `/settings/calendars`, `/settings/apps`) redirect,
  query strings included, so bookmarks and links in old emails still land.
- Settings' **Apps** tab is now **Integrations**. `?tab=apps` still opens it.
- The theme is chosen in one place, **Settings > Appearance**. The account menu's theme switch is
  gone: it changed the look only until the next page load.
- Managers have a **Teams** page at `/teams` listing the teams they run, and a team's path leads
  back to it. A team's ⋮ opens its **Bookings**, and its **Copy public link** is now **Copy link**.
- The event type and routing form editors' titles lead back to their lists.
- Emails to hosts open the booking itself in Bookings, on the tab that holds it.
- Home's "Set your time zone" step opens Settings > Region & time. Bookings' empty Upcoming tab
  and the troubleshooter's empty state link to the page that fills them.
- Words: a request is **declined** (not rejected) everywhere in the app, its emails and the
  webhook trigger's label; Branding's **Home page** is the **Landing page**; German uses
  "Seite ansehen", "Einbettung" and "Administrator" throughout. Webhook trigger ids and stored
  values are unchanged (`BOOKING_REJECTED`, `rejected`).
- `home`, `calendars`, `join` and `two-factor` are reserved and can no longer be chosen as a
  username.

### For hosts: upgrading
Pull the image and restart; no migration runs. One check: a person whose username is `home` or
`calendars` keeps their event pages (`/home/intro`), but the address of their booking page itself
now opens the app's page of that name. Find them with

```sql
SELECT email, username FROM "user" WHERE username IN ('home', 'calendars');
```

and ask them to choose another username in Settings > Profile. Their event types and bookings
stay as they are.

## [0.12.0] - 2026-12-07

**LibreCal is now Meetpad.** Same app, same data, new name: the app, its emails, booking pages,
documentation and repository (github.com/soluma-io/meetpad; the old address redirects) say
Meetpad. 0.11.0 was the last LibreCal release. Nothing else changes in this release.

### Changed
- The image is **`ghcr.io/soluma-io/meetpad`** (`0.12.0`, `0.12`, `0` and `latest`).
  `ghcr.io/soluma-io/librecal` stays as it is, with versions up to 0.11.0, and gets no new ones.
- The built-in app name is **Meetpad**: page titles, the sidebar, "Powered by Meetpad", the
  landing page and email footers. An instance whose admin chose its own name keeps it.
- The API header naming the person an app acts for is **`Meetpad-Act-As`**. The old
  `LibreCal-Act-As` header still works, so existing apps need no change.
- New two-factor set-ups show "Meetpad" in the authenticator app. Authenticators set up before keep
  their "LibreCal" label, and their codes keep working.
- `docker-compose.yml` reads the image from **`MEETPAD_IMAGE`**; the old `OPENCALENDAR_IMAGE`
  still works when `MEETPAD_IMAGE` is not set.
- The Coolify template is now `deploy/coolify/meetpad.yaml`. Its web service keeps the name
  `opencalendar`, so an existing Coolify deployment keeps its generated secrets and data.

### For hosts: upgrading from LibreCal
Change the image name and restart. Nothing else:

- **Docker Compose:** set `MEETPAD_IMAGE=ghcr.io/soluma-io/meetpad:0.12` (or keep your
  `OPENCALENDAR_IMAGE` line and change its value), then `docker compose pull && docker compose up -d`.
  Run it from the same folder as before: Compose names the database volume after the folder. If
  you move to a new folder, set `COMPOSE_PROJECT_NAME` to the old folder's name.
- **Other setups (Coolify, Kubernetes, `docker run`):** replace `ghcr.io/soluma-io/librecal` with
  `ghcr.io/soluma-io/meetpad` and use tag `0.12.0` or `0.12`.

Environment variables, the database and its name, volumes, sign-in sessions, app secrets, webhook
signatures (`X-OpenCalendar-*`) and the embed script keep their names and keep working.
Migration 0030 runs on start: if the app name or landing text is still LibreCal's default, it
clears them so the instance follows Meetpad's defaults. A name you chose is kept; to keep calling
the instance LibreCal, set the name under Administration > Branding. The upgrade can roll replica
by replica, and rolling back to `ghcr.io/soluma-io/librecal:0.11.0` needs no restore.

## [0.11.0] - 2026-12-07

One server is one organization: admins run teams, webhooks and apps, each team has managers, and
apps installed by an admin replace personal API keys. Bookings, Event types and routing forms get
view tabs. **This release drops data on upgrade; read "For hosts: upgrading" first.**

### Added
- **Admins and members.** A server has two roles, **Admin** and **Member** (the Users list, its
  filters and an account's page use these words). Admins create and delete teams, decide who is in
  each team and who manages it, and own branding, users, sign-ups, security and integrations. An
  admin opens and changes any team without being in it.
- **Team managers.** Each team has zero or more managers, people in the team an admin marks with
  **Make manager**. A manager runs how the team works: event types and hosts, schedules, routing
  forms, workflows, attributes and limits, and out of office for the team's members. Managers find
  their teams under **Teams** in the sidebar.
- **Administration > Teams**: every team with its members, managers, event types and whether it is
  private; search; **New team** (name, URL, private). A new team starts with nobody in it.
- **The team page** in eight tabs: Event types, Members, Availability, Schedules, Routing forms,
  Workflows, Attributes and Settings. An admin who is not in the team sees "You are not in this
  team." with **Add me**.
- **Members tab**: **Add member** (an existing account, optionally as manager), **Invite** by email,
  by link (expiry 1 to 30 days, default 7; optional max uses) or by CSV file, the pending
  invitations and invite links (Copy, Revoke), and **Remove** with the choice to hand upcoming team
  bookings to other hosts or cancel them.
- **Join page** for invite links: it names the team and offers **Join**; signed out, it goes to
  sign-in and back.
- **Team invitations on Home**: a card with **Accept** and **Decline** for each pending email
  invitation, once the person's address is verified.
- **Schedules tab**: the team's own schedules, created from a sheet and edited in the schedule
  editor.
- **Attributes tab**: attributes with their own page each, **New attribute**, and **Import CSV** /
  **Export CSV** of members' values in the team's ⋮ menu. Members' values are set from the Members
  tab.
- **Team limits** (Settings > Limits): bookings and booked minutes per host, per day, week, month
  and year, across all of the team's event types.
- **A user's Teams tab** in Administration > Users: the teams they are in, with a check where they
  manage.
- **Administration > Integrations** with **Webhooks** and **Apps**:
  - Every webhook in one list with its **Scope** (Organization, a team, a person's bookings, or an
    event type), status and last delivery, with search and a scope filter. A webhook opens on its own
    page with its filters, signing secret, test, delivery log (retry a failed one) and delete.
  - **Organization webhooks** receive every booking, routing form response and out-of-office entry
    on the server.
  - **Apps**: install an app with its scopes and get its secret once. An app acts for one person per
    request and never with admin rights. Its page shows whom it acted for and when, its latest 100
    writes (kept 90 days), **Rotate secret** and **Revoke**.
- **A team's bookings in Bookings.** **Filter > Team** offers every team to an admin and a person's
  own teams to everyone else. For a team you run (an admin runs every team, a manager the teams they
  manage) the list shows every host's bookings, each with "Hosted by …", under the chip
  **Team: <name>, all hosts**, and the tabs count the team's bookings. From the booking's sheet you
  cancel, mark no-shows and **Reassign** a round-robin booking to another host of its event type in
  the team (pick one, or **Pick automatically**; busy hosts can't be picked).
- **Settings > Apps** for everyone, read only: the apps that may act for you with when each last
  did, and the webhooks that receive your bookings (scope and server).
- **View tabs**: Bookings is one menu item whose views (Upcoming, Unconfirmed, Past, Cancelled) are
  tabs with counts; one **Filter** button holds Event type, Team and Date, with each filter in use
  as a chip (**Reset** clears them). The Event types and routing form tabs have icons, and Event
  types' owner filter and search sit in its tab row. On a phone a row of tabs opens on the one you
  are on, and Filter > Event type also offers the team event types you host.

### Changed
- **A team's pages**: a team's schedule, event type, routing form and attribute pages are titled by
  their own name after Administration / Teams / <team> (Teams / <team> for a manager); on a phone a
  back arrow returns to the team's tab.
- **Routing forms**: your own forms are under **Event types > Routing forms**; a team's forms are on
  its team page's **Routing forms** tab and open under the team. A new form's owner follows where you
  create it; there is no owner picker.
- **Event types**: team event types you host but don't manage are listed read only ("You host
  this"); a copy of a managed event type is marked "Managed by team".
- **Webhooks are admin-only.** The webhooks people made for their own bookings and the team
  webhooks are kept and listed under Administration > Integrations; only admins change them.
- **Workflow webhook steps** are for admins only.
- **Team settings**: an admin sets the name and URL, logo and color, private, limits and deletes the
  team; a manager sees Limits only. **Webhooks for this team** links to Integrations.
- The sidebar: Home, Bookings, Event types (Routing forms), Availability, Calendars; **Teams** for
  managers; **Administration** (Teams, Users, Branding, Integrations) for admins. The
  **Integrations** section with Webhooks and Connected apps is gone.

### Removed
- **Team roles** (owner, admin, member) and everything built on them: choosing a role when
  inviting, changing a member's role, **Leave team** (an admin removes people), and members
  creating teams.
- **Personal API keys and the connect flow**: `POST /api/v1/connect`, `POST /api/v1/connect/poll`,
  `DELETE /api/v1/me/key`, and the pages `/settings/connect/...` and `/settings/apps`
  (**Connected apps**).
- **Personal webhook pages**: `/settings/webhooks` and the team page's Webhooks tab.
- The old addresses `/teams`, `/settings/webhooks`, `/settings/apps` and `/settings/connect/...`
  answer 404; there are no redirects.

### API
- **Apps replace personal keys.** Send `Authorization: Bearer lc_app_<appId>_<secret>` (the secret
  an admin got when installing the app) and `LibreCal-Act-As: <OIDC subject or verified email>` on
  every request. Without the header: 400 `validation_failed` with reason `act_as_required`. An
  unknown, ambiguous or disabled person: 403 `forbidden` with reason `not_in_app_audience`. A
  revoked or rotated secret: 401. Rate limits count per app and person (120 a minute).
- A request through an app has the person's member and manager rights, never admin rights. Creating,
  changing the identity of or deleting a team, memberships and invitations need an admin and so
  answer 403 through an app; so does reading a team's pending invitations.
- Removed: the scopes `teams:write`, `webhooks:read` and `webhooks:write`, and every
  `/api/v1/webhooks` route.
- Memberships and invitations lose `role`; memberships gain `isManager`. `GET /api/v1/teams` lists
  the teams the person manages. Team event types, team bookings and out of office for someone else
  need a manager of that team. `PATCH /api/v1/teams/{id}` takes the team's limits from a manager
  (`schedules:write`).
- See [API and webhooks](docs/03-architecture/api-and-webhooks.md#apps-and-acting-for-a-person) for
  what an integrator changes.

### For hosts: upgrading
Pull `ghcr.io/soluma-io/librecal:0.11.0`. If you follow the minor tag, change `0.10` to `0.11`.
No new environment variables.

**Do not roll this upgrade replica by replica.** Migration 0029 drops columns the previous
version reads. Stop the old version first (`docker compose stop app worker`), then
`docker compose pull && docker compose up -d`. Back up the database right before: a rollback means
restoring that dump.

Migrations 0028 (manager flag, organization-wide webhooks, apps and their audit tables) and 0029
run on start. **0029 drops, with nothing mapped across:**
- **Every team role.** After the upgrade no team has a manager: former team owners and team admins
  are plain team members and can no longer change their teams. Only admins run teams until an
  admin assigns managers. Note who should manage each team before you upgrade.
- **The role on pending invitations and invite links.** They stay valid; everyone joins as a team
  member.
- **Workflow webhook steps on workflows whose owner is not an admin.** Their workflows keep their
  other steps.
- **Every personal API key and pending connect request.** Every connected app stops working until
  an admin installs it under Administration > Integrations > Apps and its integrator switches to
  the app secret and the `LibreCal-Act-As` header.

Kept: teams with their URLs and public pages, who is in each team, event types with their hosts and
managed copies, bookings, schedules, routing forms, workflows (minus the steps above), every webhook
(now admin-managed), settings, branding, users and two-factor.

After the upgrade, as an admin: make managers on each team's Members tab (Administration > Teams),
install the apps people used, and check the webhooks under Administration > Integrations. See
[self-hosting](docs/03-architecture/self-hosting.md#upgrading-to-011-the-organization-model).

## [0.10.0] - 2026-12-07

LibreCal in German, two-factor sign-in, and a Help link to the guide for the release you run.

### Added
- **German**: the whole app is translated into German with next-intl: the dashboard, settings,
  Administration, the booking, confirmation, manage and routing form pages, the embed, and every
  email, in the recipient's language. URLs have no language prefix. The language comes from
  `?lang=` on the URL (`?lang=de`, kept on the links a booker follows), then the signed-in user's
  **Language** setting (Settings > Region & time), then the browser's `Accept-Language`, then the
  instance default, then English. New accounts start in their browser's language.
- **Instance default language**: Administration > Users > Sign-ups > **Language** sets it; its
  server default is the new optional `DEFAULT_LOCALE` environment variable (`en` or `de`,
  default `en`).
- **Two-factor sign-in** with an authenticator app: Settings > Security sets it up (password, QR
  code or key, a first code), shows backup codes once, makes new ones and turns it off with the
  password. Sign-in asks for a code or a backup code after a password or an email link.
- **Require two-factor** (Administration > Users > Security, off by default): members without it
  are sent to its setup, and the app and calendar connections wait until it is on. Sign-ins
  through Google, Microsoft or single sign-on are not asked for the code.
- **Reset two-factor** on an account's Security tab, for someone who lost their app and backup
  codes; it signs them out everywhere. For an instance's only administrator, the operator command
  `node cli.js reset-two-factor <email>` does the same (see
  [self-hosting](docs/03-architecture/self-hosting.md#locked-out-of-two-factor)).
- **Help** in the account menu opens the user guide at the tag of the running release, in the
  repository `SOURCE_URL` points to.

### For hosts: upgrading
Pull `ghcr.io/soluma-io/librecal:0.10.0` and restart. If you follow the minor tag, change
`0.9` to `0.10`: the `0.9` tag does not move to this release. Migration 0027 (the
`default_locale` column on `instance_settings`) runs automatically on start. `DEFAULT_LOCALE` is
new and optional; without it the default language is English. Nothing else changes in your
environment or compose file.

## [0.9.2] - 2026-12-06

A release for hosts: you can now tell when the background worker stops, check a running instance
from the outside, and read an up-to-date guide.

### Added
- **Worker health**: every worker writes a heartbeat every 30 seconds. `GET /api/health/worker`
  answers 200 while a worker beat in the last two minutes and 503 when none did, so an uptime
  monitor hears when emails, reminders and webhooks stop going out. Readiness
  (`GET /api/health/ready`) reports the worker under `checks.worker` but never fails on it.
- **`node worker.js --health`**: the worker container's own healthcheck, used by
  `docker-compose.yml`; `docker compose ps` now shows an unhealthy worker.
- **Live check**: `npm run live-check` runs a short end-to-end check against a running instance
  (health, sign in, a guest books, the host cancels). It needs only the address and a test account.

### Changed
- The self-hosting guide pins images to the current minor (`0.9`), writes rollback as numbered
  steps, and adds email deliverability (SPF, DKIM, DMARC, Reply-To) and worker health.
- The user guide describes the current screens: the sidebar, top bars and ⋮ menus, settings that
  save as you change them, Administration as **Users** and **Branding**, the event type editor's
  sections, bookings in a sheet, the Calendars page and the team page's tabs.

### For hosts: upgrading
Pull `ghcr.io/soluma-io/librecal:0.9.2` and restart. Migration 0026 (the `worker_heartbeat`
table) runs automatically on start. No new environment variables. If you run your own compose
file, give the worker service the healthcheck
`["CMD", "node", "worker.js", "--health"]` (see
[self-hosting](docs/03-architecture/self-hosting.md#health-checks)) in place of
`disable: true`, and point your uptime monitor at `/api/health/worker` as well as `/api/health`.

## [0.9.1] - 2026-12-06

A release for Administration: fewer menu items, tabs inside them, and a page for each user.

### Changed
- Administration is now two items with tabs: **Branding** (Identity, Theme, Emails, Pages) and
  **Users** (Users, Sign-ups). The home page text and the sign-in notice are under Branding >
  Pages; the sign-ups mode, the Google and Microsoft buttons and new account defaults are under
  Users > Sign-ups. The separate Overview, Theme, Emails and Platform pages are gone.
- Each user has their own page, with their details, their two-factor state and last activity,
  and the admin actions.
- Old addresses redirect: `/admin/theme` and `/admin/emails` open the Branding tabs,
  `/admin/platform` opens Users > Sign-ups, and `/admin` opens `/admin/users`.

### For hosts: upgrading
Pull `ghcr.io/soluma-io/librecal:0.9.1` and restart. This release has no migration and adds no
environment variables.

## [0.9.0] - 2026-12-05

The public API release: apps can now change things through `/api/v1`, not only read them, and the
API describes itself in an OpenAPI document. It also ships the backend of bulk booking actions,
booking location and guest edits, and booking outside your availability as a host. All of it is
backend-complete and tested; the screens for the booking features follow in a later release.

### Added
- **Public API writes**: create and reschedule bookings, find open times and reserve a slot,
  create, change and delete event types (with questions, locations and hosts) and team event
  types, schedules, out-of-office entries and booking limits, teams, memberships and invitations,
  and webhooks (with deliveries, ping and redelivery); read routing forms with their responses,
  and workflows. `POST /api/v1/bookings` needs a key and applies the same per-email limits as the
  booking page.
- **Idempotency keys**: `POST /api/v1/bookings` requires an `Idempotency-Key` header and
  `POST /api/v1/bookings/{uid}/reschedule` accepts one. A retry with the same key and body within
  24 hours returns the first answer with `Idempotent-Replayed: true`; the same key with another
  body is refused with `idempotency_conflict`.
- **OpenAPI document**: the whole API as an OpenAPI 3.1 document at `GET /api/v1/openapi.json`
  (no key needed), and in the repository at `docs/api/openapi.json`.
- **Change the location or add guests on a booking**: keeps the booking's time; attendees get an
  updated invitation, new guests get their confirmation, and a `LOCATION_UPDATED` webhook can be
  subscribed to. Through the API at `PATCH /api/v1/bookings/{uid}/location` and
  `POST /api/v1/bookings/{uid}/guests`.
- **Bulk booking actions**: cancel, request a reschedule or mark no-shows on up to 100 bookings at
  once, each reported on its own, so one failure does not undo the others. The screen follows in a
  later release.
- **Hosts book any time**: a host can book a time outside their own availability (working hours,
  overrides, out of office, minimum notice, horizon and limits); other bookings and calendar
  conflicts still block. Through the API with `anyTime: true` on `POST /api/v1/bookings`; the
  host booking form follows in a later release.

### API
- Eleven new scopes: `teams:members:read`, `teams:write`, `bookings:create`, `event_types:write`,
  `schedules:read`, `schedules:write`, `slots:read`, `webhooks:read`, `webhooks:write`,
  `routing_forms:read` and `workflows:read`.
- No existing scope gained any power, and existing keys keep exactly the scopes they had. A
  connect request without a scope list still means the seven scopes from before 0.9.0. Apps that
  need the new powers must ask for the new scopes.

### For hosts: upgrading
Pull `ghcr.io/soluma-io/librecal:0.9.0` and restart. Migration 0025 (API idempotency keys: a table
holding each keyed answer for 24 hours) runs automatically on start; nothing has to be run by
hand. This release adds no environment variables.

## [0.2.1] - 2026-12-05

A release for configuration pages, the booking page on phones and the Embed sheet, plus the
backend of the next feature release (v0.8.0, member attributes and attribute routing). That
backend is complete and tested; its screens follow in a later release.

### Changed
- Configuration pages take one layout: the path on the left of the top bar, a centred title,
  centred icon tabs, one centred column, and saving as you change with errors at the field. That
  covers Settings (Profile, Region & time, Appearance, Booking, Danger zone), Administration
  Branding, Theme, Emails and Platform, and the team Settings tab.
- The booking page on phones leads with the day strip and opens on the first bookable day.
- The Email tab in the Embed sheet fits without overlap.

### Fixed
- A saved time zone stored under an older name (for example `Asia/Calcutta`) showed as empty; it
  now shows as set.

### Added
Backend complete, through the REST API, booking links or webhooks; the screens follow in a later
release:
- **Member attributes**: attributes on team members with CSV import and export.
- **Attribute routing**: routing form rules that pick hosts by attribute, with fallback hosts,
  weights and queues.
- **Managed event types filtered by attributes**: assign a managed event type only to the members
  whose attributes match.
- **Routing insights and preview**: figures on how routing form submissions were routed, and a
  preview of where a given answer set would route.

### For hosts: upgrading
Pull `ghcr.io/soluma-io/librecal:0.2.1` and restart. Migration 0024 (member attributes) runs
automatically on start; nothing has to be run by hand.

## [0.2.0] - 2026-12-05

The redesign release. LibreCal 0.2.0 keeps everything OpenCalendar 1.3.1 and LibreCal 0.1.1 do,
gives every feature one place in a new dashboard shell and a new look, and ships the backend of
the next five feature releases (team cover, round-robin fairness, team hours and limits,
workflows and webhooks, team administration and the booking form). Those backends are complete
and tested, and they are reachable through the REST API, booking links and webhooks today; most
of their screens follow in later releases, as listed under "Added" below.

**What changed from OpenCalendar 1.3.1, in short:** the name (LibreCal, since 0.1.0, with the
image `ghcr.io/soluma-io/librecal`), the 0.1.x additions (REST API and connected apps, single
sign-on, an own meeting server, neutral theme surfaces; see 0.1.0 below), this redesign, and the
backend features below. Environment variable names, database and user names, the embed API, the
webhook and email headers and the metric names are still OpenCalendar's, so an OpenCalendar
installation switches by changing only the image.

### Changed
- A new look: warm off-white surfaces, dark ink, a warm gradient as the only accent, and one 13 px
  text size throughout, in light and dark. Field edges and the focus ring meet WCAG 2.2 AA.
- A new dashboard shell. A 256 px side panel lists every place, with booking tabs, schedules,
  teams and routing forms under their section while you are in it, and Integrations and
  Administration as groups. Its head holds the account menu: your booking page (copy, preview,
  embed), settings, theme and sign out. A 48 px top bar names the place and carries the action
  that opens a sheet plus a menu for the rest; tabs, filters and search sit in a row under it.
  Sheets open on the right with their action, a menu and a keyboard shortcut in their footer.
  Below 1100 px the panel opens from a menu button; on phones there is one bar.
- Every feature has one place: booking actions in the booking's sheet; event types in one table
  with team types; the event type editor as a full page with sections; schedules and the
  troubleshooter under Availability; team tabs; webhooks and their deliveries; calendars and
  connected apps; routing form tabs; settings as sections.
- The booking page shows details and calendar side by side and a day strip on phones; the
  profile, booking management and sign-in pages share one frame.
- Nothing pulses while a page loads: the frame draws at once and the content area stays empty or
  shows one quiet line.
- The built-in theme is the new palette. Instances that chose a neutral base, colours or a radius
  keep them.

### Added
Usable from the dashboard now:
- **More webhook triggers**: booking reassigned, meeting started, out-of-office created, routing
  form submitted without a booking, and routing form fallback hit; pick them in the webhook sheet.
- **More workflow triggers**: booking requested, rejected, no-show updated, reassigned, and
  routing form submitted (with or without a booking), in the workflow sheet.
- **New booking question types**: address and multiple email addresses.

Backend complete, through the REST API, booking links or webhooks; the screens follow in a later
release:
- **Team cover**: out-of-office entries that block slots, forward bookings to a colleague and let
  round robin skip the away host; public holidays per country; reassigning a round-robin booking
  to another host (`POST /api/v1/bookings/{uid}/reassign`, with emails, the calendar move and a
  `BOOKING_REASSIGNED` webhook); keeping the same round-robin host on reschedule; team bookings for
  team admins (`GET /api/v1/teams/{id}/bookings`) with admin cancel.
- **Round-robin fairness**: host groups, priority-first ordering, weights on or off, a reset period
  (rolling, day, week, month), counting by start or by booking time, no-shows counted or not,
  credit for new hosts and a load-balancing threshold.
- **Team hours and limits**: a common team schedule for every host of a team event type, booking
  and duration limits across all of a person's or a team's event types, a cap on active bookings
  per booker, opt-in selective collective hosts (`?hosts=` on the booking link), and two-factor
  sign-in with an authenticator app and backup codes (with an instance setting to require it).
- **Workflows and webhooks**: multi-step workflows with email, SMS, webhook, delay and filter
  steps; SMS through Twilio or your own HTTP gateway, with STOP opt-out and daily caps (see the
  SMS variables below); an `.ics` attachment, a sender name, duplicating and new variables for
  workflow emails; custom headers and payload templates for webhooks.
- **Team administration and the booking form**: team invites from a CSV file and invite links,
  private teams, managed event types for every member with slug takeover, conditional booking
  questions, email-domain rules and booker email verification, hiding the organizer's email, a
  reschedule cutoff and a split first and last name.
- **Insights**: booking figures (totals, over time, by event type, by member, busiest times,
  cancellation reasons) as CSV downloads at `/api/insights/{kind}` for a signed-in person's own
  bookings or, for team admins, the team's.

### Removed
- Loading skeletons (the pulsing grey blocks) on the booking page and in the email embed builder.

### For hosts: upgrading

An existing OpenCalendar or LibreCal installation upgrades in place: pull
`ghcr.io/soluma-io/librecal:0.2.0` (or set `OPENCALENDAR_IMAGE` to it) and restart. Migrations
0019 to 0023 run automatically when the web process starts (`MIGRATE_ON_START`, on by default);
nothing has to be run by hand, and no data is moved or removed. Variable names, database and user
names are those of OpenCalendar, so an OpenCalendar `.env` works unchanged. Every new setting is
optional and off until you set it.

### For hosts: what you set

Everything is read at runtime from the environment (`.env` with docker compose); changing a value
needs a restart, never a rebuild. Full reference: `.env.example` and
[self-hosting](https://github.com/soluma-io/meetpad/blob/main/docs/03-architecture/self-hosting.md#environment-variables).
**New** marks a variable OpenCalendar 1.3.1 does not have, with the LibreCal version that added it.

Required:
- `DATABASE_URL`: Postgres connection URL (docker compose sets it from `POSTGRES_PASSWORD`).
- `APP_URL`: public base URL, used in links, OAuth callbacks and calendar invitations.
- `AUTH_SECRET`: 32 or more random characters (`openssl rand -base64 32`).
- `ENCRYPTION_KEY`: 32 bytes, base64 (`openssl rand -base64 32`); encrypts stored credentials.
- `SMTP_HOST`, `SMTP_FROM`: the mail server and the sender address.

docker compose only: `POSTGRES_PASSWORD` (required), `OPENCALENDAR_IMAGE` (the image to run),
`ENV_FILE`, `APP_BIND` (default `127.0.0.1`), `APP_PORT` (default `3000`), `MAILPIT_PORT`.

Optional, by area:
- Database and keys: `DATABASE_POOL_MAX` (20), `ENCRYPTION_KEY_PREVIOUS` (old key during
  rotation), `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` (needed with several replicas).
- Email: `SMTP_PORT` (587), `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_SECURE` (false).
- Instance: `SIGNUP_MODE` (`open`, `invite_only` or `disabled`; an admin can override it),
  `WORKER_MODE` (`external` or `inline`), `MIGRATE_ON_START` (true), `LOG_LEVEL` (info),
  `TRUSTED_PROXIES` (loopback and private ranges), `PORT` / `HOSTNAME` (3000 / 0.0.0.0),
  `SOURCE_URL` (the source link in every footer; point it at your fork if you change the code).
- Sign-in with Google or Microsoft (also their calendars and meetings): `GOOGLE_CLIENT_ID`,
  `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT_ID`
  (common).
- Single sign-on through one OpenID Connect provider, **new in 0.1.0**: `OIDC_ISSUER`,
  `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_NAME` (button label), `OIDC_SCOPES`
  (`openid email profile`), `OIDC_ONLY` (false; true allows no other sign-in), `OIDC_CALDAV_URL`
  (the provider's CalDAV server: each sign-in also connects the person's calendars there).
- Accounts hook for the identity provider, **new in 0.1.0**: `SOLUMA_HOOK_SECRET` (32 or more
  characters; lets the provider disable and enable an account; unset, the endpoints answer 404).
- Video: `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`, `JITSI_BASE_URL` (https://meet.jit.si). Own
  meeting server, **new in 0.1.0**: `MEETING_SERVER_URL`, `MEETING_SERVER_SECRET` (32 or more
  characters), `MEETING_SERVER_NAME` (Video call).
- SMS for workflow steps, **new in 0.2.0**: `SMS_PROVIDER` (`none`, `twilio` or `http`; default
  `none`, SMS off). With `twilio`: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM`
  or `TWILIO_MESSAGING_SERVICE_SID`. With `http` (your own gateway, which gets a JSON POST of
  `{to, from, body}`): `SMS_HTTP_URL`, `SMS_HTTP_TOKEN`, `SMS_INBOUND_SECRET` (32 or more
  characters; the gateway sends it with STOP replies), optional `SMS_HTTP_FROM`. Caps:
  `SMS_PER_NUMBER_DAILY` (5), `SMS_DAILY_LIMIT` (500). The instance checks these at start and
  names any that is missing.
- Integrations: `ALLOW_PRIVATE_NETWORK_INTEGRATIONS` (false; CalDAV servers and ICS feeds on a
  private network), `WEBHOOK_ALLOW_PRIVATE` (false; webhook and SMS gateway targets on a private
  network or plain http), `CALENDAR_POLL_SECONDS` (300).
- Booking pages and embeds: `CAPTCHA` (`off` or `altcha`, a self-hosted proof-of-work check),
  `EMBED_ALLOWED_ORIGINS` (sites allowed to frame booking pages; empty means any, `none` means
  none).
- Monitoring: `METRICS_TOKEN` (16 or more characters; turns on `GET /api/metrics`).

### For hosts: database migrations

Each runs once, automatically, when the web process starts; each only adds tables, columns, types
and indexes, with defaults that keep every existing event type, team and booking working as
before.
- **0019 team cover**: out-of-office entries (with an optional forward-to person), public holiday
  settings per person, a history of booking reassignments, and the event type option to keep the
  same host when a booking is rescheduled.
- **0020 round-robin fairness**: round-robin host groups and the distribution options (ordering,
  weights on or off, the reset period, the counting basis, whether no-shows count, credit for new
  hosts, a maximum lead).
- **0021 team hours and limits**: schedules owned by a team, booking and duration limits for a
  person and for a team across all event types, a cap on active bookings per booker, opt-in
  selective collective hosts, and two-factor sign-in (a `two_factor` table, a per-user flag and an
  instance setting to require it).
- **0022 workflows and webhooks**: multi-step workflows (email, SMS, webhook, delay and filter
  steps), six new workflow triggers (booking requested, rejected, no-show updated, reassigned,
  routing form submitted, submitted without a booking), routing-form workflows, SMS opt-outs, and
  custom headers (stored encrypted) and payload templates for webhooks.
- **0023 team admin and booking form**: team invite links, private teams, address and
  multiple-email questions, conditional questions, first and last name for attendees, and the
  event type options for email-domain rules, booker email verification, hiding the organizer's
  email, a reschedule cutoff, a split name field and managed-slug takeover.

## [0.1.1] - 2026-12-04

### Fixed
- A host whose booking is already written to their own connected destination calendar no longer
  gets a second, tentative copy of the event: the host's "scheduled", "rescheduled" and
  "cancelled" emails leave out the `.ics` invitation in that case. Attendees, guests, collective
  co-hosts and hosts whose calendar sync did not land keep the invitation.

## [0.1.0] - 2026-12-04

The first release of **LibreCal**: open scheduling with everything Cal.com does for scheduling, with
no team or paid restriction. LibreCal is based on OpenCalendar by Kudret Yılmaz, changed by Soluma
(see [NOTICE](https://github.com/soluma-io/meetpad/blob/main/NOTICE)). It contains everything in OpenCalendar 1.3.1 plus the changes below.

**Why the version starts again at 0.1.0.** LibreCal is a new project with its own name, image and
releases, so it starts its own version line instead of continuing OpenCalendar's 1.x numbers,
which belong to OpenCalendar and would suggest an OpenCalendar release. 0.x also says that LibreCal's
own interfaces (the REST API and the additions below) may still change before 1.0. The OpenCalendar
releases that 0.1.0 builds on are kept below under [OpenCalendar releases](https://github.com/soluma-io/meetpad/blob/main/CHANGELOG.md#opencalendar-releases).

### Renamed
- The project is now **LibreCal**. The default app name, page titles, sign-in and sign-up pages,
  the "Powered by LibreCal" footer, the About page, email footers and the default sender name in
  `.env.example` say LibreCal; an instance that set its own app name keeps it. The source link
  (`SOURCE_URL` default) points at https://github.com/soluma-io/librecal.
- The Docker image is `ghcr.io/soluma-io/librecal` (tags `0.1.0`, `0.1`, `0` and `latest`), with
  OCI title, description, source and license labels; the image also carries `LICENSE` and
  `NOTICE`. `docker-compose.yml` builds `librecal:local` unless `OPENCALENDAR_IMAGE` is set.
- Unchanged on purpose, so an OpenCalendar installation switches by changing only the image and so
  upstream fixes still apply: environment variable names (including `OPENCALENDAR_IMAGE`), database
  and user names, migrations, the npm package name, Prometheus metric names (`opencalendar_*`), the
  embed API (`window.OpenCalendar`, `data-opencalendar-*`, `opencalendar:*` events) and the webhook
  and email headers (`X-OpenCalendar-*`, `OpenCalendar-Webhooks/1`).

### Added
- **REST API, first part, and connected apps** (API-006, API-007, API-009, API-010, API-013).
  `/api/v1` answers in the documented `{ data, error, meta }` envelope with personal API keys
  (`Authorization: Bearer oc_live_...`, stored hashed, 120 requests a minute per key):
  `GET /me`, `GET /event-types` (with booking links), `POST /event-types/{id}/one-time-links`,
  `GET /bookings` (filters, cursor pages), `GET /bookings/{uid}`, `POST /bookings/{uid}/confirm`
  and `/reject`, and `DELETE /me/key`. An app gets a key without anyone copying it: it calls
  `POST /api/v1/connect`, sends the person to the link it gets back, and polls; the person signs
  in, sees what the app may do and presses **Allow** (the flow of Nextcloud's Login Flow v2, so
  credential stores that capture a key from a poll answer work as they are). **Settings →
  Connected apps** lists each app with what it may do and when it was last used, and disconnects
  it at once.
- **More for hosts in the REST API** (API-009): `POST /api/v1/bookings/{uid}/cancel` (with a
  reason the invitee sees), `/reschedule-request` (the invitee is emailed their link to pick a new
  time, BKG-010) and `/no-show` (BKG-013), all under `bookings:write`, with the same emails,
  calendar cleanup and webhooks as the dashboard. Each booking now says what can still be done with
  it (`actions`), whether a new time was asked for (`rescheduleRequest`), which booking it replaced
  when the invitee moved it (`rescheduledFrom`) and the host's own no-show mark. The consent page
  and Connected apps describe `bookings:write` as "Accept, decline and cancel bookings, ask for a
  new time, mark no-shows".
- **Meeting rooms through the API** (INT-018): with the own meeting server configured,
  `POST /api/v1/meetings` makes a room for an instant meeting or an event in someone's own
  calendar; `PATCH` moves it with its event and `DELETE` cancels it.
- **Booking emails name their booking** (INT-019) in an `X-OpenCalendar-Booking` header, so mail
  clients and their add-ons can show the booking next to the message.
- **Neutral surfaces in the instance theme** (ADM-011). Under Administration > Theme, admins pick a
  **neutral base** (Slate, the default, or Gray, Zinc, Neutral or Stone, shadcn/ui's base colors)
  and optionally exact **background**, **surface** (cards, menus, dialogs) and **sidebar** colors
  for light and dark mode; the sidebar follows the surface unless it has its own color. Borders,
  muted areas and secondary text are derived from them and checked for readability; colors the text
  can't be read on are refused. Applies to the dashboard, booking pages, embeds, sign-in and the
  admin area; the Settings theme tiles and the dark logo preview show the instance's own surfaces.
  The dashboard's sidebar now uses shadcn/ui's `--sidebar` tokens, which default to the card
  colors.
- **Calendars from the sign-in provider** (INT-017): when the OpenID Connect provider also serves
  calendars over CalDAV, set `OIDC_CALDAV_URL` (and add `offline_access` plus the provider's
  calendar scope to `OIDC_SCOPES`) and every sign-in connects the person's calendars there with
  the sign-in's OAuth tokens, no app password needed. It appears as "{OIDC_NAME} calendar" under
  **Settings → Calendars**; later sign-ins keep it working and repair it. Tokens are refreshed at
  the provider's discovered token endpoint, and only the calendar connection keeps a refresh
  token, so providers that rotate refresh tokens work. Removing the connection sticks until the
  person turns it on again. A sign-in never waits for or fails because of the calendar server.
- **Own meeting server as a location** (INT-016): set `MEETING_SERVER_URL`, `MEETING_SERVER_SECRET`
  and `MEETING_SERVER_NAME` and event types can offer it like Zoom. Each booking gets its own room,
  moved on reschedule and removed on cancel; the link goes into the calendar event and emails. New
  event types start with it when it is configured.
- **Single sign-on through an OpenID Connect provider** (AUTH-007): set `OIDC_ISSUER`,
  `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` (optionally `OIDC_NAME` and `OIDC_SCOPES`) and register
  `{APP_URL}/api/auth/callback/oidc` at the provider. A **Sign in with {OIDC_NAME}** button comes
  first on the sign-in and sign-up pages. Discovery, PKCE, nonce and ID-token signature checks are
  built in. People from the provider can create an account whatever the sign-up mode; the first
  account still becomes the administrator. A sign-in joins an account only through the provider's
  subject, never by email address: with several organisations in one provider, an address marked
  verified proves nothing. Each sign-in copies the person's name and picture from the provider;
  the account keeps its own email address.
- **Accounts hook for the identity provider** (AUTH-007): with `SOLUMA_HOOK_SECRET` set,
  `POST /api/soluma/v1/users/disable` and `/enable` with `{"sub": "<provider subject>"}` and that
  secret as Bearer token turn the account joined to that subject off (all its sessions end at
  once) or on again. Without the secret the endpoints answer 404; the last active administrator is
  never turned off.
- **Replies reach the other party** of a booking: booking, cancellation, request, decline, "pick a
  new time" and workflow emails carry `Reply-To` the host (on mail to the invitee and guests) or the
  booker (on mail to hosts), so mail can go out from a no-reply sender. Account emails, team
  invitations and calendar-error notices have none.
- `OIDC_ONLY=true` makes the provider the only way in: the sign-in and sign-up pages show just its
  button, and password sign-in and sign-up, email sign-in links, password resets and changes and
  Google/Microsoft sign-in are refused. Team invitation emails then tell people to sign in through
  the provider.

### Fixed
- The usernames `call`, `calls` and `meet` are reserved, so no booking page shadows a meeting
  server served under `/call` on the same host.
- Embeds with `theme=light` or `theme=dark` showed the built-in primary and highlight colors (and,
  with `theme=light`, the built-in corner radius) when the visitor's own color mode was the other
  one. They now use the instance theme.

### Changed
- The selected item in the dashboard navigation is marked with a thin gradient strip down its left
  edge.
- Uploaded logos are fitted into a box 30px tall and 128px wide in headers, instead of always
  being 30px tall (up to 180px wide). A square mark looks as before; a long wordmark no longer
  fills the whole header row (a 6:1 logo is now about 20px tall).
- When a Google, Microsoft or OIDC sign-in fails at the callback (for example a disabled account,
  or an address that can't be linked), you land back on the sign-in page with a message instead
  of a bare error page.
- Theme colors are also checked against the card surface: a primary or highlight color must reach
  3:1 against cards as well as the page, and link text derived from the highlight color must read on
  both. With the built-in surfaces this only affects dark-mode colors close to the limit.

### Upgrading
- Migration 0017 adds `profile_settings.calendar_from_sign_in` (on by default). Calendars from
  the sign-in provider stay off until `OIDC_CALDAV_URL` is set
  ([self-hosting](docs/03-architecture/self-hosting.md#calendars-from-the-sign-in-provider)).
- Migration 0016 adds the `meeting_server` location kind. Single sign-on stays off until the `OIDC_*` variables are set
  ([self-hosting](docs/03-architecture/self-hosting.md#single-sign-on-oidc)).
- The theme settings need no migration: they live in the existing `instance_settings.theme`
  column. Instances look as before until an admin picks a neutral base or a surface color.

### Upgrading from OpenCalendar
- Replace the image `ghcr.io/kudretyilmazz/opencalendar` with `ghcr.io/soluma-io/librecal:0.1.0`
  (or set `OPENCALENDAR_IMAGE` to it) and restart; migrations run on start as before. Nothing else
  needs to change. An instance that never set an app name now shows "LibreCal" instead of
  "OpenCalendar"; set **Administration → Branding → App name** to keep a name of your own.

## OpenCalendar releases

The releases below are OpenCalendar's, by Kudret Yılmaz, which LibreCal 0.1.0 is based on.

## [1.3.1] - 2026-11-04

### Fixed
- **Gmail showed "Unable to load event"** on booking confirmation emails when the destination
  calendar is Google, and the event reached the invitee's calendar only later. The Google event
  now carries the same iCalUID as the emailed invitation, so Gmail's invitation card loads it.

### Security
- Updated production dependencies with high/critical advisories: `next` 16.4.5, `undici` 8.12.3,
  plus `better-auth`, `zod` and transitive packages within their existing ranges.

### Upgrading
- No migrations. The fix applies to bookings created after the upgrade; existing Google events
  keep their current UID.

## [1.3.0] - 2026-10-01

### Added
- **Assign all team members** for collective and round-robin event types: everyone in the team
  hosts, including people who join later (added when they accept their invitation, removed when
  they leave).
- Team event types without hosts (which offer no times) are flagged on the event type page and the
  team page.
- Team bookings (collective and round robin) show a badge with the team's name on the dashboard
  home and the Bookings page, and the Bookings page has a **Team** filter (personal only, or one
  team). Who sees which booking is unchanged: hosts see the bookings they host.

### Changed
- Booking pages and embeds need much less scrolling. The layout follows the booking widget's own
  width instead of the window's, so popups and narrow host columns get the side-by-side calendar
  and times (with day cells capped in size) instead of a stretched calendar with the times pushed
  below it. On phones the event header is compact, the time zone and clock format fold into one
  line, the day's times show as a grid and scroll into view as soon as a day is picked.
- The booking form is shorter: guests and notes open from **Add guests** / **Add a note** (they
  stay open when prefilled), and on phones the confirm button stays at the bottom of the screen.
- Popup embeds fit their content instead of a fixed height (no empty space below short pages), and
  open full screen on phones with the close button inside the screen.
- **Request reschedule** on the Bookings page no longer cancels the booking. The invitee gets a
  "Please pick a new time" email with a link that opens the booking page in reschedule mode (their
  details filled in); the meeting keeps its time, marked **New time requested**, until they pick a
  new one. A confirmation dialog states that the email will be sent before anything goes out.
  Not offered for recurring series, seated events or event types with rescheduling turned off.

### Fixed
- Inline embeds now shrink when their content gets shorter (e.g. from the calendar to the booking
  form); before, the iframe could only grow and left an empty gap on the host page.
- Popup embeds opened from a partner site's own dialog (Radix, Headless UI and similar modal
  libraries) could not be tapped or clicked on phones: the popup inherited the host page's
  `body { pointer-events: none }` lock. The popup now always receives input, whatever the host
  page does.
- **Reschedule** and **Book again** on the booking confirmation page opened the organizer's
  personal URL for team (collective and round-robin) event types, which returned 404. They now
  open the team's booking page (`/team/{team}/{slug}`).

### Upgrading
- Migrations `0014_reschedule_request` and `0015_assign_all_team_members` run automatically and
  only add columns; existing bookings and team event types behave as before.
- Partner sites get the popup and inline embed fixes as soon as this version serves `embed.js`;
  no change is needed on their side.

## [1.2.0] - 2026-10-01

### Added
- Instance administration (ADM-009): an **Administration** area for instance admins, with an
  overview, and a users page to search and filter accounts, make or remove admins, disable, enable
  and delete accounts. Admins can't remove their own access and the last active admin is always
  kept.
- White-label branding (ADM-011), changeable without a redeploy:
  - App name and description in page titles, headers and emails; logo, dark-mode logo, favicon and
    home-screen icon uploads (stored in PostgreSQL).
  - Separate switches to hide "Powered by OpenCalendar" and the footer source link. A hidden
    source link is replaced by an **About** link; the new `/about` page always offers the source
    code (AGPL-3.0 section 13).
  - Theme: primary and highlight colors for light and dark mode, corner radius and the default
    color mode, with a live preview. Colors too close to the page background are refused.
  - Emails: button color and footer text; the logo is included when it is PNG, JPEG or WebP.
- Platform settings: a sign-up mode that overrides `SIGNUP_MODE`, home page and sign-in texts,
  hiding configured Google/Microsoft sign-in buttons, and defaults (time zone, week start, time
  format) for new accounts.

### Changed
- Text on team and embed brand colors is now chosen for contrast, so light brand colors stay
  readable on booking pages and routing forms.
- `about` is now a reserved username.

### Upgrading
- Migration `0013_instance_settings` runs automatically and adds two tables. Instances that aren't
  customized look and behave exactly as before; `SIGNUP_MODE` keeps applying until an admin picks
  another mode.

## [1.1.0] - 2026-09-30

### Changed
- The UI is built on shadcn/ui: dates use a calendar popover, times a slot picker, time zones a
  searchable list, confirmations a dialog; no browser-default form controls remain.
- A new dashboard home: today's and tomorrow's bookings with join, accept and decline, this week
  at a glance (meetings, requests, no-shows), your booking link, event types and working hours. New
  accounts get a setup checklist with progress and a one-click "use my time zone".
- Grouped sidebar navigation with icons and a count of bookings awaiting confirmation; a menu
  sheet on phones.
- Every dashboard page redesigned in the same language: event types (filters, search, weekly
  counts, on/off switch, actions menu, team event types), bookings (tab counts, date-range filter,
  rows grouped by day with expandable details; Upcoming now includes requests awaiting
  confirmation), availability (schedule switcher, week at a glance, copy hours to other days),
  settings (sectioned layout, theme tiles), calendars (per-calendar conflict switch and destination,
  connect dialogs), teams (cards with stats, members table), routing forms (response trend, latest
  responses, rules summary) and webhooks (health, delivery table with a failed filter).
- Destructive actions (delete schedule, team, event type, routing form, webhook, account; disconnect
  a calendar) ask for confirmation first.

### Added
- Embed builder: an **Embed** action on event types, the booking page, teams, team event types and
  routing forms opens a builder with inline, floating button, popup and email tabs, options (theme,
  brand color, layout, hide details, prefill, button), a live preview and copy-ready HTML, iframe or
  link code.
- Email embed: pick free times and paste them into an email (Gmail/Outlook/Apple Mail-safe HTML or
  plain text); each time opens the booking form on that time.
- Week and column layouts for booking pages and embeds, with a layout switcher for bookers, and
  `slot=` / `month=` booking link parameters.
- A Coolify template (`deploy/coolify/opencalendar.yaml`): paste it into a Docker Compose Empty
  resource, set SMTP and deploy; Coolify generates the secrets and the domain.

### Fixed
- Saving the schedule, event type, routing form, workflow or team forms no longer snaps checkboxes,
  switches and selects back to their first value on screen.

## [1.0.0] - 2026-09-29

First stable release: self-hostable scheduling with team features in the open core (AGPL-3.0).

### Scheduling
- Availability schedules with weekly hours, date overrides and several schedules per person; a
  pure, deterministic availability engine (time zones and DST, buffers, minimum notice, booking
  window, slot interval, limits, seats) and a troubleshooter that explains why a time is not
  offered.
- Event types: several durations, locations (in person, phone, link, Jitsi, Google Meet,
  Microsoft Teams, Zoom), booking questions with URL prefill and UTM capture, requires
  confirmation, seats, weekly/monthly recurring bookings, frequency and duration limits, hidden
  event types and single-use private links, redirect after booking, cancellation and reschedule
  policies, locked time zone, custom event names.
- Public booking pages with time-zone detection, slot holds while the form is filled in,
  double-booking protection in the database, reschedule and cancel links, accept/reject for
  pending requests, no-show marking.

### Calendars and video
- Google Calendar, Microsoft 365, CalDAV (iCloud, Fastmail, Nextcloud, …) and ICS feeds as
  conflict calendars, a destination calendar per person or event type, Google Meet, Teams and
  Zoom meeting links. Credentials are encrypted (AES-256-GCM, key rotation supported).

### Teams
- Teams with owner/admin/member roles, email invitations and a public team page.
- Collective and round-robin event types (weights, priority, fixed hosts, the reason for each
  assignment is stored), managed event types with locked fields, dynamic group links (opt-in),
  a team availability view, team workflows, and member removal that reassigns or cancels their
  future team bookings.
- Routing forms: builder, ordered AND/OR rules, mandatory fallback, prefill into booking
  questions, stored trace per submission with CSV export, embeddable and headless routing.

### Automation and integrations
- Email notifications with iCalendar attachments, email workflows and a default 24-hour
  reminder.
- Signed webhooks (HMAC-SHA256) for personal and team scopes, including routing-form submissions,
  with retries, an SSRF guard and a delivery log.
- Reminder workflows carry working cancel/reschedule links; event-type descriptions support a
  safe Markdown subset.
- Embed script (inline, popup, floating button) with `postMessage` events, auto-resize and a
  `frame-ancestors` allow-list.

### Operations and security
- `node cli.js migrate | rotate-keys | create-admin` for operators (encryption key rotation
  re-encrypts every stored secret).
- One Docker image (web, worker, CLI) and a `docker compose up -d` stack with PostgreSQL only
  (no Redis); runtime configuration; automatic, forward-only migrations; health endpoints
  (`/api/health/live` reports the version) and Prometheus metrics.
- Email + password, magic link, Google and Microsoft sign-in; account lockout and rate limits;
  per-request CSP nonces; optional self-hosted proof-of-work CAPTCHA (ALTCHA); account deletion.
- Every page links to the source code (AGPL-3.0 §13); set `SOURCE_URL` if you run a fork.

### Known limitations
See the verification notes and deviations per milestone in
[implementation steps](docs/04-development/implementation-steps.md) and the requirement status in
[traceability](docs/05-roadmap/traceability.md). In short:
- Google, Microsoft 365 and Zoom were verified with contract tests and fakes, not yet with live
  accounts; CalDAV was verified against a real server.
- Team event types have no seats, recurring series or single-use links; calendar events are
  written to the organizer's calendar only (co-hosts are invited); seated bookings and recurring
  series can't be rescheduled as a whole.
- No public REST API or API keys yet (planned, roadmap M5); webhooks and embeds are the
  integration points. Payments, insights and translations are also M5.
- No session list or password-change screen yet (password reset works and signs out everywhere).
