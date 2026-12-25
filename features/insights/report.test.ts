import { describe, expect, it } from "vitest";
import { defaultRange, rangeProblem, reportKinds, reportQuery } from "./report";

describe("reportKinds", () => {
  it("offers per member only for a team and routing only with forms; cancellation reasons always", () => {
    expect(reportKinds(false, false)).toEqual(["over-time", "event-types", "cancellations"]);
    expect(reportKinds(true, false)).toEqual(["over-time", "event-types", "members", "cancellations"]);
    expect(reportKinds(false, true)).toEqual(["over-time", "event-types", "cancellations", "routing-forms", "routing-routes", "routing-hosts"]);
  });
});

describe("defaultRange", () => {
  it("is the last 30 days through today", () => {
    expect(defaultRange("2026-03-01")).toEqual({ from: "2026-01-31", to: "2026-03-01" });
  });
});

describe("rangeProblem", () => {
  it("names the field that is wrong", () => {
    expect(rangeProblem("", "2026-01-01")).toEqual({ field: "from", problem: "missing" });
    expect(rangeProblem("2026-01-01", "")).toEqual({ field: "to", problem: "missing" });
    expect(rangeProblem("2026-01-02", "2026-01-01")).toEqual({ field: "to", problem: "order" });
    expect(rangeProblem("2024-01-01", "2026-01-02")).toEqual({ field: "to", problem: "tooLong" });
    expect(rangeProblem("2026-01-01", "2026-01-01")).toBeNull();
    expect(rangeProblem("2024-01-02", "2026-01-01")).toBeNull(); // 731 days, the most the server takes
  });
});

describe("reportQuery", () => {
  const base = { from: "2026-01-01", to: "2026-01-31", teamId: null, memberId: "", eventTypeId: "", formId: "" };
  it("sends only the filters the report uses, and no empty ones", () => {
    expect(reportQuery({ ...base, kind: "over-time" })).toEqual([["from", "2026-01-01"], ["to", "2026-01-31"]]);
    expect(reportQuery({ ...base, kind: "over-time", teamId: "t1", memberId: "m1", eventTypeId: "e1", formId: "f1" })).toEqual([
      ["from", "2026-01-01"],
      ["to", "2026-01-31"],
      ["teamId", "t1"],
      ["memberId", "m1"],
      ["eventTypeId", "e1"],
    ]);
    expect(reportQuery({ ...base, kind: "routing-hosts", teamId: "t1", memberId: "m1", eventTypeId: "e1", formId: "f1" })).toEqual([
      ["from", "2026-01-01"],
      ["to", "2026-01-31"],
      ["teamId", "t1"],
      ["formId", "f1"],
    ]);
  });
  it("never sends a member for your own bookings", () => {
    expect(reportQuery({ ...base, kind: "over-time", memberId: "m1" })).toEqual([["from", "2026-01-01"], ["to", "2026-01-31"]]);
  });
});
