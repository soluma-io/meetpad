import { describe, expect, it } from "vitest";
import {
  EDITOR_GROUPS,
  editorBase,
  editorGroups,
  editorPathAt,
  editorSectionKeys,
  hostsSection,
  isEditorPath,
  legacySection,
  previewStage,
  sectionHref,
  sameEditor,
  sectionOfField,
} from "./sections";

describe("editor sections", () => {
  it("groups a personal event type's sections: setup, booking experience, policies, automation", () => {
    expect(editorGroups({ kind: "personal" }).map((g) => [g.id, g.sections])).toEqual([
      ["setup", ["basics", "availability"]],
      ["booking", ["booking-form", "confirmation", "appearance", "payments", "recurring"]],
      ["policies", ["limits", "reschedule", "privacy"]],
      ["automation", ["apps", "workflows", "webhooks"]],
    ]);
  });

  it("gives a team event type its hosts after basics, and drops what only a person has", () => {
    const keys = editorSectionKeys({ kind: "team", managed: false });
    expect(keys.slice(0, 3)).toEqual(["basics", "hosts", "availability"]);
    expect(keys).not.toContain("recurring");
    expect(keys).not.toContain("workflows");
    expect(keys).not.toContain("assignment");
  });

  it("gives a managed team event type its assignment instead of hosts", () => {
    const keys = editorSectionKeys({ kind: "team", managed: true });
    expect(keys).toContain("assignment");
    expect(keys).not.toContain("hosts");
  });

  it("names its groups in the same order everywhere", () => {
    expect(EDITOR_GROUPS).toEqual(["setup", "booking", "policies", "automation"]);
  });
});

describe("editor addresses", () => {
  it("puts each section at its own address", () => {
    expect(sectionHref("/event-types/et1", "limits")).toBe("/event-types/et1/limits");
    expect(editorBase({ kind: "personal", id: "et1" })).toBe("/event-types/et1");
    expect(editorBase({ kind: "team", teamId: "t1", id: "et2" })).toBe("/teams/t1/event-types/et2");
  });

  it("knows the editor's addresses and nothing else", () => {
    expect(isEditorPath("/event-types/et1/basics")).toBe(true);
    expect(isEditorPath("/teams/t1/event-types/et2/hosts")).toBe(true);
    expect(isEditorPath("/event-types")).toBe(false);
    expect(isEditorPath("/event-types/new")).toBe(false);
    expect(isEditorPath("/event-types/et1")).toBe(false);
    expect(isEditorPath("/teams/t1/event-types/new")).toBe(false);
    expect(isEditorPath("/teams/t1")).toBe(false);
  });

  it("reads the event type and the section from an address", () => {
    expect(editorPathAt("/event-types/et1/privacy")).toEqual({ base: "/event-types/et1", section: "privacy" });
    expect(editorPathAt("/teams/t1/event-types/et2/hosts")).toEqual({ base: "/teams/t1/event-types/et2", section: "hosts" });
    expect(editorPathAt("/home")).toBeNull();
  });

  it("keeps what is typed while moving between one event type's sections, not to anywhere else", () => {
    const at = (path: string) => new URL(path, "https://app.example.com");
    expect(sameEditor(at("/event-types/et1/limits"), at("/event-types/et1/basics"))).toBe(true);
    expect(sameEditor(at("/event-types/et1"), at("/event-types/et1/basics"))).toBe(true);
    expect(sameEditor(at("/teams/t1/event-types/et2/availability?workflow=new"), at("/teams/t1/event-types/et2/hosts"))).toBe(true);
    expect(sameEditor(at("/event-types/et2/basics"), at("/event-types/et1/basics"))).toBe(false);
    expect(sameEditor(at("/event-types"), at("/event-types/et1/basics"))).toBe(false);
    expect(sameEditor(at("/event-types/et1/basics"), at("/event-types/new"))).toBe(false);
  });

  it("sends the sections of before 0.25 to where their settings live now", () => {
    expect(legacySection("duration")).toBe("basics");
    expect(legacySection("locations")).toBe("basics");
    expect(legacySection("calendars")).toBe("availability");
    expect(legacySection("questions")).toBe("booking-form");
    expect(legacySection("advanced")).toBe("privacy");
    expect(legacySection("policies")).toBe("reschedule");
    expect(legacySection("links")).toBe("privacy");
    expect(legacySection("payments")).toBe("payments");
    expect(legacySection("limits")).toBe("limits");
    expect(legacySection("hosts")).toBe("hosts");
    expect(legacySection("nonsense")).toBeNull();
    expect(legacySection(undefined)).toBeNull();
  });
});

describe("the preview", () => {
  it("follows the section: the booking form, the confirmation, else the booking page", () => {
    expect(previewStage("booking-form")).toBe("form");
    expect(previewStage("confirmation")).toBe("confirmation");
    expect(previewStage("reschedule")).toBe("confirmation");
    expect(previewStage("basics")).toBe("page");
    expect(previewStage("limits")).toBe("page");
  });
});

describe("a field's section", () => {
  it("files every saved field under the section that shows it", () => {
    expect(sectionOfField("title")).toBe("basics");
    expect(sectionOfField("locations.0.value")).toBe("basics");
    expect(sectionOfField("scheduleId")).toBe("availability");
    expect(sectionOfField("questions.2.key")).toBe("booking-form");
    expect(sectionOfField("redirectUrl")).toBe("confirmation");
    expect(sectionOfField("lockTimeZone")).toBe("appearance");
    expect(sectionOfField("seatsPerSlot")).toBe("payments");
    expect(sectionOfField("priceAmount")).toBe("payments");
    expect(sectionOfField("recurringMaxCount")).toBe("recurring");
    expect(sectionOfField("minNoticeMinutes")).toBe("limits");
    expect(sectionOfField("cancelCutoffMinutes")).toBe("reschedule");
    expect(sectionOfField("requiresConfirmation")).toBe("privacy");
    expect(sectionOfField("emailDomainRule.domains.0")).toBe("privacy");
    expect(sectionOfField("unknown")).toBeNull();
  });

  it("sends a team's Availability to where its people are chosen, a section the editor has", () => {
    for (const managed of [false, true]) {
      expect(editorSectionKeys({ kind: "team", managed })).toContain(hostsSection(managed));
    }
    expect(hostsSection(true)).toBe("assignment");
  });
});
