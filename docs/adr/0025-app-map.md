# ADR-0025: One place per object, three homes for configuration

The signed-in app has one list for each kind of object, scoped by views, and three places where
things are configured: a person's account, a team's page and the organization's settings. What a
role cannot open is not drawn and is refused by address; what it can see but not change is drawn
off with its reason. The full map is in [app-map.md](../04-development/app-map.md).

Last updated: 2026-12-23

- **Status:** Accepted
- **Date:** 2026-12-23
- **Deciders:** MeetPad maintainers
- **Related:** [ADR-0019](./0019-organization-model.md), [ADR-0022](./0022-impersonation.md),
  [ADR-0023](./0023-many-organizations-in-one-server.md),
  [the app shell](../04-development/ui-shell.md), [the app's map](../04-development/app-map.md)

## Context

The app grew place by place. By 0.40 the same question had different answers in different corners:

- Things that decide when a person can be booked sat in two sidebar places (Availability and
  Calendars), and two more (time off, booking limits) had no screen at all.
- A team's page had eight tabs, two pairs of which answered the same question.
- The Settings nav put Help between a member's and an administrator's sections and started the
  organization's group with Integrations.
- A control a person could not use was sometimes drawn and then refused: a setting fixed by the
  operator, a managed event type's locked field, account controls while an administrator is signed
  in as a member.
- There was no way to go somewhere by typing its name.

There are six layers that decide what a person sees: the operator, administrators, team managers,
members, an administrator signed in as a member, and the organization's state. The server enforces
each of them; the screens did not always say what the server would do.

## Decision

We will arrange the app by the rules in [app-map.md](../04-development/app-map.md):

1. One object, one place; levels are views and filters inside it.
2. Three levels, one configuration home each: Settings > Your account, a team's page, Settings >
   Organization.
3. Daily work in the sidebar, configuration in Settings or on the object's page.
4. No right, no row. A control that is visible but not changeable is off, with its reason.
5. What the organization's plan leaves out is shown, locked.
6. One map feeds the sidebar, the Settings nav, the command menu, the layout checks and the access
   tests.

Concretely: Calendars becomes a view of Availability, beside new Time off and Limits views; a
team's tabs go from eight to six; the Settings nav is reordered with Help at its foot; a command
menu opens with ⌘K or Ctrl K; and the cases of "drawn, then refused" become "off, with its reason".

Twenty's structure was the guide for principles 1, 3, 4, 5 and the command menu. We depart from it
where a scheduling product differs: connected calendars are part of Availability and not of
Settings, and there are no favourites or custom views.

No role gains access by this decision. Every guard stays where it is; only what is drawn changes.

## Consequences

### Positive

- A person finds everything about when they can be booked in one place.
- A role sees only rows it can open, and learns why a visible control is off.
- A new page is added to one list and appears in the nav, the command menu and the tests together.

### Negative

- Calendars is one click further from the sidebar. The count to reconnect moves to Availability's
  row, Home still links straight to it, and the command menu finds it by name.
- Old addresses need redirects for as long as old emails and bookmarks exist.

### Follow-ups

- A member still has no place that shows the teams they are in. Giving them one means showing them
  a team's members, which they cannot see today; that waits for a decision.
- Features the server has without a screen keep the home the map names for them.

## Alternatives considered

- **Everything personal under Settings**, as Twenty does. Rejected: availability is daily work here.
- **A sidebar section per level** (personal, each team, organization). Rejected: several homes per
  object, and a sidebar that grows with every team.
