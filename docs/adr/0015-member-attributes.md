# ADR-0015: Member attributes

Team admins define attributes (region, skill, seniority) and give each member values. Routing forms and managed event types use them to choose hosts.

Last updated: 2026-12-05

- **Status:** Accepted
- **Date:** 2026-12-05
- **Related:** [ADR-0011](./0011-round-robin-distribution.md), [ADR-0013](./0013-team-owned-schedules.md), [ADR-0002](./0002-postgres-drizzle.md)

## Context

Routing forms send a booker to an event type, but every host of that event type is a candidate. Teams want "the EMEA
support people" or "anyone senior" to take a routed booking, with some members weighted higher, and a managed event
type that is assigned to only part of the team. MeetPad has one flat team level and no organisation above it, so
attributes cannot belong to an organisation.

## Decision

1. **Attributes are team-owned rows.** `attribute` belongs to one team and has a type (`text`, `number`,
   `single_select`, `multi_select`). `attribute_option` holds the choices, unique per attribute ignoring case.
   `member_attribute` holds one member's value: either an option or a plain value, never both. Its composite foreign key
   to `membership (team_id, user_id)` removes a member's values when the member leaves the team.
2. **A route's host filter is evaluated once, at submit time, and stored on the response** (`routed_hosts`,
   `used_host_fallback`). A later attribute edit never changes where a past submission went, the same rule as
   `routing_form_response.trace`. The slots a booker sees and the host assigned therefore agree.
3. **Weights live on the member's value** (1 to 1000, the host weight range), so one member can weigh differently per
   value. A route opts in by naming its `weightAttributeId`.
4. **Virtual queues are the `queue_key`**: the route plus the weighted value. Round-robin counts for a routed booking
   see only bookings with the same key.
5. **Managed event types carry an `assigneeFilter`** (the same `AttributeFilter` shape) that selects which members get a
   child event type.
6. Whether a `single_select` attribute holds one option per member is a service rule, not a database constraint.

## Consequences

### Positive

- Attributes are indexed, renameable per option and cleaned up by cascades.
- Past routing decisions stay explainable after attributes change.

### Negative

- A routed response stores a copy of the chosen hosts, and a removed member can remain in an old response.
- The one-option rule for `single_select` needs service code and tests.

### Follow-ups

- The attribute service, matcher and CSV import (Task 54), routed host narrowing (Task 55), fallback and weights
  (Task 56), and managed assignee filters (Task 57).

## Alternatives considered

| Option | Pros | Cons | Why not chosen |
|---|---|---|---|
| Attributes as jsonb on `membership` | One row per member | Cannot be indexed or renamed per option | Filters would scan every member and a rename would rewrite JSON |
| Evaluate filters at booking time | Always current | Slots shown and host assigned disagree after an edit | A booker could see a slot nobody will take |

## References

- Cal.com help: routing with attributes, routing overview
