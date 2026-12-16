import { describe, expect, it } from "vitest";
import { DAY_MS, hostedState } from "./state";

const NOW = Date.UTC(2030, 2, 10, 12);
const TERMS = { retentionDays: 30, billing: true };
const account = (over: Partial<Parameters<typeof hostedState>[0]> = {}) => ({
  trialEndsAt: new Date(NOW + 7 * DAY_MS),
  subscriptionStatus: null,
  endedAt: null,
  pausedNoticeAt: null,
  ...over,
});

describe("hostedState", () => {
  it.each([
    [7 * DAY_MS, 7],
    [DAY_MS, 1],
    [DAY_MS + 1, 2],
    [60_000, 1],
  ])("counts the days left of a trial ending in %i ms", (left, daysLeft) => {
    const endsAt = NOW + left;
    expect(hostedState(account({ trialEndsAt: new Date(endsAt) }), TERMS, NOW)).toEqual({ kind: "trial", endsAt, daysLeft });
  });

  it("pauses at the moment the trial ends, with the date its data is deleted", () => {
    expect(hostedState(account({ trialEndsAt: new Date(NOW) }), TERMS, NOW)).toEqual({ kind: "paused", since: NOW, deleteAt: NOW + 30 * DAY_MS });
  });

  it.each(["active", "trialing", "past_due"])("is active while the subscription is %s, whatever the trial says", (subscriptionStatus) => {
    expect(hostedState(account({ trialEndsAt: new Date(NOW - DAY_MS), subscriptionStatus }), TERMS, NOW)).toEqual({ kind: "active" });
  });

  it.each(["canceled", "unpaid", "incomplete", "incomplete_expired", "paused"])("a subscription that is %s pays for nothing", (subscriptionStatus) => {
    expect(hostedState(account({ trialEndsAt: new Date(NOW - DAY_MS), subscriptionStatus }), TERMS, NOW).kind).toBe("paused");
  });

  it("keeps the data its whole time from the email about the pause, however late that went", () => {
    const over = { trialEndsAt: new Date(NOW - 60 * DAY_MS) };
    const since = NOW - 60 * DAY_MS;
    expect(hostedState(account(over), TERMS, NOW)).toEqual({ kind: "paused", since, deleteAt: NOW + 30 * DAY_MS });
    const told = NOW - 10 * DAY_MS;
    expect(hostedState(account({ ...over, pausedNoticeAt: new Date(told) }), TERMS, NOW)).toEqual({ kind: "paused", since, deleteAt: told + 30 * DAY_MS });
  });

  it("counts the pause from the end of the subscription when that came after the trial", () => {
    const endedAt = new Date(NOW - 2 * DAY_MS);
    const state = hostedState(account({ trialEndsAt: new Date(NOW - 100 * DAY_MS), subscriptionStatus: "canceled", endedAt, pausedNoticeAt: new Date(NOW - 90 * DAY_MS) }), TERMS, NOW);
    expect(state).toEqual({ kind: "paused", since: endedAt.getTime(), deleteAt: endedAt.getTime() + 30 * DAY_MS });
  });

  it("keeps what is left of the trial after a subscription cancelled during it", () => {
    expect(hostedState(account({ subscriptionStatus: "canceled", endedAt: new Date(NOW - DAY_MS) }), TERMS, NOW).kind).toBe("trial");
  });

  it("never deletes with a retention of 0", () => {
    expect(hostedState(account({ trialEndsAt: new Date(NOW) }), { ...TERMS, retentionDays: 0 }, NOW)).toMatchObject({ kind: "paused", deleteAt: null });
  });

  it("never pauses while nobody can pay: billing is off", () => {
    expect(hostedState(account({ trialEndsAt: new Date(NOW - DAY_MS) }), { ...TERMS, billing: false }, NOW)).toEqual({ kind: "active" });
  });
});
