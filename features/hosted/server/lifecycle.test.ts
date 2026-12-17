import { describe, expect, it, vi } from "vitest";
import type { HostedAccountRow } from "@/db/schema/hosted";
import { DAY_MS, type HostedTerms } from "../state";
import { deletionDate, deletionDue, dueStages, standingStages, type LifecycleAccount } from "./lifecycle";

vi.mock("@/lib/env", () => ({ getEnv: () => ({}) }));

const HOUR = 60 * 60_000;
const SIGNED_UP = Date.UTC(2030, 2, 10, 12);
const TRIAL_END = SIGNED_UP + 7 * DAY_MS;
const DELETE_AT = TRIAL_END + 30 * DAY_MS;
const TERMS: HostedTerms = { retentionDays: 30, billing: true };
const FREE: HostedTerms = { retentionDays: 30, billing: false };

const account = (over: Partial<HostedAccountRow> = {}): LifecycleAccount => ({
  createdAt: new Date(SIGNED_UP),
  trialEndsAt: new Date(TRIAL_END),
  subscriptionStatus: null,
  endedAt: null,
  sentStages: ["welcome"],
  deletionNoticeAt: null,
  pausedNoticeAt: over.sentStages?.includes("ended") ? new Date(TRIAL_END) : null,
  ...over,
});
const due = (now: number, over: Partial<HostedAccountRow> = {}, hasCalendar = true, terms = TERMS) => dueStages(account(over), { hasCalendar }, terms, now);

describe("the calendar email", () => {
  it.each([
    [24 * HOUR - 1, []],
    [24 * HOUR, ["calendar"]],
    [72 * HOUR - 1, ["calendar"]],
    [72 * HOUR, []],
  ])("goes from 24 to 72 hours after signing up: %i ms", (age, stages) => {
    expect(due(SIGNED_UP + age, {}, false)).toEqual(stages);
  });

  it("is for an organization without a calendar, once", () => {
    expect(due(SIGNED_UP + 30 * HOUR, {}, true)).toEqual([]);
    expect(due(SIGNED_UP + 30 * HOUR, { sentStages: ["welcome", "calendar"] }, false)).toEqual([]);
  });

  it("is not sent to one whose trial is already over", () => {
    const short = { trialEndsAt: new Date(SIGNED_UP + DAY_MS) };
    expect(due(SIGNED_UP + 30 * HOUR, short, false)).toEqual(["ended"]);
  });
});

describe("the end of the trial", () => {
  it("is announced from two days before, once, and no more after it", () => {
    expect(due(TRIAL_END - 2 * DAY_MS - 1)).toEqual([]);
    expect(due(TRIAL_END - 2 * DAY_MS)).toEqual(["ending"]);
    expect(due(TRIAL_END - 1)).toEqual(["ending"]);
    expect(due(TRIAL_END - 1, { sentStages: ["welcome", "ending"] })).toEqual([]);
    expect(due(TRIAL_END)).toEqual(["ended"]);
  });

  it("is announced again for a trial that was made longer", () => {
    const longer = account({ trialEndsAt: new Date(TRIAL_END + 7 * DAY_MS), sentStages: ["welcome", "ending"] });
    expect(standingStages(longer, TERMS, TRIAL_END)).toEqual(["welcome"]);
    expect(standingStages(longer, TERMS, TRIAL_END + 6 * DAY_MS)).toEqual(["welcome", "ending"]);
  });

  it("means nothing to an organization that pays", () => {
    expect(due(TRIAL_END - DAY_MS, { subscriptionStatus: "trialing" })).toEqual([]);
    expect(due(TRIAL_END + DAY_MS, { subscriptionStatus: "active" })).toEqual([]);
    expect(due(DELETE_AT, { subscriptionStatus: "past_due" })).toEqual([]);
  });

  it("means nothing where no plan can be bought: nothing ends there", () => {
    for (const now of [TRIAL_END - DAY_MS, TRIAL_END, DELETE_AT]) expect(due(now, {}, true, FREE)).toEqual([]);
  });
});

describe("the pause", () => {
  it("is told once", () => {
    expect(due(TRIAL_END + 5 * DAY_MS)).toEqual(["ended"]);
    expect(due(TRIAL_END + 5 * DAY_MS, { sentStages: ["ended"] })).toEqual([]);
  });

  it("is forgotten once the organization pays, so it is told again when that stops", () => {
    const sentStages = ["welcome", "calendar", "ending", "ended", "deletion"];
    expect(standingStages(account({ sentStages }), TERMS, TRIAL_END + DAY_MS)).toEqual(sentStages);
    expect(standingStages(account({ sentStages, subscriptionStatus: "active" }), TERMS, TRIAL_END + DAY_MS)).toEqual(["welcome", "calendar", "ending"]);
    const lapsed = { subscriptionStatus: "canceled", endedAt: new Date(TRIAL_END + 90 * DAY_MS), sentStages: ["welcome"] };
    expect(due(TRIAL_END + 90 * DAY_MS, lapsed)).toEqual(["ended"]);
  });
});

describe("the deletion notice", () => {
  const sentStages = ["ended"];

  it("goes from two days before the deletion, once", () => {
    expect(due(DELETE_AT - 2 * DAY_MS - 1, { sentStages })).toEqual([]);
    expect(due(DELETE_AT - 2 * DAY_MS, { sentStages })).toEqual(["deletion"]);
    expect(due(DELETE_AT - DAY_MS, { sentStages, deletionNoticeAt: new Date(DELETE_AT - 2 * DAY_MS) })).toEqual([]);
  });

  it("is never due where data is kept", () => {
    expect(due(DELETE_AT + 900 * DAY_MS, { sentStages }, true, { retentionDays: 0, billing: true })).toEqual([]);
  });

  it("never goes before the pause was told, and then a whole retention later", () => {
    const told = DELETE_AT + 7 * DAY_MS;
    expect(due(told)).toEqual(["ended"]);
    const late = { sentStages, pausedNoticeAt: new Date(told) };
    expect(due(told + 28 * DAY_MS - 1, late)).toEqual([]);
    expect(due(told + 28 * DAY_MS, late)).toEqual(["deletion"]);
  });

  it("of an earlier pause counts for nothing", () => {
    const ended = TRIAL_END + 90 * DAY_MS;
    const again = { subscriptionStatus: "canceled", endedAt: new Date(ended), deletionNoticeAt: new Date(DELETE_AT - DAY_MS), sentStages: ["ended", "deletion"] };
    expect(due(ended + 30 * DAY_MS, again)).toEqual(["deletion"]);
    expect(deletionDue(account(again), TERMS, ended + 40 * DAY_MS)).toBe(false);
  });

  it("goes again when the data is now kept for longer than it said", () => {
    const noticed = { sentStages, deletionNoticeAt: new Date(DELETE_AT - 2 * DAY_MS) };
    const longer = { retentionDays: 60, billing: true };
    expect(deletionDue(account(noticed), longer, DELETE_AT + 30 * DAY_MS)).toBe(false);
    expect(due(DELETE_AT + 28 * DAY_MS, noticed, true, longer)).toEqual(["deletion"]);
  });

  it("goes again to an organization that was suspended since", () => {
    const noticed = { sentStages, deletionNoticeAt: new Date(DELETE_AT - 2 * DAY_MS) };
    const servedSince = new Date(DELETE_AT + 60 * DAY_MS);
    const now = DELETE_AT + 61 * DAY_MS;
    expect(dueStages(account(noticed), { hasCalendar: true, servedSince }, TERMS, now)).toEqual(["deletion"]);
    expect(deletionDue(account(noticed), TERMS, now, servedSince)).toBe(false);
  });
});

describe("the day of the deletion", () => {
  it("is the day the data runs out, or two days after a late notice", () => {
    expect(deletionDate(account(), TERMS, TRIAL_END)).toBe(DELETE_AT);
    const paused = account({ sentStages: ["ended"] });
    expect(deletionDate(paused, TERMS, DELETE_AT - 2 * DAY_MS)).toBe(DELETE_AT);
    expect(deletionDate(paused, TERMS, DELETE_AT + 5 * DAY_MS)).toBe(DELETE_AT + 7 * DAY_MS);
    // Once told, the day stands.
    const told = account({ sentStages: ["ended"], deletionNoticeAt: new Date(DELETE_AT + 5 * DAY_MS) });
    expect(deletionDate(told, TERMS, DELETE_AT + 6 * DAY_MS)).toBe(DELETE_AT + 7 * DAY_MS);
  });

  it("is none while nothing is paused or where data is kept", () => {
    expect(deletionDate(account(), TERMS, TRIAL_END - 1)).toBeNull();
    expect(deletionDate(account(), { retentionDays: 0, billing: true }, DELETE_AT)).toBeNull();
    expect(deletionDate(account(), FREE, DELETE_AT)).toBeNull();
  });

  it("comes only with a notice that is two days old", () => {
    expect(deletionDue(account(), TERMS, DELETE_AT + 900 * DAY_MS)).toBe(false);
    const onTime = account({ sentStages: ["ended"], deletionNoticeAt: new Date(DELETE_AT - 2 * DAY_MS) });
    expect(deletionDue(onTime, TERMS, DELETE_AT - 1)).toBe(false);
    expect(deletionDue(onTime, TERMS, DELETE_AT)).toBe(true);
    const late = account({ sentStages: ["ended"], deletionNoticeAt: new Date(DELETE_AT + DAY_MS) });
    expect(deletionDue(late, TERMS, DELETE_AT + 3 * DAY_MS - 1)).toBe(false);
    expect(deletionDue(late, TERMS, DELETE_AT + 3 * DAY_MS)).toBe(true);
    expect(deletionDue({ ...onTime, subscriptionStatus: "active" }, TERMS, DELETE_AT)).toBe(false);
  });
});
