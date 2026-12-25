import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import deTeams from "@/messages/de/teams.json";
import enTeams from "@/messages/en/teams.json";
import type { ManagedState } from "../schemas";
import { Assignees } from "./managed-panel";

const members = [
  { userId: "bob", name: "Bob Berg" },
  { userId: "cy", name: "Cy Chen" },
];
const clash: ManagedState = {
  status: "error",
  message: "Please fix the highlighted fields.",
  clashes: [{ userId: "cy", slug: "intro", newSlug: "intro-personal" }],
};

function render(state: ManagedState, opts: { assigned?: string[]; assignAll?: boolean; filtered?: boolean; locale?: "en" | "de" } = {}) {
  const locale = opts.locale ?? "en";
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={{ teams: locale === "de" ? deTeams : enTeams }}>
      <Assignees
        state={state}
        members={members}
        assigned={new Set(opts.assigned ?? ["bob", "cy"])}
        assignAll={opts.assignAll ?? false}
        filtered={opts.filtered ?? false}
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

  it("says when every team member is assigned outside this screen, and its boxes can't change it", () => {
    const html = render({ status: "idle" }, { assignAll: true });
    expect(html).toContain("Every team member gets a copy, including people who join later.");
    const boxes = html.match(/<button[^>]*id="assign-[a-z]+"[^>]*>/g) ?? [];
    expect(boxes).toHaveLength(2);
    for (const box of boxes) expect(box).toContain('disabled=""');
    expect(render({ status: "idle" }, { assignAll: true, filtered: true })).toContain("Every team member who matches the filter gets a copy");
    expect(render({ status: "idle" })).not.toContain("Every team member");
  });
});
