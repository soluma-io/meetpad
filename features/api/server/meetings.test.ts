import { describe, expect, it } from "vitest";
import { chooseMeetingKind, MeetingUnavailableError } from "./meetings";

/** Which video service a room made through the API uses (INT-018). */
describe("chooseMeetingKind", () => {
  it("uses the own meeting server when there is one", () => {
    expect(chooseMeetingKind({ server: true, zoom: true })).toBe("meeting_server");
  });

  it("uses the person's Zoom without a meeting server", () => {
    expect(chooseMeetingKind({ server: false, zoom: true })).toBe("zoom");
  });

  it("uses Jitsi when there is neither", () => {
    expect(chooseMeetingKind({ server: false, zoom: false })).toBe("jitsi");
  });

  it("takes the kind the app asks for when it can make it", () => {
    expect(chooseMeetingKind({ server: true, zoom: false }, "jitsi")).toBe("jitsi");
    expect(chooseMeetingKind({ server: true, zoom: true }, "zoom")).toBe("zoom");
  });

  it("refuses a kind it cannot make", () => {
    expect(() => chooseMeetingKind({ server: false, zoom: true }, "meeting_server")).toThrow(MeetingUnavailableError);
    expect(() => chooseMeetingKind({ server: true, zoom: false }, "zoom")).toThrow(MeetingUnavailableError);
  });
});
