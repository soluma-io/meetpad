# ADR-0010: Out of office entries and public holidays

Out-of-office entries are stored as instants, public holidays are computed at read time, and
forwarding is advisory.

Last updated: 2026-12-04

- **Status:** Accepted
- **Date:** 2026-12-04
- **Related:** AVL-009, AVL-010, [ADR-0002](./0002-postgres-drizzle.md)

## Context

The availability engine already excludes `ooo` intervals, but the data loader passed an empty list.
People need to mark days away, team admins need to do so for a member, and round robin must skip
hosts who are away. Public holidays behave like days away but come from a country calendar, not
from something the person typed. A person who is away may also want bookers pointed to a
colleague.

## Decision

1. **Entries are stored as instants.** An entry is entered as inclusive local dates in the
   person's profile time zone and saved as `[startDate 00:00, endDate+1 00:00)` converted with
   `wallToUtc`. The engine only deals in instants, so the loader needs no time zone logic, and a
   daylight-saving weekend covers whole local days (a 49-hour entry across the fall-back).
   Later changes of the person's time zone do not move saved entries.
2. **Holidays are computed at read time in the loader**, in the user's own time zone, by the same
   rule as entries (Task 13). Nothing is stored per holiday; the user's country and the dates they
   still work live in `holiday_setting`. This keeps year rollover free and lets a holiday list
   fix reach everyone at once.
3. **Forwarding is advisory.** An active entry may name a teammate. The booking page shows a
   notice and a link to that person's page. A personal link is never silently re-targeted, because
   the booker chose that person and the event type may not exist for the colleague.

Authorization: a person manages their own entries, and a team admin or owner manages those of any
member of a shared team. Strangers get `NOT_FOUND`, members of the same team without admin rights
`FORBIDDEN`. The forward target must share a team with the subject (the rule for group links)
and must not be the subject. Overlapping entries for one person are refused. Every write clears
the in-process display cache so the next slot request sees it.

## Consequences

### Positive

- Round robin, collective and personal targets all honour entries through the one per-host
  loader; no assignment code changed.
- Entries are plain intervals, trivial to index and query.

### Negative

- Changing the profile time zone leaves existing entries at their original instants.
- Overlap checks are read-then-write inside a transaction without a database constraint, so two
  concurrent saves for one person could both pass.

### Follow-ups

- Forwarding lookup and server actions (Task 12), holidays (Task 13), UI (Task 15).

## Alternatives considered

| Option | Pros | Cons | Why not chosen |
|---|---|---|---|
| Store local dates and the zone | Follows later zone changes | Every reader must convert; SQL cannot overlap-check | Instants keep the engine and queries simple |
| Materialise holidays as entries | One code path | Yearly job, stale after list fixes, clutters the entry list | Read-time computation is cheaper and always current |
| Forward automatically | Bookers never hit a dead end | Surprising re-targeting; event type may not exist for the colleague | A notice with a link keeps the booker in control |

## References

- `features/out-of-office/server/service.ts`, `features/bookings/server/host-data.ts`

## Holiday data

Holiday dates come from the npm package `date-holidays`, which computes a country's public
holidays (including moving ones such as Easter) from its rule set. MeetPad depends on it
unmodified and copies nothing from it. The package is licensed `(ISC AND CC-BY-SA-4.0)`: the code
is ISC, and the bundled rule data is CC BY-SA 4.0. ISC is compatible with AGPL-3.0. CC BY-SA 4.0
is not in the plain permissive list, but it is one-way compatible with GPLv3 (and so with
AGPL-3.0 through its section 13), and the data stays a separate, attributed work inside the
dependency, so the combination is permitted. If that reading is ever challenged, the fallback is
per-country data of our own under `features/out-of-office/data/`; only `holidays.ts` would change.

Only holidays of type `public` count, in English names. The country list offered to users is the
package's own list.
