# Administration

A MeetPad server is one organization. Its administrators set it up and run it: the teams and who
manages them, the accounts, how the app looks, what it sends to other services, how people sign in,
and the record of what happened. Only administrators see:

- **Teams** in the sidebar: every team, who is in it and who manages it.
- The **Organization** group in **Settings**:
  - **General**: the server's default language, and the time zone, week start and clock new accounts start with.
  - **Users**: every account, a page for each one, invitations, and signing in as a member to help.
  - **Access**: who can sign up, which sign-in buttons show, whether two-factor sign-in is required,
    single sign-on through SAML identity providers, and the blocklist.
  - **Branding**: the app's name, logo, colors, emails and the landing page.
  - **Payments**: the server's Stripe account, which takes payments for paid event types (see
    [Payments](#payments)).
  - **Billing**: your plan and seats, when you signed up for hosted MeetPad yourself (see
    [Billing](#billing)).
  - **Integrations**: the webhooks that send bookings to other services, the apps that use the API,
    and the calendars your organization connects for everyone in a domain.
  - **Audit log**: sign-ins and administrative changes, with who, when and from where.

**Last updated:** 2026-12-16

## Who is an administrator

A server has two roles, shown as **Admin** and **Member**.

- The first account created on an instance becomes its administrator.
- An administrator can make other accounts administrators on their page under **Users**.
- From the command line: `node cli.js create-admin <email>`.

An administrator does not need to be in a team to change it. Members change only what is theirs:
their settings, calendars, availability, their own event types and routing forms, and the bookings
they host. A member (or an administrator) who manages a team also runs that team's event types,
schedules, routing forms, workflows, attributes and limits (see [Teams](./teams.md)).

## How saving works

The Organization sections save each setting as soon as you change it; there is no Save button. The
page says **Saved.** when it is done. A value that is refused (a color with too little contrast,
for example) stays in its field with the reason under it, and its tab is marked; your other
changes are still saved.

Changes apply immediately on the server you saved them on, and within about 15 seconds on other
replicas.

Addresses from older versions still work, with their query strings:

| Old address | Opens |
|---|---|
| `/admin`, `/admin/users` | **Settings > Users** (`/settings/users`) |
| `/admin/users/<id>` | that account's page (`/settings/users/<id>`) |
| `/admin/users?tab=signups`, `?tab=security`, `/admin/platform`, `/admin/access` | **Settings > Access** |
| `/admin/settings`, `/admin/general` | **Settings > General** |
| `/admin/teams`, `/admin/teams/<id>` | **Teams** (`/teams`), that team |
| `/admin/branding`, `/admin/theme`, `/admin/emails` | **Settings > Branding** (and its tab) |
| `/admin/integrations/...` | **Settings > Integrations** (`/settings/integrations/...`) |
| `/admin/security` | **Settings > Audit log** (`/settings/audit-log`) |
| `/admin/security?tab=blocklist`, `?tab=sso` | **Settings > Access** |
| `/admin/payments`, `/admin/audit-log` | **Settings > Payments**, **Settings > Audit log** |
| any other `/admin/...` | **Settings** |
| `/settings?tab=region`, `?tab=appearance` | **Settings > Preferences** |
| `/settings?tab=security` | **Settings > Security** |
| `/settings?tab=integrations`, `/settings/webhooks`, `/settings/apps`, `/settings/connect/...` | **Settings > Integrations** |
| `/dashboard`, `/settings/profile` | **Home**, **Settings** |
| `/calendars`, `/settings/calendars` | **Availability > Calendars** (`/availability/calendars`) |

The redirects are temporary. API paths did not change.

## Teams

**Teams** in the sidebar lists every team on the server with **Name** (and its URL), **Members**, **Managers**,
**Event types** and **Private**. **Search** finds a team by name or URL. **+ Team** in the top bar
creates one; it starts with nobody in it. Click a team to open its page, where you add people, make
managers, invite by email, link or CSV file, and change everything about the team, without joining
it. See [Teams](./teams.md) for the team page.

## Users

**Settings > Users** lists the accounts, and the invitations that are still open.

### Invite people

**+ Invite** in the top bar opens a side panel: enter up to 20 email addresses and the role
(**Member** or **Admin**), then send. Each person gets an email asking them to sign in with
**Email me a sign-in link** at the sign-in page; that creates their account, even when **Access**
is set to **Invite only**, and gives it the role. An invitation lasts 14 days; inviting the same
address again renews it. Addresses that already have an account are refused. Someone who signs up
with a password instead keeps the role **Member**, even with an invitation; set their role on their
account's page. **Pending
invitations** under the accounts lists who hasn't joined yet (expired ones included), with
**Resend** and **Revoke**. To add someone to a team as well, invite them from the team's
**Members** tab.

### The account list

The list shows everyone who can sign in, newest first, with their profile picture (initials when
they have none), their username (the address of their booking page), their role (**Admin** or
**Member**), their status
(**Active**, **Unverified** or **Disabled**), when they joined and when they were last active.

- **Search** by name, email or username.
- **Filter** by role (**Admin** or **Member**) and status (active or disabled).
- The quick filters **All**, **Admins** and **Disabled** show how many accounts each has.
- Click an account to open its page. Your own account is marked **(you)** and has no page here:
  another administrator manages it.

### An account's page

An account's page shows, on one page, its picture, name, email and username, whether it is active,
and when it joined and was last active. These belong to the person and can't be changed here; they
change them in their own Settings. Below them:

- **Role**: **Member** or **Admin**. An admin can open the Organization sections and change any
  team. The change is saved at once and the account is signed out, so it applies right away.
- **Teams**: the teams the person is in, with a check where they are a manager. Click a team to
  open it; who is in it and who manages it are set on its **Members** tab.
- **Two-factor**: whether it is on, and **Reset two-factor** (see [Access](#access)).
- **Admin actions**:

| Action | What happens |
|---|---|
| **Disable account** | Asks first. The account can't sign in, is signed out everywhere, no app can act for it, and it can't be booked until it is enabled again. |
| **Enable account** | Undoes **Disable account**. |
| **Delete account** | Cancels the account's upcoming bookings (invitees are notified; paid ones are refunded in full, open checkouts closed) and deletes the account with its schedules, event types and bookings permanently. Type the account's email to confirm. The refunds and closes are made at Stripe before anything is deleted; if Stripe refuses one or can't be reached, nothing is deleted and a message says so (the account stays disabled and without administrator rights, its upcoming bookings stay cancelled): delete it again a few minutes later. If it keeps failing, refund the payment or expire the checkout in Stripe's Dashboard (MeetPad hears of it from Stripe), then delete it again. With payments switched off, an account with payments to settle can't be deleted until they are on again, and nothing about it changes. |

**Sign in as <name>** (in the page's **⋮** menu) appears only for a member who allows it in their
settings, who isn't an administrator, isn't disabled and isn't you; see [Signing in as a
member](#signing-in-as-a-member).

Two rules keep the instance manageable:

- You can't remove your own access (demote, disable or delete yourself). Ask another administrator.
- The last active administrator can't be demoted, disabled or deleted, and can't delete their own
  account under **Settings > Profile**. Make someone else an administrator first.

### Signing in as a member

To help someone, you can see MeetPad as they do, if they allowed it under **Settings > Security**
(**Let admins sign in as you to help**: Off, View only, or View and make changes).

1. Open the member's page (**Settings > Users**), open **⋮** in the top bar and choose **Sign in as <name>**.
2. Choose **View only** (the default) or, when the member allows it, **Allow changes**.
3. Give a reason. It is kept in the audit log and the member sees it.

The member gets an email each time, naming you, when it started and ends, whether changes are
allowed, and your reason.

You land on their **Home**. A banner at the top says whose account you are in, whether changes are
allowed and when it ends. **Stop** takes you back to your own account, on the member's page.

- **View only** means nothing can be saved. A change you try is refused and the banner says why.
- **Allow changes** lets you save for them; each change is recorded in the audit log with your name
  behind theirs. Their password, two-factor sign-in, email, sessions, their consent and deleting
  their account stay off limits either way.
- It lasts an hour at most. After that you are signed out and sign in again as yourself.
- It ends at once when the member lowers their consent, is disabled or becomes an administrator.
- Signing out while signed in as a member signs you out of your own account too.
- Starting, stopping and every change are in the audit log (`impersonation.started`,
  `impersonation.stopped`, `impersonation.write`), and the member sees each time in their settings.

## General

- **Default language** is the language of new accounts, of the sign-in pages, and of visitors whose
  browser asks for one MeetPad doesn't have. Its server default is the `DEFAULT_LOCALE`
  environment variable, else English. Each person chooses their own under **Settings >
  Preferences**.
- **Time zone**, **First day of the week** and **Time format** for accounts created from now on.
  People can change their own later.

## Access

- **Who can create an account**: **Server default** follows the `SIGNUP_MODE` environment
  variable (the choice shows which one it is); **Open to everyone**, **Invite only** and
  **Closed** override it. With **Invite only**, people invited under **Users** or by a team can
  join with a sign-in link or with Google or Microsoft. The first account can always be created,
  and people who sign in through the instance's single sign-on provider (`OIDC_*` variables)
  always get an account. The section also shows how many accounts were created this month.
- **Sign-in options** (only when Google, Microsoft or an OpenID Connect provider is set up on the
  server): **Hide "Continue with Google"** and **Hide "Continue with Microsoft"** hide a button on
  the sign-in page. To turn a provider off completely, remove its credentials from the server
  environment. **Sign in through … only** (only with the server's OpenID Connect provider, `OIDC_*`
  variables) turns off passwords, email links, Google, Microsoft and SAML for this organization;
  **Server default** follows `OIDC_ONLY`.
- **Booking check**: **Proof of work (ALTCHA)** has the booker's browser solve a small puzzle
  before a booking is sent; nobody types anything and no other service is asked. **Server
  default** follows the `CAPTCHA` variable.
- **Embedding**: the websites that may show your booking pages in a frame (the embed code), as
  origins separated by spaces (`https://example.com https://*.example.org`); `*` allows any
  website and `none` none. Left empty, the server's `EMBED_ALLOWED_ORIGINS` applies, and the hint
  shows it.
- **Require two-factor** (off by default) sends every member without two-factor sign-in to its setup when they next open the app; the app's pages, and connecting a calendar, wait until it is on. The section counts the active accounts that haven't set it up. Some things are outside it:
  - Sign-ins through Google, Microsoft or single sign-on don't ask for the code; the provider's own second factor applies there. Members who only sign in that way are still asked to set it up, but the code protects their password and email-link sign-ins only. On an instance that signs in only through single sign-on, the switch has no effect.
  - Apps installed under **Integrations** act for people through the API without a second factor;
    the app's secret is the credential. Revoke an app if it must not.

On an account's page, **Two-factor** shows whether it is on. **Reset two-factor** turns it off for someone who lost their authenticator app and backup codes, and signs them out everywhere; they set it up again at their next sign-in. You can't reset your own. If you are the only administrator and have lost your app and your codes, whoever runs the server resets it with `node cli.js reset-two-factor <email>` (see [Locked out of two-factor](../03-architecture/self-hosting.md#locked-out-of-two-factor)). Keep your backup codes somewhere safe, or make a second administrator.

### Single sign-on

People can sign in through your organization's SAML identity provider (Entra ID, Okta, ADFS,
Keycloak and others). Open **Settings > Access**, section **Single sign-on**. The list shows
each provider's **Name**, **Domains**, **Entity ID** and when it was **Created**.

To add one:

1. Click **Add provider** in the section's heading. The sheet opens.
2. Under **For the identity provider**, copy the **Entity ID (audience)** and the **ACS URL
   (reply URL)** into a new SAML app at your identity provider. Have it send the email address as
   an attribute named `email`, and sign its responses.
3. Back in MeetPad, enter a **Name** and the **Email domains** the provider signs in, separated by
   commas. Subdomains are included, and a domain can belong to one provider only.
4. Under **Identity provider**, paste its **Metadata XML**, or choose to enter its **Entity ID**,
   **Sign-in URL** and **Signing certificate**.
5. To let people start from the identity provider's own app list as well, turn on **Allow sign-in
   from the identity provider**. Leave it off otherwise.
6. Click **Save** in the sheet's footer. MeetPad checks the details and shows what's wrong at the
   field.

Click-by-click setups for Keycloak, authentik, Google Workspace and Entra ID:
[Single sign-on with Keycloak and authentik](./single-sign-on.md).

The sign-in page now shows **Sign in with SSO**. People enter their work email and continue at
their identity provider. The first time, MeetPad makes their account, whatever **Who can create an
account** says. Someone who already has an account with that address is refused until it is
joined to the provider; see
[Single sign-on (SAML)](../03-architecture/self-hosting.md#single-sign-on-saml) for how.

Click a provider to change it, for example to paste a new certificate before the old one expires.
To remove it, open **⋮** in the sheet's footer, choose **Remove provider** and confirm. Its people
can no longer sign in through it; their accounts stay. When the server is set to sign in only
through its OpenID Connect provider only (**Sign in through … only**, or `OIDC_ONLY`), SAML
sign-in is off and the section says so.
Every change is recorded in the audit log.

### Blocklist

The blocklist stops email addresses and whole domains from booking anyone on this server. Open
**Settings > Access**, section **Blocklist** (`/settings/access`).

The list shows each entry's **Address or domain**, **Kind**, **Reason**, **Added by** and **Added
on**, newest first. **Search** finds an entry by its address, domain or reason.

To add entries:

1. Click **Add entry** in the section's heading. A panel opens beside the list.
2. Under **Block**, pick **Domains** or **Email addresses**.
3. Enter one or more values, one per line. You can paste a whole list; commas and spaces separate
   values too. A domain may start with `@` or `*.`; both are dropped, so `@example.com`,
   `*.example.com` and `example.com` are the same entry. Case is ignored.
4. Optionally enter a **Reason**. Only administrators see it.
5. Click **Save**. If a value is not a valid address or domain, or is already on the list, nothing
   is added and the panel names those values.

To remove an entry, click its bin icon and confirm. It can book again right away.

How entries match:

- A **domain** blocks every address at that domain and at its subdomains: `example.com` blocks
  `ada@example.com` and `ada@mail.example.com`, but not `ada@notexample.com`. A domain needs at
  least two parts; a whole top-level domain such as `com` can't be blocked.
- An **email address** blocks exactly that address, ignoring case. Sub-addresses are not folded:
  blocking `ada@example.com` does not block `ada+news@example.com`, and the other way round. To
  block every address of a provider or company, block its domain.

Where it applies: everywhere a person is put on a booking, by anyone. The public booking page and
embeds (for the booker and every guest they list), bookings made through the API, a host booking a
meeting for someone (any time included), guests added to an existing booking from the dashboard or
the API, and reschedules: the booker's address is checked again, so a blocked booker can't move a
booking either (guests carried over from the old booking are not checked again). Bookings that exist when you add an entry stay as they
are; cancel them from **Bookings** if needed.

What the person sees: "This email address can't be used to book here." (or, for a guest, "A guest's
email address can't be used to book here."). The message does not mention the blocklist, and no
code or confirmation email is sent to a blocked address.

Every addition and removal is recorded in the audit log with who made it. Each refused booking is
recorded as **Booking blocked**, with the address and the entry that matched, at most once an hour
per entry and address, so repeated attempts can't flood the log.
## Branding

**Branding** has four tabs: **Identity**, **Theme**, **Emails** and **Pages**.

### Identity

- **App name** replaces "MeetPad" in the browser tab, on the landing page and in emails.
- **Description** is used by search engines and link previews. Leave it blank for the default.
- **Credits** decides what the footer of booking, sign-in and dashboard pages says:
  - **Hide "Powered by MeetPad"** removes the attribution text.
  - **Hide the source code link** replaces the link with an **About** link. The `/about` page always
    offers the source code.
  - With both hidden, pages have no footer.
- **Logos and icons** are uploaded here and stored in the database. Choosing a file with **Upload**
  saves it at once; **Use default** puts MeetPad's back.
- Without an uploaded logo, pages show MeetPad's mark (two linked rings) next to the app name, and
  emails carry the mark at the top; an uploaded PNG, JPEG or WebP logo takes its place in emails.
  An SVG logo shows on pages, but most mail programs can't show it, so emails then go without a
  logo rather than with MeetPad's. Without an uploaded favicon or home screen icon, browsers and
  phones get MeetPad's.
- In headers the logo is fitted into a box 30px tall and 128px wide: a square mark is shown 30px
  tall, a long wordmark smaller (a 6:1 logo about 20px tall). Upload it cropped tight to the
  artwork; the page adds the space around it.

| Image | Formats | Max size |
|---|---|---|
| Logo, logo for dark mode | PNG, JPEG, WebP, SVG | 1 MB |
| Favicon | ICO, PNG, SVG | 256 KB |
| Home screen icon | PNG (180×180) | 256 KB |

> **License note.** MeetPad is licensed under the AGPL-3.0. If your server runs a modified
> version, section 13 requires you to offer its source code to everyone who uses it. Hiding the footer
> link is allowed because `/about` keeps the offer, but set the `SOURCE_URL` environment variable to
> your fork.

### Theme

- **Neutral base** is the gray family for text, borders and muted areas: Slate (the default), Gray,
  Zinc, Neutral or Stone, the base colors of shadcn/ui. Stone is slightly warm; Zinc and Neutral are
  close to plain gray.
- **Surfaces**: **Background** colors the page; **Surface** colors cards, menus and dialogs;
  **Sidebar** colors the dashboard's side panel and, on phones, its top bar and menu. Set them
  separately for light and dark mode, or leave them blank for the neutral base's colors. Without a
  surface color, cards stay white on a custom light background and sit a shade lighter than a
  custom dark one; without a sidebar color, the sidebar uses the surface color.
- Borders, muted areas and secondary text are derived from the background and surface, tinted by the
  neutral base. With a sidebar color, the sidebar's selected item takes the surface color, like a
  card on it. Secondary text and link colors are adjusted until they read on all of them. A
  background, surface or sidebar on which the text, error or confirmation colors would fall below
  4.5:1 contrast is refused.
- **Colors**: **Primary** colors buttons and focus rings; **Highlight** colors badges, links and
  progress. Set them separately for light and dark mode, or leave a field blank for the default.
- Text on these colors is chosen automatically for readability. A color too close to the page
  background, the surface or the sidebar is refused (it needs 3:1 contrast).
- The previews show each mode's sidebar, page, a card, a button, a badge, a link and muted text, with
  the contrast of the button and the muted text.
- **Corner radius** rounds buttons, inputs and cards.
- **Default color mode** applies to visitors who haven't picked one. Signed-in people keep their own
  setting.
- A team's brand color and an embed's `brand` parameter still win on their booking pages.
- The theme reaches every page: the dashboard, booking pages, embeds (also those with
  `theme=light` or `theme=dark`), sign-in and Settings. Emails keep their own light look;
  their button color is set under **Emails**.

### Emails

- **Button color** for the buttons in every email (it needs 3:1 contrast with white).
- **Footer text** replaces the "Sent by …" line at the bottom of every email. Leave it blank for
  the default.
- **Preview** shows a booking email with your settings.
- Emails show the logo from **Identity** when it is a PNG, JPEG or WebP. Email apps don't display
  SVG, so an SVG logo is left out.

### Pages

- **Landing page**: the **Landing page headline** and **Landing page text** a visitor sees at the
  site's address before signing in. Leave a field blank for the default.
- **Sign-in notice**: shown above the sign-in and sign-up forms, for example who to ask for an
  account.

## Integrations

**Settings > Integrations** has three tabs for administrators: **Webhooks**, **Apps** and
**Calendars**. Only administrators set them up; each member sees under **Settings > Integrations**
which apps may act for them and which webhooks receive their bookings, and under
**Availability > Calendars** the calendar your organization connected for them.

### Webhooks

A webhook sends a signed POST request to an address when bookings change or routing forms are
submitted, for example to a CRM or a chat. The **Webhooks** tab lists every webhook with its
**Endpoint**, **Scope**, **Status** (**Active**, **Paused** or **Failing**) and **Last delivery**.
**Search** finds one by address or scope; the scope chips (**All**, **Organization**, **Teams**,
**People**, **Event types**) and **Filter** narrow the list, down to one team, person or event type.

To add one, click **Create webhook** in the section's heading. The webhook's page opens:

1. **Endpoint URL**: where requests go. It must be a public https:// address, unless the server
   allows private addresses (`WEBHOOK_ALLOW_PRIVATE`).
2. **Scope**: whose bookings it receives. Nothing is picked at first:
   - **Every booking on this server** (Organization): every booking, routing form response and
     out-of-office entry.
   - **A team's bookings**: bookings of the team's event types and of members' copies of its
     managed event types, and responses to the team's routing forms.
   - **One person's bookings**: bookings of the person's own event types and responses to their own
     routing forms. A booking of a team event type goes to the team's webhooks, not the host's.
   - **One event type's bookings**: bookings of that event type (and of the copies of a managed
     one).
3. **Filters**: the events it sends. Each row picks a subject (**Bookings**, **Meetings**,
   **Routing forms**, **Out of office**) and one event, or **All**. A new webhook starts with
   booking created, cancelled and rescheduled.
4. **Active** is on: turn it off to pause deliveries.
5. Click **Save** at the foot of the page (it stays disabled until the URL, a scope and a filter are set).
   The **Signing secret** shows once: copy it, your receiver needs it to check requests.

Click a webhook in the list to open its page again. There you change it and click **Save**, roll
the signing secret (**Roll secret**: the old one stops working at once), **Send test**, read the
**Deliveries** (all or failed only, and retry a failed one from its row) and, under **Danger zone**,
delete it. A team's **Settings** tab links to its webhooks. See
[Webhooks](./embedding-and-integrations.md#webhooks) for payloads and retries.

### Apps

An app is another service that uses MeetPad's API for the people on this server, such as a
webmail that shows bookings and booking links. You install it once; nobody else connects anything.

1. On the **Apps** tab, click **Install app** in the section's heading.
2. Enter the **App name** (shown here and in each person's Settings).
3. Under **Scopes**, tick what the app may do. Nothing is ticked at first, and **Install** stays
   disabled until you tick one.
4. Click **Install**. The app's secret shows once: copy it now and enter it in the app's
   server-side settings. MeetPad keeps only its hash.

An app acts for one person at a time, named in each request, with that person's rights and never
with administrator rights, even when it acts for an administrator. It can act for every active
account. Each person's **Settings > Integrations** lists it with when it last acted for them.

The list shows each app's **Name**, **Scopes** and **Last used**. Click one to open its page:

- **Name**: rename the app. The new name is saved when you stop typing, and shows here and in each
  person's Settings.
- **Scopes**: tick or untick what the app may do. Each change is saved at once and applies from the
  app's next request, with the secret it already has. One scope always stays ticked.
- **People**: whom the app has acted for, and when it last did.
- **Recent writes**: the latest 100 changes it made (time, person, request, status). They are kept
  for 90 days.
- **Rotate secret** gives the app a new secret. The old one stops working at once, so the app stops
  working until its new secret is entered where it is configured.
- **Revoke** stops the app for good.

Disabling an account stops every app from acting for it.

### Calendars

With a delegation, MeetPad connects the work calendar of everyone whose email address is in a
domain, without each person connecting it. Their calendar is checked for conflicts, and new bookings
go to it when they have chosen no other calendar. It works with Google Workspace (domain-wide
delegation) and Microsoft 365 (an app with application permissions). Each domain can have one
delegation per provider.

Because a delegation reaches whichever mailbox an address names, MeetPad connects only active
accounts whose address it has proven: confirmed through MeetPad's own email link (a password
sign-up or an email sign-in link), signed in with Google, or signed in through this domain's
single sign-on provider. An account that only signed in with Microsoft or the OpenID Connect
provider is connected once the person also sets a password or uses an email link. Disabling an
account removes its delegated connection.

The **Calendars** tab lists each delegation's **Domain**, **Provider**, **Client** (the service
account or app it uses), **Status** (**On**, **Off** or **Error**), **People** (how many are
connected through it, and how many of those fail) and **Last check**. An error is also written out
under the list.

**Set up Google Workspace**

1. In Google Cloud, create a service account and a JSON key for it.
2. In the Google Admin console, open **Security > Access and data control > API controls >
   Domain-wide delegation**, add the service account's client ID and these scopes:
   `https://www.googleapis.com/auth/calendar.readonly,https://www.googleapis.com/auth/calendar.events`
3. In MeetPad, click **Add delegation** in the section's heading, keep **Google Workspace**, enter the **Domain** (for
   example `example.com`), choose the key file or paste its text, and click **Add delegation**.

**Set up Microsoft 365**

1. In Microsoft Entra, register an application and create a client secret for it.
2. Under **API permissions**, add the Microsoft Graph *application* permission
   `Calendars.ReadWrite`, then **Grant admin consent**. To limit the app to some mailboxes, use an
   application access policy in Exchange Online.
3. In MeetPad, click **Add delegation**, choose **Microsoft 365**, enter the **Domain**, the
   **Directory (tenant) ID**, the **Application (client) ID** and the **Client secret**, and click
   **Add delegation**.

The key or secret is stored encrypted and is never shown again. MeetPad then connects everyone in
the domain in the background, and later everyone who signs up or changes to an address in it.
Someone who already connected the same account themselves keeps their own connection.

Click a delegation to open it:

- **Check access**: enter one address in the domain. MeetPad asks the provider for access to that
  person's calendars and says how many it found, or what went wrong. Nothing is changed. A passing
  check also retries everyone whose connection had failed.
- **On**: turn it off to stop using it. The connections stay, with everyone's calendar choices,
  but are not used until you turn it on again. Click **Save**.
- **Replace key**: enter a new key or secret and click **Save**; leave it empty to keep the old one.
- **Remove** (in the ⋮ menu): deletes the delegation and its key, and disconnects the calendars it
  connected. People's own connections stay.

Each change is recorded in the audit log. A delegation can read and write the calendars of everyone
in the domain at Google or Microsoft, not only of people on this server: keep its key safe.

## Audit log

The audit log lists who signed in and who changed something that matters, newest first, with the
time in your time zone, the action, the person who did it, what it was done to and the address it
came from. Point at an address to see the browser it came from. It records:

- every sign-in, with how (password, email link, Google, Microsoft, single sign-on, or a two-factor
  code that completed it); refused password sign-ins, with the email that was typed; wrong
  two-factor codes at sign-in, with the account they were for; sign-outs;
- two-factor turned on or off, and resets by an administrator or the operator's command;
- role changes, accounts disabled, enabled or deleted; invitations sent, sent again, revoked and
  accepted (with the role they gave), to the server or to a team;
- teams created, changed or deleted, members added or removed, managers marked, invite links made
  or revoked;
- apps installed, renamed or given other scopes (the old and new name or scopes), their secret
  rotated or revoked; webhooks created, changed or deleted;
- which settings changed under Branding and Users (the names of the settings, not their values);
- bookings moved to another host, and out-of-office entries a manager set for someone;
- payments the server could not settle by itself (see [Payments the server could not
  settle](#payments-the-server-could-not-settle)), and payments Stripe charged at another amount
  than the price, with who marked them as checked (see [Payments to review](#payments-to-review)).

It never holds passwords, codes, secrets or tokens. Reading pages and listing bookings are not
recorded, nor are people's changes to their own schedules and event types.

Filter the list with **Action** (one action, or a whole group such as "All sign-in events"),
**Person**, **From** and **To** (dates in your time zone), and the search field (names and email
addresses of the person or the target). **Clear filters** shows everything again. Fifty events show
at a time: **Older events** goes further back, **Newest events** returns to the top.
**Download CSV** saves the filtered list (up to 10,000 events) with every field, times in UTC.

Nobody can change or delete an event, administrators included: the database refuses it. Events stay
after the person in them is deleted, with the name and email they had. MeetPad never deletes old
events by itself; whoever runs the server can prune them deliberately (see
[ADR-0017](../adr/0017-audit-log.md)). The log holds names, email addresses and IP addresses of
everyone who signs in, so mention it in your privacy notice.

## Billing

This is for organizations that signed up for hosted MeetPad themselves. If someone else runs your
MeetPad server, you don't see it.

Your trial needs no card. A notice at the top of the app tells administrators how many days are left.

1. Open **Settings > Billing** (`/settings/billing`) and pick monthly or yearly.
2. Select **Add billing**. Stripe's page takes the card; MeetPad never sees it.

You pay for each account in use, with a minimum number of seats the page shows. Invite or disable
people and the seats follow by themselves. **Manage billing** opens Stripe's page for invoices, the
card, and cancelling.

Where one more account would raise your bill, the screens that add one say so, with the price per
seat: **Invite** in Settings > Users, on a team's Members tab and in the first steps, and **Enable
account** on a disabled account's page. An invited person takes their seat when they accept and
their account is made, not when you send the invitation; someone who already has an account takes
none. Paying, the bill goes up within a quarter of an hour and the rest of the billing period is
charged pro rata on your next invoice; during a trial that leads to paying, the seat is charged
from the trial's end. Below your plan's minimum, or once billing is set to end, nothing changes and
nothing is said.

If the trial ends without billing, your booking pages stop taking new bookings. Bookings you already
have stay, and their emails still go out. Add billing and the pages open again at once. The page also
says when your organization's data will be deleted if you don't; you get an email before that happens.

## Payments

Event types can ask bookers to pay before their booking is confirmed (see
[Payment](./event-types.md#payment)). The money goes to one Stripe account for the whole server.
Administrators set it up under **Settings > Payments** (`/settings/payments`); other people don't
see this tab.

1. In the Stripe Dashboard, add a webhook endpoint. **Settings > Payments** shows its **Endpoint
   URL** (`{your MeetPad address}/api/payments/stripe/webhook/{organization}`, with **Copy**) and the **Events to
   select**: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed`, `checkout.session.expired` and `charge.refunded`.
   Stripe then shows the endpoint's signing secret (`whsec_…`).
   [Self-hosting](../03-architecture/self-hosting.md#taking-payments) has the details.
2. Click **Connect Stripe**, enter the **Secret key** (`sk_…`, from Developers > API keys in the
   Stripe Dashboard, or a restricted key `rk_…`) and the **Webhook signing secret** (`whsec_…`),
   and click **Save**.

The page then shows Stripe as **Connected**, in **Test mode** or **Live**, with only the last
characters of each key: MeetPad stores them encrypted and never shows them again. **Change keys**
replaces them; **Disconnect** removes them. Bookings already paid keep their payments, but paid
event types can't be booked until Stripe is connected again.

Start with **test mode** keys: bookers then pay with Stripe's test cards (such as
`4242 4242 4242 4242`) and no real money moves. When you switch to live keys, create the webhook
endpoint again in live mode, since it has its own signing secret.

If the server's operator set the keys in the environment (`STRIPE_SECRET_KEY` and
`STRIPE_WEBHOOK_SECRET`), the page says they are set in the server environment; they are changed
there, followed by a restart.

How long an unpaid booking holds its time (15 minutes by default) is set by the operator with
`PAYMENT_HOLD_MINUTES`.

### Payments to review

When Stripe charges something other than the price (another amount or currency, for example after
a price or a coupon was changed in Stripe), the booking is still confirmed and the payment records
what was actually charged; refunds are based on that. **Settings > Payments** then shows a **To
review** section above **Stripe**, one entry per payment: the booking (its title, host and time,
with **Open booking**, which opens it beside your bookings, also when someone else hosts it: its details and payment, without the host's actions) or **Booking deleted**, what was charged and
the price (**Charged €45.00, the price was €50.00.**), and the Stripe payment ID (`pi_…`) to look
up in the Stripe Dashboard. When you have checked it, click **Mark as checked**; the booking's
host can do the same from the booking. The section is not shown while nothing needs a check.

The audit log records each such payment as the system, **Payment charged at another amount than
the price** (`payment.amount_mismatch`, with `amount` and `currency` as charged, `expectedAmount`
and `expectedCurrency` as the price, and the Stripe IDs; `kept=true` when Stripe reported an amount
that can't be recorded, so the payment keeps the price), and each check as **Payment marked as
checked** (`payment.reviewed`, by the person who clicked, `as=host` or `as=admin`). The REST API's
`payment` object carries `expectedAmount`, `expectedCurrency` and `reviewedAt`.

### Payments the server could not settle

MeetPad closes checkouts and sends refunds in the background, and tries again when Stripe can't be
reached. When it gives up, the audit log records it as the system, under **All payment events**:

- **Checkout could not be closed** (`payment.checkout_close_failed`), after about 45 minutes of
  attempts. Typically payments were switched off (no keys) while a booker had a checkout open, for
  example when a host's account was deleted. The checkout stays payable until Stripe ends it (at
  most 24 hours after it opened); a payment made in that time is refunded in full once Stripe can
  reach the server with its keys connected again, and the booker is emailed.
- **Refund could not be sent** (`payment.refund_failed`), after about 13 hours of attempts.

**Details** says why (`reason=payments_off`: no keys; `payments_unreadable`: the saved keys can't be
decrypted; `provider_error`: Stripe refused or could not be reached) and carries the amount, the
currency, the booking's ID while it still exists, the checkout (`checkout=cs_…`) or the payment
(`paymentIntent=pi_…`, with `refunded`, what should go back, and `sent`, what Stripe has refunded).
Look the ID up in the Stripe Dashboard: expire the checkout, or refund the payment there. A refund
made in Stripe shows on the booking within moments.
