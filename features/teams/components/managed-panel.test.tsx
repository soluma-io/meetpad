import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import deAttributes from "@/messages/de/attributes.json";
import deRouting from "@/messages/de/routing-forms.json";
import deTeams from "@/messages/de/teams.json";
import enAttributes from "@/messages/en/attributes.json";
import enRouting from "@/messages/en/routing-forms.json";
import enTeams from "@/messages/en/teams.json";
import type { ManagedState, SlugClashItem } from "../schemas";
import { Assignees, ManagedPanel, tickedWhenSwitchedOff } from "./managed-panel";
import { PayloadForm } from "./payload-form";

const members = [
  { userId: "bob", name: "Bob Berg" },
  { userId: "cy", name: "Cy Chen" },
];
const clash: ManagedState = {
  status: "error",
  message: "Please fix the highlighted fields.",
  clashes: [{ userId: "cy", slug: "intro", newSlug: "intro-personal" }],
};

type Opts = { assigned?: string[]; assignAll?: boolean; target?: string[]; copies?: string[]; known?: SlugClashItem[]; locale?: "en" | "de" };

function render(state: ManagedState, opts: Opts = {}) {
  const locale = opts.locale ?? "en";
  const assigned = opts.assigned ?? ["bob", "cy"];
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={{ teams: locale === "de" ? deTeams : enTeams }}>
      <Assignees
        state={state}
        members={members}
        assigned={new Set(assigned)}
        assignAll={opts.assignAll ?? false}
        target={new Set(opts.target ?? (opts.assignAll ? members.map((m) => m.userId) : assigned))}
        copies={opts.copies ?? []}
        known={opts.known ?? []}
        onAssign={() => {}}
      />
    </NextIntlClientProvider>,
  );
}

/** The text of the row that holds `id`'s box, tags dropped. */
function rowOf(html: string, id: string): string {
  const rows = html.split('<div class="flex flex-col gap-2"').filter((r) => r.includes(`id="assign-${id}"`));
  return rows.map((r) => r.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).join(" ");
}

describe("the Assignment screen's member list", () => {
  it("names the member and the address beside that member, and nobody else", () => {
    const html = render(clash);
    expect(rowOf(html, "cy")).toContain("Cy Chen already has an event type at /intro.");
    expect(rowOf(html, "bob")).not.toContain("already has");
    expect(html).toMatch(/id="assign-cy"[^>]*aria-invalid="true"|aria-invalid="true"[^>]*id="assign-cy"/);
  });

  it("offers the take-over there, saying first what happens to theirs, and nothing is agreed yet", () => {
    const html = render(clash);
    const row = rowOf(html, "cy");
    expect(row).toContain("Take over /intro");
    expect(row).toContain("Theirs is renamed to /intro-personal and hidden. Nothing is deleted, and existing bookings are unchanged. Cy Chen gets an email about it.");
    expect(html).not.toContain('name="takeOverFor"');
  });

  it("offers no take-over for another team's managed copy, and says why", () => {
    const html = render({ ...clash, clashes: [{ userId: "cy", slug: "intro", newSlug: null }] });
    const row = rowOf(html, "cy");
    expect(row).toContain("Cy Chen already has a copy of another team’s managed event type at /intro, which can’t be taken over.");
    expect(row).not.toContain("Take over");
  });

  it("keeps naming a member a save left out, after it went through", () => {
    const html = render({ status: "success", message: "Assignments saved.", clashes: [{ userId: "cy", slug: "intro", newSlug: "intro-personal" }] }, { assignAll: true });
    expect(rowOf(html, "cy")).toContain("Take over /intro");
  });

  it("asks only when there is a clash", () => {
    const html = render({ status: "idle" });
    expect(html).not.toContain("Take over");
    expect(html).not.toContain("already has");
  });

  it("asks nothing for a member who is no longer ticked", () => {
    expect(render(clash, { assigned: ["bob"] })).not.toContain("Take over");
  });

  it("in German", () => {
    const row = rowOf(render(clash, { locale: "de" }), "cy");
    expect(row).toContain("Cy Chen hat bereits eine Terminart unter /intro.");
    expect(row).toContain("/intro übernehmen");
    expect(row).toContain("Die eigene Terminart wird in /intro-personal umbenannt und ausgeblendet.");
  });

  it("with every team member, the boxes show what a save leaves each member with, and can't be changed", () => {
    const html = render({ status: "idle" }, { assignAll: true, target: ["bob"], copies: ["bob"] });
    const boxes = html.match(/<button[^>]*id="assign-[a-z]+"[^>]*>/g) ?? [];
    expect(boxes).toHaveLength(2);
    for (const box of boxes) expect(box).toContain('disabled=""');
    expect(boxes[0]).toContain('aria-checked="true"');
    expect(boxes[1]).toContain('aria-checked="false"');
  });
});

describe("a member left out when they joined (named by the page, before any save)", () => {
  const known = [{ userId: "cy", slug: "intro", newSlug: "intro-personal" }];

  it("is named with the take-over, and their box is not ticked until it is agreed", () => {
    const html = render({ status: "idle" }, { assignAll: true, copies: ["bob"], known });
    expect(rowOf(html, "cy")).toContain("Cy Chen already has an event type at /intro.");
    expect(rowOf(html, "cy")).toContain("Take over /intro");
    expect(html).toMatch(/id="assign-cy"[^>]*aria-checked="false"|aria-checked="false"[^>]*id="assign-cy"/);
  });

  it("is not named when a save wouldn't give them a copy anyway", () => {
    expect(render({ status: "idle" }, { assigned: ["bob"], known })).not.toContain("already has");
    expect(render({ status: "idle" }, { assignAll: true, target: ["bob"], known })).not.toContain("already has");
  });

  it("is named once ticked, without a save first", () => {
    expect(rowOf(render({ status: "idle" }, { assigned: ["bob", "cy"], known }), "cy")).toContain("Take over /intro");
  });
});

describe("what the next save changes, said before saving", () => {
  it("how many members get a copy, leaving out one in the way of the address", () => {
    const html = render({ status: "idle" }, { assignAll: true, copies: [], known: [{ userId: "cy", slug: "intro", newSlug: "intro-personal" }] });
    expect(html).toContain("Saving gives 1 member a copy.");
    expect(render({ status: "idle" }, { assignAll: true, copies: [] })).toContain("Saving gives 2 members a copy.");
  });

  it("how many lose theirs, and that one with upcoming bookings is kept", () => {
    const html = render({ status: "idle" }, { assignAll: true, target: [], copies: ["bob"] });
    expect(html).toContain("Saving removes 1 member’s copy. A copy with upcoming bookings is kept as a personal event type instead.");
    expect(render({ status: "idle" }, { assigned: [], copies: ["bob", "cy"] })).toContain("Saving removes 2 members’ copies.");
  });

  it("nothing when nothing changes", () => {
    const html = render({ status: "idle" }, { assignAll: true, copies: ["bob", "cy"] });
    expect(html).not.toContain("Saving");
    expect(html).not.toContain("data-assignment-change");
  });

  it("in German", () => {
    const html = render({ status: "idle" }, { assignAll: true, target: ["cy"], copies: ["bob"], locale: "de" });
    expect(html).toContain("Beim Speichern erhält 1 Mitglied eine Kopie.");
    expect(html).toContain("Beim Speichern wird die Kopie von 1 Mitglied entfernt. Eine Kopie mit anstehenden Buchungen bleibt stattdessen als persönliche Terminart erhalten.");
  });
});

describe("switching every team member off", () => {
  it("keeps today's members ticked, and those it was about to give a copy, but not one in the way", () => {
    const known = [{ userId: "dee", slug: "intro", newSlug: "intro-personal" }];
    expect([...tickedWhenSwitchedOff(["bob"], new Set(["bob", "cy", "dee"]), known)].sort()).toEqual(["bob", "cy"]);
    // A member the filter no longer lets through still has a copy: they stay ticked.
    expect([...tickedWhenSwitchedOff(["bob", "cy"], new Set(["bob"]), [])].sort()).toEqual(["bob", "cy"]);
  });
});

describe("the switch and its filter on the Assignment screen", () => {
  const attributes = [{ id: "dept", name: "Department", type: "single_select" as const, options: [{ id: "s", value: "Sales" }, { id: "p", value: "Support" }] }];
  const filter = { match: "all" as const, conditions: [{ attributeId: "dept", operator: "in" as const, value: { kind: "options" as const, optionIds: ["s"] } }] };
  function panel(props: Partial<Parameters<typeof ManagedPanel>[0]>, locale: "en" | "de" = "en") {
    const messages = locale === "de" ? { teams: deTeams, attributes: deAttributes, routingForms: deRouting } : { teams: enTeams, attributes: enAttributes, routingForms: enRouting };
    return renderToStaticMarkup(
      <NextIntlClientProvider locale={locale} messages={messages}>
        <ManagedPanel members={members} assignees={[]} lockedFields={[]} action={async (s) => s} {...props} />
      </NextIntlClientProvider>,
    );
  }

  it("has the Hosts panel's switch, worded for copies", () => {
    const html = panel({});
    expect(html).toContain("Assign all team members");
    expect(html).toContain('id="assign-all"');
    expect(html).toContain("Every team member gets a copy, including people who join later.");
    expect(html).not.toContain("Attribute filter");
  });

  it("on, it offers the attribute filter when the team has attributes", () => {
    expect(panel({ assignAll: true })).not.toContain("Attribute filter");
    const html = panel({ assignAll: true, attributes });
    expect(html).toContain("Attribute filter");
    expect(html).toContain("Only members whose attributes match get a copy. Without a condition, every team member does.");
    expect(html).toContain("Add condition");
  });

  it("with a filter, it says so, shows the condition, and ticks only the members it lets through", () => {
    const html = panel({ assignAll: true, attributes, filter, memberValues: { bob: { dept: { optionIds: ["s"], value: null } } } });
    expect(html).toContain("Every team member who matches the filter gets a copy, including people who join later.");
    // The condition's options, the one it names ticked (Radix draws a select's chosen value only once mounted).
    expect(html).toMatch(/id="assignee-filter-c0-o-s"[^>]*aria-checked="true"|aria-checked="true"[^>]*id="assignee-filter-c0-o-s"/);
    expect(html).toMatch(/id="assignee-filter-c0-o-p"[^>]*aria-checked="false"|aria-checked="false"[^>]*id="assignee-filter-c0-o-p"/);
    expect(html).toMatch(/id="assign-bob"[^>]*aria-checked="true"|aria-checked="true"[^>]*id="assign-bob"/);
    expect(html).toMatch(/id="assign-cy"[^>]*aria-checked="false"|aria-checked="false"[^>]*id="assign-cy"/);
    expect(html).toContain("Saving gives 1 member a copy.");
  });

  describe("when the attributes the stored filter names were deleted", () => {
    const payloadOf = (html: string) =>
      JSON.parse((html.match(/name="payload" value="([^"]*)"/)?.[1] ?? "").replace(/&quot;/g, '"').replace(/&amp;/g, "&")) as {
        assigneeFilter: unknown;
      };
    const onGone = { match: "all" as const, conditions: [{ attributeId: "gone", operator: "in" as const, value: { kind: "options" as const, optionIds: ["x"] } }] };

    it("with none left, still shows the filter, says the condition's attribute was deleted, and offers to remove it", () => {
      const html = panel({ assignAll: true, attributes: [], filter: onGone });
      expect(html).toContain("Attribute filter");
      expect(html).toContain("This condition uses an attribute that was deleted. Remove it.");
      expect(html).not.toContain("pick another attribute");
      expect(html).toMatch(/<button[^>]*>(<svg[^]*?<\/svg>)?Remove condition<\/button>/);
      expect(html).not.toContain("Add condition");
      // Until it is removed, a save sends it as it is.
      expect(payloadOf(html).assigneeFilter).toEqual(onGone);
    });

    it("removed (the editor's Remove condition gives no filter), the section goes and a save sends no filter", () => {
      const html = panel({ assignAll: true, attributes: [], filter: null });
      expect(html).not.toContain("Attribute filter");
      expect(html).not.toContain("was deleted");
      expect(html).not.toContain("Add condition");
      expect(payloadOf(html).assigneeFilter).toBeNull();
    });

    it("with another left, says so only on the condition that names the deleted one", () => {
      const html = panel({ assignAll: true, attributes, filter: { match: "all", conditions: [...filter.conditions, ...onGone.conditions] } });
      expect(html.match(/was deleted/g) ?? []).toHaveLength(1);
      expect(html).toContain("This condition uses an attribute that was deleted. Remove it, or pick another attribute.");
      const deleted = html.indexOf("was deleted");
      expect(html.indexOf('id="assignee-filter-c1-attribute"')).toBeLessThan(deleted);
      expect(html.indexOf('id="assignee-filter-c0-attribute"')).toBeLessThan(html.indexOf('id="assignee-filter-c1-attribute"'));
    });
  });

  it("in German", () => {
    const html = panel({ assignAll: true, attributes, filter }, "de");
    expect(html).toContain("Alle Teammitglieder zuweisen");
    expect(html).toContain("Attributfilter");
    expect(html).toContain("Optionen");
    expect(html).toContain("Bedingung hinzufügen");
  });
});

describe("the editor's Save, when the screen says a save changes something", () => {
  const form = (owed: boolean) =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={{ teams: enTeams }}>
        <PayloadForm action={async (s) => s} payload={{ a: 1 }} submitLabel="Save" editorExtra owed={owed} />
      </NextIntlClientProvider>,
    );
  it("sends the assignments though nothing in them changed (a take-over agreed, a copy the settings no longer give)", () => {
    expect(form(true)).toContain("data-dirty");
    expect(form(false)).not.toContain("data-dirty");
  });
});
