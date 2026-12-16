import { describe, expect, it } from "vitest";
import { serializeMeeting } from "@/features/api/server/meetings";
import { assertValidDocument, buildOpenApi } from "@/lib/api/openapi";
import { fragment as meFragment, meResponse } from "./me";
import { fragment as meetingsFragment, meetingResponse } from "./meetings";

describe("me and meetings OpenAPI fragments", () => {
  it("build into a valid document", () => {
    const doc = buildOpenApi([meFragment, meetingsFragment], { version: "0.9.0", serverUrl: "https://cal.test" });
    expect(assertValidDocument(doc)).toEqual([]);
    expect(Object.keys((doc as { paths: object }).paths)).toEqual(["/api/v1/me", "/api/v1/meetings", "/api/v1/meetings/{id}"]);
  });

  it("parse a real serialized meeting", () => {
    const row = {
      id: "i1",
      userId: "u1",
      kind: "meeting_server",
      credentialId: null,
      roomId: "room1",
      url: "https://meet.test/room1",
      title: "Standup",
      startAt: new Date("2026-10-01T10:00:00Z"),
      endAt: new Date("2026-10-01T10:30:00Z"),
      cancelledAt: null,
      createdAt: new Date("2026-10-01T09:00:00Z"),
      organizationId: "default",
    };
    expect(meetingResponse.parse(serializeMeeting(row))).toMatchObject({ id: "room1", title: "Standup" });
  });

  it("parse the me view", () => {
    const view = {
      name: "Ada",
      email: "ada@example.com",
      username: "ada",
      timeZone: "UTC",
      locale: "en",
      weekStart: 1,
      timeFormat: 24,
      bookingPageUrl: "https://cal.test/ada",
      appUrl: "https://cal.test",
      meetingServer: null,
      key: { name: "App", scopes: ["profile:read"] },
    };
    expect(meResponse.parse(view)).toEqual(view);
  });
});
