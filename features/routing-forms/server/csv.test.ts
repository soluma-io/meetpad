import { describe, expect, it } from "vitest";
import type { RoutingField } from "@/db/schema/routing";
import { csvCell, responsesCsv } from "./csv";

describe("csvCell", () => {
  it("quotes cells with commas, quotes and newlines", () => {
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("a\nb")).toBe('"a\nb"');
    expect(csvCell("plain")).toBe("plain");
  });
  it("neutralizes formulas in strings but not real numbers", () => {
    for (const s of ["=1+1", "+1", "-1", "@SUM(A1)", "\t=x"]) expect(csvCell(s).replace(/^"/, "")).toMatch(/^'/);
    expect(csvCell(-5)).toBe("-5");
  });
  it("neutralizes a line feed first and the full-width signs some spreadsheets also run", () => {
    for (const s of ["\n=1+1", "\uFF1D1+1", "\uFF0B1", "\uFF0D1", "\uFF20SUM(A1)"]) expect(csvCell(s).replace(/^"/, "")).toMatch(/^'/);
  });
});

describe("responsesCsv", () => {
  const fields: RoutingField[] = [
    { key: "name", label: "Name", type: "text", required: true, options: [] },
    { key: "tags", label: "Tags", type: "multi_select", required: false, options: ["a", "b"] },
  ];
  it("quotes a cell with a semicolon or tab, so a spreadsheet that splits on them can't start a formula inside it", () => {
    expect(csvCell("x;=1+1")).toBe('"x;=1+1"');
    expect(csvCell("x\t=1+1")).toBe('"x\t=1+1"');
  });

  it("writes a header, one line per response and CRLF endings", () => {
    const csv = responsesCsv(fields, [
      {
        id: "1",
        createdAt: new Date("2026-01-01T00:00:00Z"),
        answers: { name: "=cmd|' /C calc'!A0", tags: ["a", "b"] },
        trace: [{ ruleId: "r1", matched: true }],
        matchedRuleId: "r1",
        action: { kind: "message", message: "Hi, there" },
      },
      { id: "2", createdAt: new Date("2026-01-02T00:00:00Z"), answers: {}, trace: [], matchedRuleId: null, action: { kind: "external_url", url: "https://x.test" } },
    ]);
    expect(csv.split("\r\n")).toEqual([
      "submitted_at,name,tags,matched_rule,trace,target,target_id",
      "2026-01-01T00:00:00.000Z,'=cmd|' /C calc'!A0,\"a; b\",r1,r1:match,\"Hi, there\",",
      "2026-01-02T00:00:00.000Z,,,fallback,,https://x.test,",
      "",
    ]);
  });
  it("names an event type target by its title, with its id in a column of its own", () => {
    const row = { id: "1", createdAt: new Date("2026-01-01T00:00:00Z"), answers: {}, trace: [], matchedRuleId: null, action: { kind: "event_type" as const, eventTypeId: "et1" } };
    expect(responsesCsv([], [row], { et1: "Intro call" }).split("\r\n")[1]).toBe("2026-01-01T00:00:00.000Z,fallback,,Intro call,et1");
  });
  it("says a deleted event type in the exporter's language, keeping its id", () => {
    const row = { id: "1", createdAt: new Date("2026-01-01T00:00:00Z"), answers: {}, trace: [], matchedRuleId: null, action: { kind: "event_type" as const, eventTypeId: "gone" } };
    expect(responsesCsv([], [row], {}, "de").split("\r\n")[1]).toBe("2026-01-01T00:00:00.000Z,fallback,,Gelöschte Terminart,gone");
    expect(responsesCsv([], [row], {}).split("\r\n")[1]).toBe("2026-01-01T00:00:00.000Z,fallback,,Deleted event type,gone");
  });
});
