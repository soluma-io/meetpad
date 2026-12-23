import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { createTranslator } from "use-intl/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { TeamError, type TeamActor } from "@/features/teams/server/access";
import type { TeamTabContext } from "@/features/teams/components/team-tabs";
import type { TeamRow } from "@/features/teams/server/service";
import enForms from "@/messages/en/routing-forms.json";
import type { RoutingOverview } from "../server/overview";
import type { FormListItem } from "../server/service";

const overview = vi.hoisted(() => ({ load: vi.fn() }));

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) => createTranslator({ locale: "en", messages: { routingForms: enForms }, namespace: namespace as "routingForms" }),
}));
// The list's row controls import the server actions, which read the session.
vi.mock("server-only", () => ({}));
vi.mock("../server/overview", () => ({ loadRoutingOverview: overview.load }));

const { teamFormsTab, loadTeamForms } = await import("./team-forms-tab");
const { FormsTable } = await import("./forms-table");

const form = (id: string, teamId: string | null): FormListItem =>
  ({ id, name: `Form ${id}`, teamId, teamName: teamId ? "Robin Studio" : null, fields: [], rules: [], disabled: false }) as unknown as FormListItem;

const ALL: RoutingOverview = {
  forms: [form("mine", null), form("t1-a", "t1"), form("other", "t2"), form("t1-b", "t1")],
  titles: { et: "Team call" },
  trend: { mine: [1], "t1-a": [2], other: [3], "t1-b": [4] },
  latest: [],
};

/**
 * A database that answers `requireTeam`'s one membership read (a manager or a plain member) or
 * its team read for an admin, and records whether anything was asked.
 */
function fakeDb(rows: readonly object[]) {
  const reads: string[] = [];
  const db = {
    select: () => ({
      from: () => ({
        where: async () => {
          reads.push("read");
          return rows;
        },
      }),
    }),
  };
  return { db: db as unknown as Database, reads };
}

const manager: TeamActor = { id: "mia", role: "user" };
const member: TeamActor = { id: "max", role: "user" };
const admin: TeamActor = { id: "ada", role: "admin" };
const team = { id: "t1", name: "Robin Studio", slug: "robin" } as TeamRow;

const ctx = (db: Database, actor: TeamActor): TeamTabContext => ({
  db,
  actor,
  viewer: { admin: actor.role === "admin", manager: actor === manager, inTeam: actor !== admin },
  team,
  user: { id: actor.id, timeZone: "UTC", weekStart: 1 },
  query: {},
  appUrl: "https://cal.test",
});

beforeEach(() => {
  overview.load.mockReset();
  overview.load.mockResolvedValue(ALL);
});

describe("the team page's Routing forms tab", () => {
  it("lists only this team's forms for its manager, with their trend and the titles they route to", async () => {
    const { db } = fakeDb([{ isManager: true }]);
    const panel = await teamFormsTab(ctx(db, manager));
    const table = panel.content as ReactElement<{ forms: FormListItem[]; trend: Record<string, number[]>; titles: Record<string, string>; label: string }>;
    expect(isValidElement(table) && table.type).toBe(FormsTable);
    expect(table.props.forms.map((f) => f.id)).toEqual(["t1-a", "t1-b"]);
    expect(table.props.trend).toEqual({ "t1-a": [2], "t1-b": [4] });
    expect(table.props.titles).toEqual({ et: "Team call" });
    expect(table.props.label).toBe("Routing forms of Robin Studio");
  });

  it("lists them for an admin who is not in the team", async () => {
    const { db } = fakeDb([{ id: "t1" }]);
    const panel = await teamFormsTab(ctx(db, admin));
    expect((panel.content as ReactElement<{ forms: FormListItem[] }>).props.forms.map((f) => f.id)).toEqual(["t1-a", "t1-b"]);
  });

  it("puts \"+ Form\" in the top bar as its one primary action, opening a new form under the team", async () => {
    const { db } = fakeDb([{ isManager: true }]);
    const panel = await teamFormsTab(ctx(db, manager));
    const html = renderToStaticMarkup(panel.actions!["new-form"] as ReactElement);
    expect(html).toContain('href="/teams/t1/routing-forms/new"');
    expect(html).toContain("data-primary-action");
    expect(html).toContain(`${enForms.team.new}</span></a>`);
    expect(Object.keys(panel.actions!)).toEqual(["new-form"]);
  });

  it("opens a team's form, and its responses, under the team; one's own under Routing forms", async () => {
    const routed = (f: FormListItem): FormListItem => ({ ...f, fallback: { kind: "message", message: "Thanks" } });
    const table = await FormsTable({ forms: [routed(form("t1-a", "t1")), routed(form("mine", null))], titles: {}, trend: {}, appUrl: "https://cal.test", label: "Forms" });
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={{ routingForms: enForms }}>
        {table}
      </NextIntlClientProvider>,
    );
    expect(html).toContain('href="/teams/t1/routing-forms/t1-a"');
    expect(html).toContain('href="/routing-forms/mine"');
    expect(html).not.toContain('href="/routing-forms/t1-a');
  });

  it("names a form's response count on a phone, where the columns' headings are hidden", async () => {
    const table = await FormsTable({ forms: [{ ...form("t1-a", "t1"), fallback: { kind: "message", message: "Thanks" } } as FormListItem], titles: {}, trend: { "t1-a": [0, 2, 1] }, appUrl: "https://cal.test", label: "Forms" });
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={{ routingForms: enForms }}>
        {table}
      </NextIntlClientProvider>,
    );
    const count = html.match(/<div data-count="true"[^>]*>(.*?)<div role="img"/)?.[1] ?? "";
    expect(count).toMatch(/<span[^>]*class="[^"]*medium:hidden[^"]*"[^>]*>Responses · 30 days<\/span>/);
    expect(count).toContain(">3</span>");
  });

  it("says so when the team has no forms", async () => {
    overview.load.mockResolvedValue({ ...ALL, forms: [form("mine", null)] });
    const { db } = fakeDb([{ isManager: true }]);
    const panel = await teamFormsTab(ctx(db, manager));
    const empty = panel.content as ReactElement<{ title: string; children: string }>;
    expect(empty.props.title).toBe(enForms.team.emptyTitle);
    expect(empty.props.children).toBe(enForms.team.empty);
  });

  it("refuses a team member who does not manage the team, before reading any form", async () => {
    const { db } = fakeDb([{ isManager: false }]);
    await expect(teamFormsTab(ctx(db, member))).rejects.toEqual(new TeamError("FORBIDDEN"));
    await expect(loadTeamForms(db, member, "t1", 0)).rejects.toBeInstanceOf(TeamError);
    expect(overview.load).not.toHaveBeenCalled();
  });

  it("refuses someone not in the team as if it did not exist", async () => {
    const { db } = fakeDb([]);
    await expect(loadTeamForms(db, member, "t1", 0)).rejects.toEqual(new TeamError("NOT_FOUND"));
    expect(overview.load).not.toHaveBeenCalled();
  });
});
