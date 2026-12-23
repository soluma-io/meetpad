# The app shell

Every signed-in page of MeetPad sits in one shell and follows the same four rules. Pages do not
choose their own chrome: the shell and two components (`PageFrame`, `PageHeader`) draw it, and
`tests/e2e/layout-rules.spec.ts` fails when a page breaks a rule.

```
┌──────────────┬───────────────────────────────────────────────────────────┐
│ Panel head   │ [≡] [icon] Place / level / level        [+ Primary] [⋮]  │  top bar, 48 px
│              ├───────────────────────────────────────────────────────────┤
│ nav          │ Tab  Tab  Tab                                   (end)    │  tab row, 40 px (optional)
│ (app,        ├───────────────────────────────────────────────────────────┤
│  Settings or │ ↕16                                                      │
│  the editor) │                                                           │
│              │ ↔16 content: list = full width │ form = ≤ 760 px  ↔16   │
│              │                                                           │
│ foot         │ [ note …          Cancel  Save ]                         │  save footer (forms)
└──────────────┴───────────────────────────────────────────────────────────┘
   256 px (64 px rail 1024–1279, drawer below 1024)
```

## 1. One app shell

`app/(dashboard)/layout.tsx` draws the shell once: the sidebar (`Panel`) on the left and the main
view (`[data-shell=main]`) beside it. From 1280 px the sidebar is 256 px wide; from 1024 to 1279 px
it is a 64 px rail of icons; below 1024 px it is a drawer opened from the top bar's menu button.
There is exactly one nav column on screen at any width. No page draws a second one.

## 2. Settings and the event type editor swap the sidebar

Inside `/settings` the sidebar *becomes* the Settings nav (`PanelBody` in
`features/dashboard/components/app-nav.tsx`): its first row is **Back to MeetPad** (to Home), then
**Go to…** (section 9), then the Settings sections in their groups (Your account; Organization for an
admin), and **Help** pinned at the foot. The groups, their order and the foot come from
`features/settings/sections.ts` (`settingsGroups`, `SETTINGS_FOOT`). The app nav and its Settings foot
are not drawn. Leaving Settings brings the app nav back. On a phone the drawer shows
the same Settings nav. Nothing in the page itself lists the Settings sections.

Which nav is shown follows the address (`inSettings`), so a link into Settings from anywhere swaps
it without the page doing anything.

The **event type editor** takes the sidebar over the same way, at each of its section addresses
(`/event-types/<id>/<section>`, `/teams/<team>/event-types/<id>/<section>`): **Back to Event types**
(or back to the team) in the panel head, a search over the sections, the sections in their groups
(Setup; Booking experience; Policies; Automation), and **Help** at the foot. It is the `@nav`
parallel route slot of `app/(dashboard)/layout.tsx`, drawn by `PanelBody` only on an editor address
(`isEditorPath`), because a soft navigation keeps a slot's last page. A section holding an error
after a save gets a red dot. The sections, their groups and the redirects from the old `?section=`
links are in `features/event-types/editor/sections.ts`.

## 3. One content width system

Every page is wrapped in `PageFrame` (`components/shell/page-frame.tsx`) and names its kind:

| Kind   | For                                                        | Width                         | Gap between blocks |
| ------ | ---------------------------------------------------------- | ----------------------------- | ------------------ |
| `list` | tables, lists, calendars, the dashboard, log views         | the main view less 16 px each side | 16 px         |
| `form` | configuration and editors (settings, a schedule, a routing form) | one column, at most 760 px | 32 px              |
| `editor` | the event type editor (`EditorFrame`)                    | a 600 px settings column, the live preview beside it | 32 px |

Both kinds start **16 px in from the main view's left edge** at every width, and 16 px under the bars;
neither is ever centred, so the left edge does not move when going from a list to one of its items.
A page with tabs whose views differ (a team: lists, and its Settings tab: a form; a routing form:
questions as a form, responses as a list) picks the kind per view.

Which kind: a view is a `list` when it is the place's own list of records (Bookings, Event types,
Teams…) or a view you search or filter (Users, the audit log, Webhooks). Any other view made of
sections is a `form`, even when a section holds a short table of records added one at a time beside
its description (Settings > Access, a member's Integrations): its tables stay inside the 760 px
column. Nothing in the content runs past its right edge. Tabs that are each one of the place's
lists keep one kind, so switching tabs never moves the content's edge: an admin's Integrations
(Webhooks, Apps, Calendars, each a list of records whose rows open them) is a `list` on every tab.

The `editor` kind (`features/event-types/editor/editor-frame.tsx`) is a settings column of 600 px
with its save footer at its own foot, and the live preview filling the rest, sticky under the top
bar: the booking page, the filled-in form (Booking form) or the confirmation page (Confirmation;
Reschedule & cancel). From 1120 px of main view both show; below that a **Settings | Preview** tab
row shows one at a time, and the settings column is a form's width. The preview is never squeezed.
The split is measured with a `ResizeObserver`, not a container query: a container would become the
containing block of the shell's fixed sheets.

Tab rows (`ViewRow`, `ConfigTabs`, `SectionNav`) are full-width 40 px rows under the top bar with
8 px padding; the first tab's word lines up with the content's edge at 16 px. A form's save footer
(`SaveFooter`) is pinned to the bottom of the main view, full width, on a solid ground (nothing shows
through it). On a phone a tab row that does not fit scrolls sideways, and its last 24 px fade out, so a
tab running past the edge reads as more to scroll rather than as cut.

**The bars reach as far as the content.** A tab row's border and the save footer's border span the
main view, but what they hold ends on the content's right edge: the 16 px gutter on a list page, the
760 px column's edge on a form page. So a tab row's end slot (a note, a filter button) and the save
footer's Save sit right above or below the column they belong to, never across the screen from it.
`PageFrame` sets `--content-max` and `--row-max` per kind; `SaveFooter` and `ViewRow` read them.

**The save footer is the same on every editor:** a note on the left (unsaved changes, an error),
then **Cancel** and **Save**, both buttons of the same height (Cancel outline, Save primary with its
⌘↵ / Ctrl↵ hint), then the
page's ⋮ when it has one. Cancel is always there and goes where the top bar's back arrow goes: the
list the item belongs to. An editor saves only from its footer: a part of it with its own form
(a team event type's hosts) is saved by the footer's Save, never by a second button of its own.
An item's own page that is a form (a team's Settings tab, an installed app) saves the same way, with
`useSaveForm` and `FormSaveFooter`: Save is live while there are changes, the note says "Unsaved
changes · Discard", a refused save, or "Saved.". The sections of Settings (Profile, General…) and
Availability > Time off and Limits save each field as it changes instead (`useAutosave`) and have no
footer. A field you type in keeps a refused value beside its error; a switch or a pick has no typed
text to keep, so it goes back to what is saved (`refused: "putBack"`) with the reason at its section.

**Leaving unsaved changes asks first.** Every `SaveFooter` is told whether its page holds changes
(`dirty`, required; `null` for a form that holds the page itself with `useLeaveGuard`, the routing form
builder). While it does, every way off the page asks "Leave without saving?" (Stay, focused, or
Leave without saving): a link anywhere (the sidebar, a crumb, a tab, Cancel), the command menu, and the
browser's Back and Forward; closing or reloading the tab gets the browser's own question. One
`LeaveGuard` in the signed-in layout asks (`components/shell/leave-guard.tsx`, rules in
`lib/leave-guard.ts`). What keeps the page never asks: the same address with another sheet or anchor
(same path and `tab`), and what the page names as keeping its changes (the event type editor's
sections, a routing form's Questions and Rules). A new item counts as changed only once something
differs from the empty form. A link that opens elsewhere (a new tab, a download, /api/) never asks.

**A sheet's footer** (`ShellSheet`) is the save footer's twin: Cancel (back to the page under the
sheet, the height of the action), the sheet's action, then its ⋮. A sheet that edits nothing (a
booking, the embed code) passes `footer.dismiss: "close"` and that button says **Close**: there is
nothing to cancel, and on a booking a bare "Cancel" reads as cancelling the booking.

## 4. One header pattern

`PageHeader` (`components/page-header.tsx`) is the top bar of every page (layout standard B):

- **Left:** the menu button (below 1024 px), the **icon and name of the sidebar row the page lights
  up** (inside Settings, the Settings section), then the levels below it as `/ level`. The icon and
  name come from the address (`placeAt` in `features/dashboard/nav.ts`), so they always match the
  sidebar and no page can leave them out. On a page below its place the place's name links back to
  its list (`placeHref` when the list is a tab). The title is 15 px semibold; levels are 15 px.
- **Right:** the page's actions: the one primary action (`PrimaryAction`, "+ Object") first, then
  the ⋮ menu (`TopBarMenu`) last. Save is never in the top bar; it is in the save footer.
- **Phone (below 600 px):** the levels fold into a back arrow to the last level that is a page, and
  the title is the page's own level (the item: "Working hours", not "Availability"), so a nested page
  never loses its name; the place's name stays the heading's text for assistive technology and the
  back arrow names it ("Back to Availability"). Bar buttons show only their icons.

There is no list pane beside a page: an item opens as its own page (with levels in the top bar) or
in the side sheet. Configuration pages keep their own content look (`ConfigSection`, fields, the
danger zone) inside the `form` column.

**Section add buttons.** A page that holds several kinds of record (Settings > Access: single
sign-on providers and the blocklist; Settings > Integrations: webhooks, apps and delegations) has no
primary action for them in the top bar. Each `ConfigSection` that lists records instead gets its own
add button, `SectionAdd` ("+ Add provider"), passed as the section's `action`: it sits at the end of
the section heading's line, never at the section's foot or in its search row. The top bar keeps the
page's one primary action, when the page has one record kind of its own (Settings > Users:
"+ Invite").

## 5. Rows and filters on a phone

Below 600 px every row of a kind is drawn the same way, whatever the length of its words:

- **A row with an action** (Home's "Needs you") puts the action **under** its text, from the text's
  left edge; from 600 px the action sits beside the text at the row's end. It never depends on
  whether both happen to fit.
- **A row's meta line** (a routing form question's type, Required and ⋮) is one line under the row's
  fields, each part centred on it, the ⋮ at the end.
- **A list's columns fold into one muted line** under the row's name below 60rem, so a figure that had
  its column's heading says what it counts there ("3 this week", never a bare "3"); the row's switch
  (or its state as a word, "On") sits on the name's line, before the ⋮.
- **A row with a name and a ⋮** (a routing form's rule) keeps the ⋮ on the name's line, at the
  row's end; what the row holds (conditions, the route) stacks under them at full width.
- **A filter row** fills the width: each filter full width, a pair (From and To) half each.
- **A number or a time in a table is never cut**: it wraps under its date instead of ending in "…".
- **A column of words is never squeezed** to a word a line: on a phone it folds under the row's
  main cell (the troubleshooter's "Because of" goes under the status).
- **A row of tabs that scrolls shows that it hides more.** Each edge that hides tabs fades into the
  background under a chevron (`ScrollMore`, built into `ViewRow` and `ConfigTabs`; `ScrollRow` for a
  row of tabs elsewhere, such as a sheet's). The chevron is for the eye and the hand: the keyboard
  reaches every tab in order and a screen reader reads every tab.
- **A grid wider than a phone scrolls in a box of its own, the page does not.** The members'
  availability is the one such grid: its box is marked `data-scroll-box` and scrolls sideways, and the
  grid inside is wide enough that no day or name is cut. The layout rules measure the box instead of
  the grid only while the box really scrolls.
- **An address or a username stays whole.** An email, a username or a path never breaks inside: it
  is cut with "…" (`truncate`) and its full text is its `title`; two of them on one line (an email
  and a username) wrap between them.
- **A switch in the top bar shows its name** at every width (the editor's Hidden).
- **Every row of a list has the same ⋮ cell.** A row whose person may do less (a host of a team
  event type who doesn't run the team) gets a ⋮ with what they may do (Copy link, Preview page),
  never an empty cell.

## 6. Signed-out pages

The pages a booker or a visitor sees (the landing page, sign-in, sign-up, forgot password, a profile,
a booking page, a routing form, a booking's own page) have no shell: one card on the muted ground,
centred across from 600 px and starting at the top, 48 px under the window's edge (40 px on a booking
page, with its way back), like the signed-in page's content: never centred down the page. **On a phone the card is the page**: full width, square, without side borders,
reaching down to the footer; what is outside the card (the logo, a notice, the way back) stays on the
ground above it with the 16 px gutter. A booking page keeps its way back to the host's or team's page
("‹ Alex Kim") at every width.

## 7. Fields and controls

- **One field look.** Every field — text, number, textarea, a select, a searchable list (a time zone,
  a person), a date — has the text field's 1 px `border-input` border, `rounded-lg` corners and the
  page's background, and a foreground border while focused (the one ring: no outline around it as
  well). No field is filled; a read-only value
  (muted fill, muted text) is the one other kind. A field that opens a list ends with the one
  chevron, ⌄ (`FieldChevron`), never ⇕. Build fields from `Input`, `Textarea`, `SelectTrigger`,
  `Combobox` and `DatePicker` (the last two take `FIELD_TRIGGER_CLASS` from `select.tsx`); a page
  sets a field's height and width, never its border, corners or fill. A field with a prefix (an
  address before the slug) is an `InputGroup` with the prefix as its addon; the group carries the
  look. Filter chips (dashed, in a filter row, `data-chip`) are not fields.
- **One field label.** A field's label on a signed-in page is small and grey above its field
  (`FIELD_LABEL_CLASS` in `components/form-field.tsx`: `ConfigField`, `FormField` and a hand-made
  label use it), in a settings form, a sheet, a dialog and an editor's list item alike. The event
  type editor's row title (the setting's name beside its control, `data-row-label`) is a heading of
  its row, not a field label. Signed-out pages keep the booker's card look (`FormField tone="public"`).
- **Switch or checkbox.** A **switch** turns one setting on or off — of the event type ("Requires
  confirmation"), of an item in a list (a question's Required, a host's Fixed) or of a date ("Unavailable
  all day"). A **checkbox** picks items from a list or a set (more durations, the hosts, the members
  assigned, the settings locked, the days to copy to, an app's scopes): its list carries
  `data-pick-list`. A booker answering a yes/no question gets a checkbox too. In the event type
  editor a setting is `SettingSwitch` (the switch, its label, the hint under the label).
- **A field fills its column.** In the event type editor and in a settings form a select or a list
  field is as wide as the column; on an add line (Locations) the select takes the line up to its Add
  button, which ends on the column's edge. Only a number keeps a short field (`w-40`), and a unit
  select beside it (minutes / hours / days) its own short width.
- **A hint sits under its label.** In the editor a row's hint is under the row's name, and a
  switch's under the switch's label; a setting that only applies when another is on (confirming
  only close to the start, the list of email domains) is a row of its own, never a field with its
  hint under the input. An item of a list in a row (a question, a location) stacks its own fields
  like a settings form: label, field, hint.
- **An empty value is the empty mark.** A table cell, or a value in a row, with nothing in it shows
  "—" (`EmptyMark`, read as "None"); `ConfigCell` draws it for an empty cell. A cell is never blank.
- **Code in a hint stays whole.** A URL parameter in a hint (`?layout=week`) is `<code>` that does not
  wrap, so no line starts or ends with a lone "?".
- **A section's add button** ("+ Add an override", `SectionAdd` or the same outline button when it
  opens a picker, `data-section-add`) sits at the end of the section heading's line.
- **A section's heading sits at the same height on every section**, with or without an add button
  at the end of its line: the button overhangs the heading's line rather than making it taller.
- **A managed copy** draws the settings its team's template locks off, with one reason line on the
  section that holds them (section 8). A section with nothing locked has the notice that its settings
  are the member's own.

## 8. Off, with its reason

What a person may see but not change is drawn **off, with one line that says why and who can change
it**; what they may not see is not on the page at all. The page never decides access: the server
refuses the same change, and a control is drawn off only where it does.

- A setting bound to a form (`components/config-fields.tsx`) takes `locked`, the reason: the control is
  disabled, shows the value in force and never saves, and `LockedReason` (`components/locked-reason.tsx`:
  a small lock and the line, 12 px grey) stands in the hint's place.
- A whole form that is off for one reason says it once, at its top, and each field points to it with
  `lockedBy` (the reason's `id`); the fields keep their hints.
- Any other control (a button) is `disabled` with `data-locked` and an `aria-describedby` naming the
  `LockedReason` under it, so a screen reader hears the reason with the control.
- The reason names a person or a role that can change it ("Only an administrator can…"), or says what
  has to happen first. It is in both languages.

## 9. The command menu

**⌘K** (**Ctrl K** off Apple devices) opens a dialog with every place the person can go and everything
they can make: the places, the "+" actions, the teams they run, their Settings sections and Help.
**Go to…** opens it too: the first row of the app's nav and of the Settings nav (the event type
editor's nav has its own search instead).

- The list is built on the server by `buildCommands` (`features/dashboard/commands.ts`) from what the
  sidebar already got for this person, so a new place or section is in it without more work, and the
  menu itself (`components/shell/command-menu.tsx`) knows nothing about roles. A new "+" action goes into
  its `CREATE` list, with the address its button uses.
- The key works while typing in a field and beside an open side panel, and does nothing over another open
  dialog or menu. The same key, or Esc, closes only the menu, and focus goes back to where it was.
- **Go to…** is a button (`data-shell="command-button"`), not a place: it is never lit. In the 64 px rail
  only its glyph shows. From the drawer it closes the drawer first.
- On a phone the menu is as wide as the screen, less 8 px on each side, and its rows are 44 px.

## Writing a page

```tsx
<PageFrame
  kind="form"
  header={<PageHeader crumbs={[{ label: schedule.name }]} actions={<TopBarMenu … />} />}
  tabs={<SectionNav … />}        // optional
  footer={<SaveFooter … />}      // forms that save
  sheet={open && <ShellSheet … />}
>
  …
</PageFrame>
```

Settings pages use `SettingsFrame`, which is `PageFrame` with the header filled in (`kind` defaults
to `form`).

## Checking it

- `tests/e2e/layout-rules.spec.ts` opens every signed-in page of `tests/e2e/routes.ts` at 1440 and
  390 px and asserts one nav column (the Settings nav inside Settings, the editor's in the editor, in
  the drawer on a phone), the content's left edge and width for its kind (and the editor's preview
  beside it or behind its tab), a 48 px top bar flush with the main view, the icon and
  title of the lit sidebar row, and the actions at the right end with the primary action first.
  It also asserts that nothing runs past the content's right edge, that a tab row's end slot and the
  save footer's buttons end on it, that every save footer has Cancel the height of Save and is the
  page's only Save, that no number or time in a table is cut, nor a cell that wraps its value (`data-wrap`),
  that a table row has no more cells than its grid has columns (none drops to a blank second line), and
  that a read-only value is shown whole; on a phone, that a nested page names itself in the top bar, that the bar's
  primary action is its icon alone, that
  row actions sit under their text, that meta lines are one line, that a row's ⋮ stays on its first line and that filters are full or half
  width. On every page it checks one field look, no ⇕ chevron and no checkbox outside a
  `data-pick-list`; in the event type editor that select fields reach the column's edge and the
  section's heading sits where every section's does and no hint sits under a field. On every page it
  also checks that no table cell under a named column is blank, that a select's hint does not talk
  about leaving it empty, that short code stays on one line, that every picture loads, that a count
  without its column's heading says what it counts (`data-week`, `data-count`), that a section's add button
  is on its heading's line and keeps off its description, that a focused field draws no outline beside its
  border and that a sheet's footer has Cancel the height of its action and its buttons 6 px or more off the
  bar's edges (every sheet route at 390 too), and that a control that is off (`data-locked`) is disabled and described by a
  visible reason. Every signed-out page is checked for its one card (centred across, at
  the top and rounded from 600 px, the whole width and square on a phone) and booking pages for the
  way back to the host.
  A new page goes into `routes.ts` with its kind. Mark new parts with the hooks the checks read:
  `data-row-text`/`data-row-action`, `data-meta-line`, `data-row-menu`, `data-filter-row`, `data-public-card`,
  `data-public-back`, `data-pick-list`, `data-chip`, `data-locked`.
- `tests/e2e/access-map.spec.ts` walks the places and Settings sections as a member, a team manager, an
  administrator and signed out: what a role has opens and has its row, and what it does not have has no
  row, no command and an address that leads Home (docs/04-development/app-map.md, section 4). It reads the
  same lists the sidebar is built from.
- **Before every release**, take the contact sheets and look at every screen side by side:

  ```sh
  COMPARE_DIR=shots COMPARE_SET=all COMPARE_WIDTHS=390,1440 COMPARE_SCHEMES=light \
    npx playwright test tests/e2e/screens.spec.ts --project=chromium
  npx tsx scripts/screenshots/contact-sheet.ts shots sheets
  ```

  This writes one sheet per role (admin, manager, member, signed-out booker) with each screen at
  1440 and 390 px next to each other.
