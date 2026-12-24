import { describe, expect, it } from "vitest";
import { type SheetBooking, type SheetViewer, bulkRights, sheetActions, sheetEdits, teamFilterOptions } from "./team-view";

describe("teamFilterOptions", () => {
  const mine = [
    { id: "t2", name: "Sales", isManager: false },
    { id: "t1", name: "Billing", isManager: true },
  ];

  it("offers a member their own teams, all hosts only where they manage", () => {
    expect(teamFilterOptions(mine, null)).toEqual([
      { id: "t1", name: "Billing", allHosts: true },
      { id: "t2", name: "Sales", allHosts: false },
    ]);
  });

  it("offers an admin every team, each with all hosts, whether they are in it or not", () => {
    const every = [
      { id: "t2", name: "Sales" },
      { id: "t3", name: "Accounts" },
      { id: "t1", name: "Billing" },
    ];
    expect(teamFilterOptions(mine, every)).toEqual([
      { id: "t3", name: "Accounts", allHosts: true },
      { id: "t1", name: "Billing", allHosts: true },
      { id: "t2", name: "Sales", allHosts: true },
    ]);
  });

  it("offers nothing to someone in no team", () => expect(teamFilterOptions([], null)).toEqual([]));
});

describe("sheetActions", () => {
  const NOW = Date.parse("2026-10-01T08:00:00Z");
  const later = new Date(NOW + 3_600_000);
  const earlier = new Date(NOW - 3_600_000);
  const booking = (patch: Partial<SheetBooking> = {}): SheetBooking => ({ status: "accepted", endAt: later, canRequestReschedule: true, hasInvitee: true, ...patch });
  const host: SheetViewer = { tab: "upcoming", now: NOW, isHost: true, runsTeam: false, canReassign: false };
  const manager: SheetViewer = { ...host, isHost: false, runsTeam: true, canReassign: true };

  it("gives a host today's actions and no reassign outside a team view", () => {
    expect(sheetActions(booking(), host)).toEqual({ accept: false, decline: false, reschedule: true, join: true, cancel: "host", noShow: null, reassign: false });
    expect(sheetActions(booking({ status: "pending" }), host)).toMatchObject({ accept: true, decline: true, cancel: null });
    expect(sheetActions(booking({ endAt: earlier }), { ...host, tab: "past" })).toMatchObject({ noShow: "host", cancel: null, join: false });
  });

  it("gives a manager of someone else's booking the team's cancel, no-show and reassign, never the host's own actions", () => {
    expect(sheetActions(booking(), manager)).toEqual({ accept: false, decline: false, reschedule: false, join: false, cancel: "team", noShow: null, reassign: true });
    expect(sheetActions(booking({ status: "pending" }), { ...manager, tab: "unconfirmed" })).toEqual({
      accept: false,
      decline: false,
      reschedule: false,
      join: false,
      cancel: null,
      noShow: null,
      reassign: true,
    });
    expect(sheetActions(booking({ endAt: earlier }), { ...manager, tab: "past", canReassign: false })).toMatchObject({ noShow: "team", reassign: false });
  });

  it("uses the team's right for a manager's own booking in the team view, keeping their host actions", () => {
    expect(sheetActions(booking(), { ...manager, isHost: true })).toMatchObject({ reschedule: true, join: true, cancel: "team", reassign: true });
  });

  it("offers reassign only where the list says the booking can move", () => {
    expect(sheetActions(booking(), { ...manager, canReassign: false }).reassign).toBe(false);
    expect(sheetActions(booking({ status: "cancelled" }), { ...manager, tab: "cancelled" })).toEqual({
      accept: false,
      decline: false,
      reschedule: false,
      join: false,
      cancel: null,
      noShow: null,
      reassign: false,
    });
  });

  it("offers only cancelling a booking that still awaits payment (PAY-003)", () => {
    const unpaid = booking({ status: "awaiting_payment" });
    const none = { accept: false, decline: false, reschedule: false, join: false, noShow: null, reassign: false };
    expect(sheetActions(unpaid, host)).toEqual({ ...none, cancel: "host" });
    // Not reassigned while unpaid, even where the list says the round robin could move.
    expect(sheetActions(unpaid, manager)).toEqual({ ...none, cancel: "team" });
    expect(sheetActions(unpaid, { ...manager, isHost: true })).toEqual({ ...none, cancel: "team" });
    expect(sheetActions(unpaid, { ...host, isHost: false })).toEqual({ ...none, cancel: null });
    // A hold that ran past its end is not cancelled from Past.
    expect(sheetActions(booking({ status: "awaiting_payment", endAt: earlier }), { ...host, tab: "past" })).toEqual({ ...none, cancel: null });
  });

  it("draws asking for a new time off for a host while the organization takes no bookings, and nothing else", () => {
    const paused = { ...host, paused: true };
    expect(sheetActions(booking(), paused)).toEqual({ ...sheetActions(booking(), host), reschedule: "paused" });
    expect(sheetActions(booking(), { ...paused, paused: false })).toEqual(sheetActions(booking(), host));
    // Not where it was never offered: someone else's booking, or one that can't be moved.
    expect(sheetActions(booking(), { ...manager, paused: true })).toEqual(sheetActions(booking(), manager));
    expect(sheetActions(booking({ canRequestReschedule: false }), paused).reschedule).toBe(false);
  });

  it("offers nothing to someone who neither hosts the booking nor runs the team", () => {
    const outsider = { ...host, isHost: false };
    expect(Object.values(sheetActions(booking(), outsider)).every((v) => v === false || v === null)).toBe(true);
  });
});

describe("sheetEdits", () => {
  const NOW = Date.parse("2026-10-01T08:00:00Z");
  const later = new Date(NOW + 3_600_000);
  const earlier = new Date(NOW - 3_600_000);
  const live = { status: "accepted", endAt: later, seated: false };
  const host: SheetViewer = { tab: "upcoming", now: NOW, isHost: true, runsTeam: false, canReassign: false };

  it("lets a host or the team's runner change a booking that is on and not over, as the server's edit does", () => {
    expect(sheetEdits(live, host)).toBe(true);
    expect(sheetEdits({ ...live, status: "pending" }, host)).toBe(true);
    expect(sheetEdits(live, { ...host, isHost: false, runsTeam: true })).toBe(true);
  });

  it("refuses what the server refuses: no right, over, cancelled, unpaid, seated", () => {
    expect(sheetEdits(live, { ...host, isHost: false })).toBe(false);
    expect(sheetEdits({ ...live, endAt: earlier }, host)).toBe(false);
    expect(sheetEdits({ ...live, status: "cancelled" }, host)).toBe(false);
    expect(sheetEdits({ ...live, status: "rejected" }, host)).toBe(false);
    expect(sheetEdits({ ...live, status: "awaiting_payment" }, host)).toBe(false);
    expect(sheetEdits({ ...live, seated: true }, host)).toBe(false);
  });
});

describe("bulkRights", () => {
  const NOW = Date.parse("2026-10-01T08:00:00Z");
  const later = new Date(NOW + 3_600_000);
  const earlier = new Date(NOW - 3_600_000);
  const b: SheetBooking = { status: "accepted", endAt: later, canRequestReschedule: true, hasInvitee: true };
  const host: SheetViewer = { tab: "upcoming", now: NOW, isHost: true, runsTeam: false, canReassign: false };
  const manager: SheetViewer = { ...host, isHost: false, runsTeam: true };

  it("gives a host cancel and a new time on upcoming ones, the no-show mark on past ones", () => {
    expect(bulkRights(b, host)).toEqual({ cancel: true, reschedule: true, noShow: false });
    expect(bulkRights({ ...b, endAt: earlier }, { ...host, tab: "past" })).toEqual({ cancel: false, reschedule: false, noShow: true });
  });

  it("gives a team's runner only cancel on a booking they don't host: the bulk new time and no-show check hosting", () => {
    expect(bulkRights(b, manager)).toEqual({ cancel: true, reschedule: false, noShow: false });
    expect(bulkRights({ ...b, endAt: earlier }, { ...manager, tab: "past" })).toEqual({ cancel: false, reschedule: false, noShow: false });
  });

  it("offers no new time while the organization is paused, and nothing on someone else's booking outside a team view", () => {
    expect(bulkRights(b, { ...host, paused: true }).reschedule).toBe(false);
    expect(bulkRights(b, { ...host, isHost: false })).toEqual({ cancel: false, reschedule: false, noShow: false });
  });
});
