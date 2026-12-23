import { describe, expect, it } from "vitest";
import { calendarsReturn } from "./return";

describe("calendarsReturn", () => {
  it("ends on Calendars, a view of Availability, with what the provider said", () => {
    expect(calendarsReturn(undefined, "connected=google")).toBe("/availability/calendars?connected=google");
    expect(calendarsReturn(undefined, "error=denied")).toBe("/availability/calendars?error=denied");
  });

  it("goes back to the welcome steps it was started from", () => {
    const back = new URL(calendarsReturn("welcome", "error=denied"), "http://x");
    expect(back.pathname).toBe("/settings/welcome");
    expect(back.searchParams.get("error")).toBe("denied");
  });
});
