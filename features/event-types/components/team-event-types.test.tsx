import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import commonDe from "@/messages/de/common.json";
import commonEn from "@/messages/en/common.json";
import eventTypesDe from "@/messages/de/event-types.json";
import eventTypesEn from "@/messages/en/event-types.json";
import type { MyTeamEventType } from "../server/list";

// The switch reaches the router and a server action; neither plays a part in what the row shows.
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/features/teams/server/actions", () => ({ toggleTeamEventTypeAction: async () => ({ status: "ok" }) }));

const { TeamEventTypeRow, teamRowActions } = await import("./team-event-types");
const { teamStatus } = await import("../list-view");

const item = (over: Partial<MyTeamEventType> = {}): MyTeamEventType => ({
  id: "et1",
  teamId: "t1",
  teamName: "Acme",
  teamSlug: "acme",
  slug: "stack-audit",
  title: "Stack Audit",
  schedulingType: "round_robin",
  durationMinutes: 30,
  enabled: true,
  hidden: false,
  locations: [
    { kind: "in_person", value: "Main Street 1" },
    { kind: "link", value: "https://meet.example.com/a" },
  ],
  canEdit: true,
  isHost: false,
  hosts: [],
  ...over,
});

const render = (row: MyTeamEventType, week: number, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      timeZone="UTC"
      messages={{ common: locale === "en" ? commonEn : commonDe, eventTypes: locale === "en" ? eventTypesEn : eventTypesDe }}
    >
      <TeamEventTypeRow item={row} status={teamStatus(row)} week={week} origin="https://cal.example.com" className="row" cellsClassName="cells" />
    </NextIntlClientProvider>,
  );

/** The text of each cell after the title, in order: length, where, owner, this week (a count says what it counts). */
const cells = (html: string) =>
  [...(html.match(/<div class="cells">(.*?)<\/div>/)?.[1] ?? "").matchAll(/<span[^>]*>((?:[^<]|<span[^>]*>[^<]*<\/span>)*)<\/span>/g)].map((m) =>
    m[1]!.replace(/<[^>]+>/g, ""),
  );

describe("a team's event type in the event types list", () => {
  it("shows its booking page under the title, where it takes place and this week's bookings", () => {
    const html = render(item(), 3);
    expect(html).toContain("/team/acme/stack-audit");
    expect(cells(html)).toEqual(["30 min", "Main Street 1 +1", "Acme, round robin", "3 this week"]);
  });

  it("says why there is no count when it is hidden or off, as the person's own rows do", () => {
    expect(cells(render(item({ hidden: true }), 2))[3]).toBe("by link");
    expect(cells(render(item({ enabled: false }), 2))[3]).toBe("not bookable");
  });

  it("names the kind of place when there is no address, or that there is none", () => {
    expect(cells(render(item({ locations: [{ kind: "meeting_server", value: null }] }), 0))[1]).toBe("Video call");
    expect(cells(render(item({ locations: [] }), 0))[1]).toBe("No location");
  });

  it("shows a host-only member the same line and figures, read only", () => {
    const html = render(item({ canEdit: false, isHost: true }), 1);
    expect(html).toContain("/team/acme/stack-audit");
    expect(html).toContain("You host this");
    expect(cells(html)).toEqual(["30 min", "Main Street 1 +1", "Acme, round robin", "1 this week"]);
    expect(html).not.toContain('role="switch"');
  });

  it("says a managed template has no booking page of its own, instead of a link without its prefix", () => {
    const html = render(item({ schedulingType: "managed", isHost: true }), 0);
    expect(html).toContain(eventTypesEn.list.teamNoPage);
    expect(html).not.toContain(">/stack-audit<");
    expect(html).not.toContain("/team/acme/stack-audit");
    expect(html).toContain("You host this");
    expect(render(item({ schedulingType: "managed" }), 0, "de")).toContain(eventTypesDe.list.teamNoPage);
  });

  it("reads in German", () => {
    const html = render(item({ hidden: true, locations: [{ kind: "phone_host", value: "+49 30 1234" }] }), 0, "de");
    const [, where, , week] = cells(html);
    expect(where).toBe(eventTypesDe.list.locationPhone);
    expect(week).toBe(eventTypesDe.list.weekByLink);
  });

  it("gives every row its ⋮, as the person's own rows have: a host who doesn't run the team gets one too", () => {
    for (const row of [item(), item({ canEdit: false, isHost: true })]) {
      expect(render(row, 0)).toContain('aria-label="More actions for Stack Audit"');
    }
  });
});

describe("the actions on a team event type's ⋮", () => {
  const origin = "https://cal.example.com";

  it("lets a host copy the booking page's link and open it, but not edit it", () => {
    expect(teamRowActions(item({ canEdit: false, isHost: true }), origin)).toEqual([
      { kind: "copy", url: "https://cal.example.com/team/acme/stack-audit" },
      { kind: "preview", href: "/team/acme/stack-audit" },
    ]);
  });

  it("adds Edit for those who run the team", () => {
    expect(teamRowActions(item(), origin).map((a) => a.kind)).toEqual(["copy", "preview", "edit"]);
    expect(teamRowActions(item(), origin).at(-1)).toEqual({ kind: "edit", href: "/teams/t1/event-types/et1" });
  });

  it("offers no link for a managed template: it has no booking page of its own, each member's copy does", () => {
    expect(teamRowActions(item({ schedulingType: "managed" }), origin)).toEqual([{ kind: "edit", href: "/teams/t1/event-types/et1" }]);
  });
});
