import { describe, expect, it } from "vitest";
import { toCsv } from "./csv";

describe("toCsv", () => {
  it("writes a header from the first row, CRLF endings and a trailing newline", () => {
    expect(toCsv([{ a: 1, b: "x" }, { a: 2, b: null }])).toBe("a,b\r\n1,x\r\n2,\r\n");
  });
  it("quotes commas, quotes and newlines", () => {
    expect(toCsv([{ t: 'say "hi", ok\nbye' }])).toBe('t\r\n"say ""hi"", ok\nbye"\r\n');
  });
  it("neutralizes formula cells but keeps negative numbers", () => {
    const csv = toCsv([{ a: "=1+1", b: "@x", c: "+1", d: "-1", e: -5 }]);
    expect(csv).toBe("a,b,c,d,e\r\n'=1+1,'@x,'+1,'-1,-5\r\n");
  });
  it("is empty for no rows", () => {
    expect(toCsv([])).toBe("");
  });
  it("keeps the header of a report with no rows when it knows the columns", () => {
    expect(toCsv([], ["bucket", "accepted"])).toBe("bucket,accepted\r\n");
  });
});
