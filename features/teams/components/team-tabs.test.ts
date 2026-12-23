import { NextIntlClientProvider } from "next-intl";
import { type ComponentProps, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import deTeams from "@/messages/de/teams.json";
import deUi from "@/messages/de/ui.json";
import enTeams from "@/messages/en/teams.json";
import enUi from "@/messages/en/ui.json";
import { idle } from "@/lib/actions";
import { TeamSettings } from "./team-settings";
import {
  movedTabHref,
  settingsSections,
  showsJoinLine,
  TAB_ICONS,
  TAB_KEYS,
  tabActions,
  tabFrom,
  TEAM_TABS,
  teamTabHref,
  teamTabs,
  teamWebhooksHref,
  type TeamViewer,
} from "./team-tabs";

const admin: TeamViewer = { admin: true, manager: false, inTeam: false };
const adminInTeam: TeamViewer = { admin: true, manager: false, inTeam: true };
const manager: TeamViewer = { admin: false, manager: true, inTeam: true };
const member: TeamViewer = { admin: false, manager: false, inTeam: true };

const SIX = ["event-types", "routing-forms", "workflows", "members", "availability", "settings"];

describe("the team page's tabs", () => {
  it("gives an admin and a manager the same six tabs: the work, the people, then the configuration", () => {
    expect(teamTabs(admin)).toEqual(SIX);
    expect(teamTabs(adminInTeam)).toEqual(SIX);
    expect(teamTabs(manager)).toEqual(SIX);
  });

  it("gives nobody else a tab (the page itself is a 404 for them)", () => {
    expect(teamTabs(member)).toEqual([]);
  });

  it("names and draws every tab, each with its own glyph", () => {
    for (const tab of TEAM_TABS) {
      expect(enTeams.page.tabs[TAB_KEYS[tab]]).toBeTruthy();
      expect(deTeams.page.tabs[TAB_KEYS[tab]]).toBeTruthy();
    }
    expect(new Set(TEAM_TABS.map((tab) => TAB_ICONS[tab])).size).toBe(TEAM_TABS.length);
  });

  it("reads the tab from the address, Event types when none or an unknown one is named", () => {
    expect(tabFrom(undefined)).toBe("event-types");
    expect(tabFrom("webhooks")).toBe("event-types");
    expect(tabFrom("settings")).toBe("settings");
    expect(teamTabHref("t1", "event-types")).toBe("/teams/t1");
    expect(teamTabHref("t1", "routing-forms")).toBe("/teams/t1?tab=routing-forms");
  });

  it("opens Availability for an old link to Schedules, with the rest of its address kept", () => {
    expect(tabFrom("schedules")).toBe("availability");
    expect(movedTabHref("t1", { tab: "schedules" })).toBe("/teams/t1?tab=availability");
    expect(movedTabHref("t1", { tab: "schedules", schedule: "new" })).toBe("/teams/t1?tab=availability&schedule=new");
  });

  it("opens Settings at Member attributes for an old link to Attributes, with the rest of its address kept", () => {
    expect(tabFrom("attributes")).toBe("settings");
    expect(movedTabHref("t1", { tab: "attributes" })).toBe("/teams/t1?tab=settings#member-attributes");
    expect(movedTabHref("t1", { tab: "attributes", attributes: "import" })).toBe("/teams/t1?tab=settings&attributes=import#member-attributes");
  });

  it("leaves every address that names a tab of today, or none, where it is", () => {
    for (const tab of [...TEAM_TABS, "webhooks", undefined]) expect(movedTabHref("t1", { tab })).toBeNull();
  });
});

describe("the top bar", () => {
  it("gives an admin \"+ Member\" on Members, and a manager none", () => {
    expect(tabActions(admin, "members")).toEqual(["add-member"]);
    for (const tab of TEAM_TABS) expect(tabActions(manager, tab)).not.toContain("add-member");
  });

  it("puts at most one action in the top bar on every tab", () => {
    for (const viewer of [admin, adminInTeam, manager]) for (const tab of TEAM_TABS) expect(tabActions(viewer, tab).length).toBeLessThanOrEqual(1);
  });

  it("gives both the actions that run how the team works", () => {
    for (const viewer of [admin, manager]) {
      expect(tabActions(viewer, "event-types")).toEqual(["new-event-type"]);
      expect(tabActions(viewer, "availability")).toEqual(["new-schedule"]);
      expect(tabActions(viewer, "routing-forms")).toEqual(["new-form"]);
      expect(tabActions(viewer, "workflows")).toEqual(["new-workflow"]);
      expect(tabActions(viewer, "settings")).toEqual([]);
    }
  });

  it("offers Add me to an admin who is not in the team, and to nobody else", () => {
    expect(showsJoinLine(admin)).toBe(true);
    expect(showsJoinLine(adminInTeam)).toBe(false);
    expect(showsJoinLine(manager)).toBe(false);
  });
});

describe("the Settings tab", () => {
  it("gives an admin every section, Danger zone last", () => {
    expect(settingsSections(admin)).toEqual(["name-url", "logo-colour", "private", "limits", "member-attributes", "webhooks", "danger"]);
  });

  it("gives a manager the limits and the member attributes only", () => {
    expect(settingsSections(manager)).toEqual(["limits", "member-attributes"]);
    expect(settingsSections(member)).toEqual([]);
  });

  it("links an admin to the team's webhooks under Administration > Integrations", () => {
    expect(teamWebhooksHref("t1")).toBe("/settings/integrations?tab=webhooks&scope=team:t1");
  });

  const render = (viewer: TeamViewer, locale: "en" | "de" = "en") => {
    const action = async () => idle;
    const node: ReactNode = createElement(TeamSettings, {
      viewer,
      teamId: "t1",
      identity: { name: "Acme", slug: "acme", logoUrl: "", brandColor: "", isPrivate: false },
      limits: { bookingLimits: { day: 3 }, durationLimits: {} },
      update: viewer.admin ? action : undefined,
      saveLimits: action,
      remove: viewer.admin ? action : undefined,
      appUrl: "https://cal.example.com",
      memberAttributes: createElement("p", null, "The member attributes"),
    });
    return renderToStaticMarkup(
      createElement(
        NextIntlClientProvider,
        // The children come as the third argument.
        { locale, messages: { teams: locale === "en" ? enTeams : deTeams, ui: locale === "en" ? enUi : deUi } } as ComponentProps<typeof NextIntlClientProvider>,
        node,
      ),
    );
  };

  it("draws an admin's identity fields, limits, member attributes, webhooks link and Delete, in that order", () => {
    const html = render(admin);
    // The member attributes come after the form: they are changed in their own sheet and page, not by its Save.
    const order = ["Name and URL", "Logo and color", "Private team", "Bookings per host", "</form>", "The member attributes", "Webhooks for this team", "Danger zone", "Delete team"];
    const at = order.map((text) => html.indexOf(text));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).toContain('href="/settings/integrations?tab=webhooks&amp;scope=team:t1"');
    expect(html).toContain('id="name"');
    expect(html).toContain('id="slug"');
  });

  it("draws a manager's limits and member attributes, and nothing of what the team is", () => {
    const html = render(manager);
    expect(html.indexOf("The member attributes")).toBeGreaterThan(html.indexOf("</form>"));
    expect(html).toContain("Bookings per host");
    expect(html).toContain('value="3"');
    for (const absent of ['id="name"', 'id="slug"', 'id="logoUrl"', 'id="brandColor"', 'id="isPrivate"', "Webhooks", "Danger zone", "Delete team"]) {
      expect(html).not.toContain(absent);
    }
  });

  it("speaks German", () => {
    const html = render(admin, "de");
    expect(html).toContain("Name und URL");
    expect(html).toContain("Webhooks für dieses Team");
  });
});
