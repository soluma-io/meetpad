import { describe, expect, it } from "vitest";
import { MESSAGES } from "@/lib/i18n/messages";
import { deleteErrorCode, deleteErrorKey } from "./delete-errors";

describe("why an event type was not deleted, as the list's address carries it", () => {
  it("names each refusal by a code", () => {
    expect(deleteErrorCode("HAS_UPCOMING_BOOKINGS")).toBe("upcoming");
    expect(deleteErrorCode("MANAGED_COPY")).toBe("managed");
    expect(deleteErrorCode("NOT_FOUND")).toBe("gone");
  });

  it("reads back only its own codes: text in the address is never shown", () => {
    expect(deleteErrorKey("upcoming")).toBe("upcomingBookings");
    expect(deleteErrorKey("gone")).toBe("gone");
    expect(deleteErrorKey("managed")).toBe("managedCopy");
    expect(deleteErrorKey("Your account is locked. Call 555 0100.")).toBeNull();
    expect(deleteErrorKey("This event type no longer exists.")).toBeNull();
    expect(deleteErrorKey(undefined)).toBeNull();
    expect(deleteErrorKey("toString")).toBeNull();
  });

  it("has its text in both languages", () => {
    for (const locale of ["en", "de"] as const) {
      const server = MESSAGES[locale].eventTypes.server as Record<string, string>;
      expect(server[deleteErrorKey("upcoming")!]).toBeTruthy();
      expect(server[deleteErrorKey("gone")!]).toBeTruthy();
      expect(server[deleteErrorKey("managed")!]).toBeTruthy();
    }
  });
});
