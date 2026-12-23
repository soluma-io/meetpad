/**
 * The Bookings page's team view: which teams its Team filter offers, and which actions a booking's
 * sheet offers to whoever is looking at it. Pure, so the page and the sheet share one rule.
 */

/** A team in the Team filter. `allHosts`: the person runs it, so choosing it lists every host's bookings. */
export type TeamFilterOption = { id: string; name: string; allHosts: boolean };

/**
 * The Team filter's teams: the teams the person is in (all hosts for the ones they manage) and, for an
 * admin, every team (all hosts for each). `everyTeam` is null for anyone but an admin.
 */
export function teamFilterOptions(
  mine: readonly { id: string; name: string; isManager: boolean }[],
  everyTeam: readonly { id: string; name: string }[] | null,
): TeamFilterOption[] {
  const options = everyTeam
    ? everyTeam.map((t) => ({ id: t.id, name: t.name, allHosts: true }))
    : mine.map((t) => ({ id: t.id, name: t.name, allHosts: t.isManager }));
  return options.toSorted((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export type SheetTab = "upcoming" | "unconfirmed" | "past" | "cancelled";

export type SheetBooking = {
  status: string;
  endAt: Date;
  canRequestReschedule: boolean;
  /** The booking has an invitee to email. */
  hasInvitee: boolean;
};

export type SheetViewer = {
  tab: SheetTab;
  now: number;
  /** The viewer is a host of the booking (always so outside a team view). */
  isHost: boolean;
  /** The team view of a team the viewer runs (an admin, or the team's manager). */
  runsTeam: boolean;
  /** The team view says this booking may move to another host (round robin, not started). */
  canReassign: boolean;
  /** The organization takes no new bookings (its trial or plan is over), so the server asks no booker for a new time. */
  paused?: boolean;
};

export type SheetActions = {
  accept: boolean;
  decline: boolean;
  /** `paused`: shown but off, until the organization takes bookings again. */
  reschedule: boolean | "paused";
  join: boolean;
  /** Whose right cancels it: a host's own, or the team's (an admin or manager), or none. */
  cancel: "host" | "team" | null;
  noShow: "host" | "team" | null;
  reassign: boolean;
};

/**
 * What the sheet offers, only what the server allows the viewer: deciding a request, asking for a new time
 * and joining the call stay with the booking's hosts; cancelling, no-show marks and reassigning are open to
 * whoever runs the team as well. A booking still awaiting payment can only be cancelled.
 */
export function sheetActions(b: SheetBooking, viewer: SheetViewer): SheetActions {
  const { tab, now, isHost, runsTeam } = viewer;
  const live = b.endAt.getTime() > now;
  const decidable = isHost && b.status === "pending" && live && (tab === "upcoming" || tab === "unconfirmed");
  const upcomingAccepted = tab === "upcoming" && b.status === "accepted";
  // Still awaiting payment (PAY-003): it holds the time but is confirmed to no one, so it can only be cancelled.
  const unpaid = b.status === "awaiting_payment";
  // The team's right covers the viewer's own bookings too, and its cancel returns to the team's list.
  const whose = runsTeam ? "team" : isHost ? "host" : null;
  const movable = isHost && upcomingAccepted && b.canRequestReschedule && b.hasInvitee;
  return {
    accept: decidable,
    decline: decidable,
    reschedule: movable && viewer.paused ? "paused" : movable,
    join: isHost && b.status === "accepted" && live,
    cancel: upcomingAccepted || (tab === "upcoming" && unpaid && live) ? whose : null,
    noShow: tab === "past" && b.status === "accepted" ? whose : null,
    reassign: runsTeam && viewer.canReassign && !unpaid && (tab === "upcoming" || tab === "unconfirmed"),
  };
}
