# Getting Started

Set up your account and publish your booking page in a few minutes.

## Start an organization on hosted MeetPad

On a hosted MeetPad with a free trial, you set up your organization yourself:

1. Open the sign-up page (the site's address with `/start`), and continue with Google or Microsoft, or enter your **Work email** and the code you get by email.
2. Enter your name and your organization's, and choose its address. The page says whether the address is free.
3. Follow the first steps: connect a calendar, create an event type from a template, and invite your team. **Skip for now** leaves a step for later.

**Home** lists what is left to set up. Your trial needs no card; see [Billing](./administration.md#billing) for what comes after it.

To get back in, open your organization's own sign-in page, enter your email and click **Email me a sign-in link**. If you don't know its address, enter your work email at `/start/login` on the site you signed up on, and you get a link to it.

If your organization is there already, sign up as below.

## Sign up

1. On the sign-in page, click **Sign up** (next to "No account?").
2. Enter your **Name**, **Email** and **Password** (at least 10 characters). If your administrator has set them up, you can instead click **Continue with Google** or **Continue with Microsoft**.
3. Click **Create account**.

Some instances are invite-only or have sign-ups turned off. In that case the sign-up page says **Sign-ups are closed**. On an invite-only instance, ask an administrator to invite your email address to a team; then open the sign-in page, choose **Sign in with an email link instead**, enter the invited address and click **Email me a sign-in link** — the link creates your account.

If your organization signs you in through its own login (single sign-on), the sign-in and sign-up pages show a **Sign in with …** button first. Click it and sign in there: the first time, it creates your account, even when sign-ups are otherwise closed. Some instances offer only that button.

## Verify your email

After signing up with email and password you see **Check your email**. Open the email and click the verification link (it expires in 24 hours). You can't sign in with your password until your email is verified.

If you don't see the email, check your spam folder. If you try to sign in before verifying, a new verification link is sent to you.

## Sign in

On the sign-in page, enter your **Email** and **Password** and click **Sign in**. You can also:

- Click **Sign in with an email link instead** and then **Email me a sign-in link**. The link expires in 15 minutes.
- Click **Forgot your password?** to get a reset link by email. It expires in 60 minutes.

## Get around

The sidebar lists the app's pages. To go straight to one, click **Go to…** at the sidebar's top or press
**⌘K** (**Ctrl K** on Windows and Linux), type a few letters of what you want and press **Enter**. The
list has every page you can open, your Settings sections, the teams you run, and what you can make, such
as **New event type** or **Connect a calendar**. **Esc** closes it.

**Home** has two lists. **Needs you** holds what waits for you: booking requests to confirm,
[payments to check](./bookings.md#paid-bookings) on bookings you host, calendars to connect again, team
invitations and the set-up steps still open. A row goes away once it is done. **Coming up** holds your
bookings of the next seven days.

## Publish your booking page

To let people book you, you need a verified email address, a username and at least one event type that is turned on. The **Home** page lists the steps still open under **Needs you** (these, and setting your time zone and connecting a calendar), each with a link to where it is done. For the time zone, a button such as **Use Europe/Berlin** takes the zone your browser reports, or **Set time zone** opens **Settings > Preferences**. **Connect calendar** opens **Availability > Calendars**.

### Your settings

Click your picture at the top of the sidebar, or **Settings** at its foot. In **Settings**
(`/settings`) the sidebar shows its sections instead of the app's pages: **Profile**,
**Preferences**, **Security** and **Integrations**, with **Help** at its foot (on a phone, in the
menu). **Back to MeetPad** at its top takes you back to the app. **Integrations** is read only: it lists
the apps an administrator installed that may act for you, and the webhooks that receive your
bookings (see [Apps](./embedding-and-integrations.md#apps)).

There is no Save button: each setting is saved as soon as you change it, and the page says
**Saved.** If a value is refused (a username that is taken, for example), it stays in its field
with the reason under it, and your other changes are still saved.

### Set your username

1. Open **Settings** (it opens on **Profile**).
2. Under **Booking page address**, enter a **Username** (3–32 characters: lowercase letters, numbers and hyphens, not starting or ending with a hyphen). For example, `alice` gives you a booking page at `/alice`. Some names, such as `admin`, `settings`, `home` or `calendars`, are reserved because they are the app's own pages.
3. Under **Settings > Preferences**, set your **Time zone**.

Your public page is now at `/{username}`. **Profile** shows its address with **Copy link** and
**Open page**; **Event types** has **Embed** and the page's link in its ⋮ menu.

On **Profile** you can also set your **Name**, which is shown on your booking page and in emails.
Your **Email** is shown there too; it is the address you sign in with, and it cannot be changed.

### Time zone and display preferences

Under **Settings > Preferences**:
- **Time zone** — your local time. Your availability and bookings are shown in it, and it is used for new schedules and in your emails.
- **Language** — English or Deutsch. The app and your emails use it, and it formats dates and times.
- **Week starts on** — Sunday, Monday, or Saturday.
- **Time format** — 12-hour (2:30 PM) or 24-hour (14:30).

Also there, **Theme** is System, Light or Dark. It only changes how the app looks
to you.

People who book you see times in their own time zone, unless the event type always shows times in a fixed zone (see [Event types → Always show times in](./event-types.md#lock-time-zone)).

### Allow group bookings with teammates

To let people book you together with members of your teams (e.g., `/you+colleague`), open **Settings** (**Profile**) and turn on **Allow group bookings with you**. Everyone in the link must share a team and have this turned on. See [Teams → Dynamic group links](./teams.md#dynamic-group-links) for details.

## Create your first event type

1. Click **Event types** in the sidebar, then **New event type** in the top bar.
2. Enter a **Title** (e.g., "30-minute intro call"). The **URL** is filled in from the title.
3. Set the **Default duration (minutes)** (5–720, default 30).
4. Optionally add a location under **Add a location**: in person, a phone call, a custom meeting link, Jitsi Meet, Google Meet, Microsoft Teams or Zoom (or your instance's own video calls, if it has them).
5. Click **Create event type** in the top bar.

Once your email is verified and you have a username, the event type is bookable at `/{username}/{slug}`.

## Next steps

- [Set your availability](./availability.md) — Define your working hours so people know when they can book you.
- [Configure event type details](./event-types.md) — Add buffers, minimum notice, booking limits, booking questions, and more.
- [Connect your calendar](./calendars.md) — Block your availability when you have other commitments.
- [Teams](./teams.md) — Work with colleagues on shared event types. An administrator adds you to a team.

### Team invitations

When an administrator invites you to a team by email, the invitation shows on your **Home** page
once your email address is verified, with who invited you and until when it is open. Click **Accept** to join or **Decline**. An invite
link someone sent you opens a page that names the team, with **Join**. Once you are in a team, the
team event types you host are listed under **Event types**.

## Manage your account

### Change your password

There is no password change screen yet. Sign out, click **Forgot your password?** on the sign-in page and follow the emailed link. Resetting your password signs you out everywhere.

### Turn on two-factor sign-in

Two-factor sign-in asks for a code from an authenticator app (such as 1Password, Google Authenticator or Aegis) after your password or an email sign-in link.

1. Open **Settings > Security** and click **Set up two-factor**.
2. Enter your password (accounts without one skip this step) and click **Continue**.
3. Scan the QR code with your app, or type the key shown beside it.
4. Enter the 6-digit code from the app and click **Turn on**.
5. Copy or download the backup codes and click **I've saved them**. They are shown only once; each signs you in once if you lose your phone.

On the same page, **New backup codes** replaces the old ones, and **Turn off two-factor** asks for your password. If you have lost both your app and your codes, an administrator can reset two-factor for you from **Settings > Users**. An administrator can't reset their own: another administrator does, or, for the only one, whoever runs the server (`node cli.js reset-two-factor <email>`, see [Locked out of two-factor](../03-architecture/self-hosting.md#locked-out-of-two-factor)).

When the instance requires two-factor, signing in takes you to the setup first; the rest of the app opens once it is on.

### Let an administrator sign in as you

When you need help, an administrator can see MeetPad as you do, but only if you allow it. Open
**Settings**, then the **Security** tab, and pick **Let admins sign in as you to help**:

- **Off** (the default): nobody can.
- **View only**: an administrator can look around your account but can't change anything.
- **View and make changes**: they may also save changes for you, each one recorded.

Even with changes allowed, an administrator signed in as you can never change your password,
two-factor sign-in, email, sessions or this setting, and can't delete your account: those buttons are
off for them, with a line saying why. With **View only**, all of your settings are. Each time lasts
an hour at most. Lowering the setting ends any running one at once.

Each time an administrator signs in as you, you get an email saying who, when it started and when
it ends at the latest, how (view only or changes allowed) and the reason they gave, with a link to
this page.

Below the setting, **Recent admin sign-ins** lists who signed in as you, when, how (view only or
changes allowed) and the reason they gave.

### Delete your account

1. Open **Settings** (**Profile**); **Danger zone** is at the foot of the page.
2. Click **Delete account**; a dialog asks **Delete your account?**
3. Type your email address to confirm and click **Delete my account**.

If you are your organization's only administrator, **Delete account** is switched off and says why: make someone else an administrator under **Settings > Users** first, so the organization keeps someone who can run it.

Deleting your account cancels your upcoming bookings (invitees are notified) and permanently deletes your account, schedules, event types and bookings. This cannot be undone. Upcoming paid bookings are refunded in full, and a checkout a booker still has open is closed ([details](bookings.md#paid-bookings)). This happens at Stripe before anything is deleted: if Stripe can't be reached, your account is not deleted (your upcoming bookings stay cancelled) and you can try again a few minutes later.
