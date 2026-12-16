# ADR-0011: Round-robin distribution

Round robin picks among free hosts by a deterministic ordering over load, priority and recency, with no randomness.

Last updated: 2026-12-05

- **Status:** Accepted
- **Date:** 2026-12-05
- **Related:** TEAM-005, TEAM-006, TEAM-015, [ADR-0002](./0002-postgres-drizzle.md)

## Context

Round robin used one rule: lowest weighted load, then priority, then fewest bookings, then user id. Teams
want a second ordering that puts priority first, a way to turn weights off, protection for a host who
joins part-way through a counting period, and a limit on how far ahead of the others one host may get.
The pick must stay explainable: every booking stores a one-sentence reason.

## Decision

1. **Two orderings.** `weighted_load` orders by load, then priority (higher first), then least recently
   booked. `priority_first` orders by priority, then load, then least recently booked.
2. **Defaults match today.** Weights on and `weighted_load` pick as before, except that the third key is
   now the least recent booking instead of the lowest count; the old function stays as
   `selectRoundRobinHostLegacy` until every caller has moved.
3. **Load.** With weights on, load is bookings divided by weight. With weights off, load is the raw
   booking count and weights are ignored.
4. **New-host credit.** A host added after the counting period started is credited
   `round(total x weight / sumWeights)` bookings. The credit counts for load only, so the newcomer is
   not flooded with work while the others catch up.
5. **Maximum lead.** `withinMaxLead` keeps the hosts whose load is at most the given number of bookings
   above the lowest candidate. Weighted load is expressed in bookings at the default weight (100) so the
   limit means the same thing with and without weights.
6. **Deterministic final tiebreak.** The last keys are least recently booked (never booked counts as
   oldest), then user id. Cal.com picks at random here; MeetPad does not.

7. **Counting.** A host's load is the number of their `booking_host` rows on active bookings of the event
   type in the counting period, not `booking.organizerId`: with host groups only one pick per booking is
   the organizer, so counting organizers would leave the other groups' hosts at zero. Without groups the
   two counts are equal. The period is the rolling window, or the current day, week or month; it is
   measured on the booking's start or creation time and may leave out host no-shows.
8. **Period time zone.** Day, week and month periods start at local midnight in the time zone of the
   event type owner's profile: the user who created the type, or who inherited it. That choice is
   stable, needs no new setting, and a team of 5 to 50 rarely spans many time zones. A team time-zone
   setting can come later.

## Why no randomness

A random pick cannot be reproduced, so the stored reason could not be checked and a test could not
assert on it. The same inputs must give the same host on every instance and in every retry. Over many
bookings the recency key already spreads equal hosts evenly, so randomness adds no fairness. The
function is pure and takes its candidates in any order: the result does not depend on input order.

## Consequences

- Counting lives in `features/bookings/server/rr-counts.ts`; `lib/availability/round-robin.ts` only orders candidates.
- Hosts with equal keys alternate by recency, so a tie is not always resolved to the same user id.
