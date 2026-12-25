import { describe, expect, it, vi } from "vitest";
import { eventTypeView } from "@/features/api/server/event-types";
import { teamEventTypeView } from "@/features/api/server/team-event-types";
import { DEFAULT_EVENT_TYPE, eventTypeFormSchema } from "@/features/event-types/schemas";
import type { EventTypeView } from "@/features/event-types/server/service";
import type { TeamEventTypeView } from "@/features/teams/server/event-types";
import { assertValidDocument, buildOpenApi } from "@/lib/api/openapi";
import { createEventTypeBody, createTeamEventTypeBody, eventTypeResponse, fragment, patchEventTypeBody, teamEventTypeResponse } from "./event-types";

vi.mock("@/db/client", () => ({ getDb: () => ({}) }));

const NOW = new Date("2026-10-01T10:00:00Z");

/** A stored event type as the service returns it: the form's values plus the row's own columns. */
function stored(patch: Record<string, unknown> = {}): EventTypeView {
  const form = eventTypeFormSchema.parse({
    ...DEFAULT_EVENT_TYPE,
    title: "Intro",
    slug: "intro",
    extraDurations: [45],
    locations: [{ kind: "phone_host", value: "+15550100" }],
    questions: [
      { key: "topic", type: "short_text", label: "Topic", placeholder: null, required: true, hidden: false, options: [], condition: null },
      { key: "why", type: "long_text", label: "Why", placeholder: null, required: false, hidden: false, options: [], condition: { questionKey: "topic", operator: "equals", value: ["other"] } },
    ],
    ...patch,
  });
  return {
    ...form,
    id: "et1",
    ownerUserId: "u1",
    teamId: null,
    parentId: null,
    schedulingType: null,
    lockedFields: [],
    enabled: true,
    position: 0,
    createdAt: NOW,
    updatedAt: NOW,
  } as unknown as EventTypeView;
}

describe("event type OpenAPI fragment", () => {
  it("builds into a valid document with every route", () => {
    const doc = buildOpenApi([fragment], { version: "0.9.0", serverUrl: "https://cal.test" });
    expect(assertValidDocument(doc)).toEqual([]);
    expect(Object.keys((doc as { paths: object }).paths)).toEqual([
      "/api/v1/event-types",
      "/api/v1/event-types/{id}",
      "/api/v1/event-types/{id}/one-time-links",
      "/api/v1/teams/{id}/event-types",
      "/api/v1/teams/{id}/event-types/{eventTypeId}",
      "/api/v1/teams/{id}/event-types/{eventTypeId}/hosts",
    ]);
  });

  it("documents the hosts a PUT takes: 50 for collective and round robin, 200 for managed", () => {
    const doc = buildOpenApi([fragment], { version: "0.9.0", serverUrl: "https://cal.test" }) as {
      paths: Record<string, { put: { description?: string; requestBody: { content: Record<string, { schema: { properties: { hosts: { maxItems?: number } } } }> } } }>;
    };
    const put = doc.paths["/api/v1/teams/{id}/event-types/{eventTypeId}/hosts"].put;
    expect(put.requestBody.content["application/json"].schema.properties.hosts.maxItems).toBe(200);
    expect(put.description).toContain("At most 50 hosts on a collective or round-robin event type and 200 on a managed one.");
  });

  it("takes the editor's fields: a title and slug create, any field alone patches", () => {
    expect(createEventTypeBody.safeParse({ title: "Intro", slug: "intro" }).success).toBe(true);
    expect(createEventTypeBody.safeParse({ title: "Intro" }).success).toBe(false);
    expect(patchEventTypeBody.safeParse({ title: "New" }).success).toBe(true);
    expect(patchEventTypeBody.safeParse({ durationMinutes: "30" }).success).toBe(false);
    expect(createTeamEventTypeBody.safeParse({ title: "Intro", slug: "intro", schedulingType: "round_robin" }).success).toBe(true);
    expect(createTeamEventTypeBody.safeParse({ title: "Intro", slug: "intro" }).success).toBe(false);
  });

  it("describes what a real view returns, questions with conditions and locations included", () => {
    const view = eventTypeView(stored(), { appUrl: "https://cal.test", username: "ada" });
    const parsed = eventTypeResponse.parse(view) as unknown as { questions: { key: string; condition: unknown }[]; locations: unknown; extraDurations: unknown; url: string | null };
    expect(parsed.questions.map((q) => q.key)).toEqual(["topic", "why"]);
    expect(parsed.questions[1].condition).toMatchObject({ questionKey: "topic" });
    expect(parsed.locations).toEqual([{ kind: "phone_host", value: "+15550100" }]);
    expect(parsed.extraDurations).toEqual([45]);
    expect(parsed.url).toBe("https://cal.test/ada/intro");
  });

  it("describes a real team view, hosts included", () => {
    const base = stored();
    const team = {
      ...base,
      teamId: "t1",
      schedulingType: "round_robin",
      assignAllTeamMembers: false,
      rescheduleWithSameHost: false,
      allowSelectiveHosts: false,
      roundRobinWindowDays: 30,
      roundRobinOrdering: "weighted_load",
      roundRobinWeightsEnabled: true,
      roundRobinReset: "rolling",
      roundRobinBasis: "start",
      roundRobinIncludeNoShows: true,
      roundRobinAdjustNewHosts: false,
      roundRobinMaxLead: null,
      hosts: [{ eventTypeId: "et1", userId: "u2", name: "Cy", email: "cy@example.com", isFixed: false, weight: 100, priority: 2, scheduleId: null, groupId: null, position: 0 }],
      otherHostCount: 2,
    } as unknown as TeamEventTypeView;
    const parsed = teamEventTypeResponse.parse(teamEventTypeView(team));
    expect(parsed.hosts).toEqual([{ userId: "u2", name: "Cy", email: "cy@example.com", isFixed: false, weight: 100, priority: 2, scheduleId: null, groupId: null }]);
    expect(parsed.otherHostCount).toBe(2);
    expect(parsed.url).toBeNull();
    expect(parsed.assigneeFilter).toBeNull();
  });

  it("describes a managed view with its assignee filter and locked fields", () => {
    const filter = { match: "any", conditions: [{ attributeId: "a1", operator: "in", value: { kind: "options", optionIds: ["o1"] } }] };
    const managed = {
      ...stored(),
      teamId: "t1",
      schedulingType: "managed",
      assignAllTeamMembers: true,
      assigneeFilter: filter,
      managedSlugTakeover: true,
      lockedFields: ["title"],
      rescheduleWithSameHost: false,
      allowSelectiveHosts: false,
      roundRobinWindowDays: 30,
      roundRobinOrdering: "weighted_load",
      roundRobinWeightsEnabled: true,
      roundRobinReset: "rolling",
      roundRobinBasis: "start",
      roundRobinIncludeNoShows: true,
      roundRobinAdjustNewHosts: false,
      roundRobinMaxLead: null,
      hosts: [],
    } as unknown as TeamEventTypeView;
    const view = teamEventTypeView(managed);
    expect(view).not.toHaveProperty("managedSlugTakeover");
    const parsed = teamEventTypeResponse.parse(view);
    expect(parsed).toMatchObject({ assignAllTeamMembers: true, assigneeFilter: filter, lockedFields: ["title"] });
  });
});
