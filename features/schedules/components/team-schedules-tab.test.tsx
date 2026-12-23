import { createTranslator, NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import deAvailability from "@/messages/de/availability.json";
import deCommon from "@/messages/de/common.json";
import deShell from "@/messages/de/shell.json";
import deTeamSchedules from "@/messages/de/team-schedules.json";
import deTeams from "@/messages/de/teams.json";
import deUi from "@/messages/de/ui.json";
import enAvailability from "@/messages/en/availability.json";
import enCommon from "@/messages/en/common.json";
import enShell from "@/messages/en/shell.json";
import enTeamSchedules from "@/messages/en/team-schedules.json";
import enTeams from "@/messages/en/teams.json";
import enUi from "@/messages/en/ui.json";
import type { Database } from "@/db/client";
import { TeamError, type TeamActor } from "@/features/teams/server/access";
import type { TeamTabContext } from "@/features/teams/components/team-tabs";
import type { ScheduleView } from "../server/service";

const MESSAGES = {
  en: { teams: enTeams, teamSchedules: enTeamSchedules, availability: enAvailability, common: enCommon, shell: enShell, ui: enUi },
  de: { teams: deTeams, teamSchedules: deTeamSchedules, availability: deAvailability, common: deCommon, shell: deShell, ui: deUi },
};

const { state, list, view, created } = vi.hoisted(() => ({
  state: { locale: "en" as "en" | "de", pathname: "/teams/t1/schedules/s1" },
  list: vi.fn(),
  view: vi.fn(),
  created: vi.fn(async (_teamId: string, _formData: FormData) => {}),
}));

vi.mock("next-intl/server", () => ({
  getLocale: async () => state.locale,
  getTranslations: async (namespace: string) => createTranslator({ locale: state.locale, messages: MESSAGES[state.locale], namespace: namespace as never }),
}));
// The sheet's close button reads the router; a static render has none mounted.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
  usePathname: () => state.pathname,
}));
// The top bar's hamburger needs the shell around it; it plays no part here.
vi.mock("@/components/shell/menu-button", () => ({ MenuButton: () => null }));
// Menus and the confirm dialog drawn open, so a static render shows what they hold.
vi.mock("@/components/ui/dropdown-menu", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    DropdownMenu: Pass,
    DropdownMenuTrigger: Pass,
    DropdownMenuContent: Pass,
    DropdownMenuItem: ({ children }: { children?: ReactNode }) => <div role="menuitem">{children}</div>,
    DropdownMenuSeparator: () => <hr />,
  };
});
vi.mock("@/components/ui/alert-dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    AlertDialog: Pass,
    AlertDialogContent: Pass,
    AlertDialogHeader: Pass,
    AlertDialogTitle: Pass,
    AlertDialogDescription: ({ children }: { children?: ReactNode }) => <p data-confirm>{children}</p>,
    AlertDialogFooter: Pass,
    AlertDialogCancel: Pass,
    AlertDialogAction: Pass,
  };
});
vi.mock("../server/team-schedules", () => ({ listTeamSchedules: list }));
vi.mock("../server/service", () => ({ getTeamScheduleView: view }));
vi.mock("../server/team-actions", () => ({ createTeamScheduleAction: created }));

const { newTeamScheduleHref, teamAvailabilityHref, teamEditorPlace, teamSchedulesSection, TeamSchedulesList } = await import("./team-schedules-tab");
const { ScheduleEditor } = await import("./schedule-editor");

const WEEKDAYS = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start: "09:00", end: "17:00" }));
const SCHEDULES: ScheduleView[] = [
  { id: "s1", name: "Support hours", timeZone: "America/New_York", isDefault: false, rules: WEEKDAYS, overrides: [] },
  { id: "s2", name: "Weekend desk", timeZone: "Europe/Berlin", isDefault: false, rules: [{ weekday: 6, start: "10:00", end: "14:00" }], overrides: [] },
];

const ctx = (query: Record<string, string | undefined> = {}, actor: TeamActor = { id: "boss", role: "user" }): TeamTabContext => ({
  db: {} as Database,
  actor,
  viewer: { admin: false, manager: true, inTeam: true },
  team: { id: "t1", name: "Support", slug: "support" } as TeamTabContext["team"],
  user: { id: "boss", timeZone: "Europe/Berlin", weekStart: 1 },
  query,
  appUrl: "https://cal.test",
});

const render = (node: ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={state.locale} messages={MESSAGES[state.locale]} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );

beforeEach(() => {
  state.locale = "en";
  list.mockReset().mockResolvedValue(SCHEDULES.map(({ id, name, timeZone, isDefault }) => ({ id, name, timeZone, isDefault })));
  view.mockReset().mockImplementation(async (_db: unknown, _teamId: string, id: string) => SCHEDULES.find((s) => s.id === id) ?? null);
  created.mockClear();
});

describe("the Schedules section of the Availability tab", () => {
  it("lists the team's schedules with their hours and time zone, each row opening its editor", async () => {
    const panel = await teamSchedulesSection(ctx());
    expect(list).toHaveBeenCalledWith(expect.anything(), { id: "boss", role: "user" }, "t1");
    const html = render(panel.content);
    expect(html).toMatch(/<h2[^>]*>Schedules<\/h2>/);
    expect(html).toContain('aria-label="Team schedules"');
    expect(html).toContain("Support hours");
    expect(html).toContain("Mon – Fri · 09:00 – 17:00");
    expect(html).toContain("America/New York");
    expect(html).toContain('href="/teams/t1/schedules/s1"');
    expect(html).toContain('aria-label="Open Support hours"');
    expect(html).toContain('href="/teams/t1/schedules/s2"');
    expect(html).toContain("Sat · 10:00 – 14:00");
  });

  it("puts + Schedule in the top bar, opening the tab's sheet", async () => {
    const panel = await teamSchedulesSection(ctx());
    expect(Object.keys(panel.actions ?? {})).toEqual(["new-schedule"]);
    const bar = render(panel.actions!["new-schedule"]);
    expect(bar).toContain('href="/teams/t1?tab=availability&amp;schedule=new"');
    expect(bar).toContain("Schedule");
    expect(bar).toContain("data-primary-action");
    expect(panel.sheet).toBeUndefined();
  });

  it("opens the New schedule sheet with a name, the viewer's time zone and Create in its footer", async () => {
    const panel = await teamSchedulesSection(ctx({ tab: "availability", schedule: "new" }));
    const sheet = render(panel.sheet);
    expect(sheet).toContain('data-shell="sheet"');
    expect(sheet).toContain('aria-label="New schedule"');
    expect(sheet).toContain('id="new-team-schedule-form"');
    expect(sheet).toContain('name="name"');
    expect(sheet).toContain("Europe/Berlin");
    expect(sheet).toMatch(/data-shell="sheet-foot"[^]*form="new-team-schedule-form"[^]*Create/);
    expect(sheet).toContain('href="/teams/t1?tab=availability"');
  });

  it("creates through the team's action, bound to this team", async () => {
    const panel = await teamSchedulesSection(ctx({ schedule: "new" }));
    const form = new FormData();
    const sheet = panel.sheet as { props: { children: { props: { action: (f: FormData) => Promise<void> } } } };
    await sheet.props.children.props.action(form);
    expect(created).toHaveBeenCalledWith("t1", form);
  });

  it("says so in one quiet line when the team has none", async () => {
    list.mockResolvedValue([]);
    const html = render((await teamSchedulesSection(ctx())).content);
    expect(html).toContain("No team schedules yet.");
    expect(html).not.toContain('role="row" class="relative');
    expect(html).toContain("data-section-add");
  });

  it("has its add button on its heading's line, opening the same sheet as the top bar's", async () => {
    const html = render((await teamSchedulesSection(ctx())).content);
    expect(html).toMatch(/data-section-head[^>]*><h2[^>]*>Schedules<\/h2><a [^>]*href="\/teams\/t1\?tab=availability&amp;schedule=new"/);
  });

  it("is refused to someone who may not manage the team: the page answers it", async () => {
    list.mockRejectedValue(new TeamError("FORBIDDEN"));
    await expect(teamSchedulesSection(ctx({}, { id: "member", role: "user" }))).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(view).not.toHaveBeenCalled();
  });

  it("reads in German", async () => {
    state.locale = "de";
    const panel = await teamSchedulesSection(ctx({ schedule: "new" }));
    const html = render(panel.content);
    expect(html).toContain("Team-Zeitpläne");
    expect(html).toContain("Mo – Fr · 09:00 – 17:00");
    expect(html).toContain('aria-label="Support hours öffnen"');
    expect(render(panel.actions!["new-schedule"])).toContain("Zeitplan");
    expect(render(panel.sheet)).toContain("Erstellen");
  });
});

describe("TeamSchedulesList", () => {
  it("opens the New schedule sheet without moving the members' grid off the day it shows", () => {
    const html = render(<TeamSchedulesList teamId="t1" rows={[]} grid={{ view: "day", date: "2026-12-24" }} />);
    expect(html).toContain('href="/teams/t1?tab=availability&amp;view=day&amp;date=2026-12-24&amp;schedule=new"');
  });

  it("pages the members' grid with the New schedule sheet still open, and closes it on the day the grid shows", () => {
    // The grid's Previous, Next, Day and Week while the sheet is open.
    expect(teamAvailabilityHref("t1", { view: "week", date: "2026-12-28", schedule: "new" })).toBe("/teams/t1?tab=availability&view=week&date=2026-12-28&schedule=new");
    expect(teamAvailabilityHref("t1", { view: "day", date: "2026-12-23", schedule: "new" })).toBe("/teams/t1?tab=availability&view=day&date=2026-12-23&schedule=new");
    // With it closed they open nothing.
    expect(teamAvailabilityHref("t1", { view: "day", date: "2026-12-23" })).toBe("/teams/t1?tab=availability&view=day&date=2026-12-23");
    expect(teamAvailabilityHref("t1", {})).toBe("/teams/t1?tab=availability");
    expect(teamAvailabilityHref("t1", { view: "day", date: "2026-12-23", timeOff: "u 2" })).toBe("/teams/t1?tab=availability&view=day&date=2026-12-23&timeOff=u%202");
    // `entry` comes last, so an entry's id can be put after it; without a member it means nothing.
    expect(teamAvailabilityHref("t1", { timeOff: "u2", entry: "" })).toBe("/teams/t1?tab=availability&timeOff=u2&entry=");
    expect(teamAvailabilityHref("t1", { timeOff: "u2", entry: "new" })).toBe("/teams/t1?tab=availability&timeOff=u2&entry=new");
    expect(teamAvailabilityHref("t1", { entry: "new" })).toBe("/teams/t1?tab=availability");
    expect(newTeamScheduleHref("t1", { view: "day", date: "2026-12-23" })).toBe(teamAvailabilityHref("t1", { view: "day", date: "2026-12-23", schedule: "new" }));
  });

  it("cuts each cell with its full text as a tooltip and keeps only the name on a phone", () => {
    const html = render(<TeamSchedulesList teamId="t1" rows={[{ id: "s1", name: "Support hours", timeZone: "Asia/Ho_Chi_Minh", hours: "Mon – Fri · 09:00 – 17:00" }]} />);
    expect(html).toContain('title="Support hours"');
    expect(html).toContain('title="Asia/Ho Chi Minh"');
    expect(html.match(/max-medium:hidden/g)?.length).toBeGreaterThanOrEqual(4);
  });
});

describe("the schedule editor", () => {
  const editor = (team?: Parameters<typeof ScheduleEditor>[0]["team"], setDefault?: () => Promise<void>) =>
    render(
      <ScheduleEditor
        initial={{ name: "Support hours", timeZone: "UTC", rules: WEEKDAYS, overrides: [] }}
        isDefault={false}
        timeZones={["UTC"]}
        weekStart={1}
        eventTypeCount={2}
        action={async () => ({ status: "idle" })}
        setDefault={setDefault}
        remove={async () => {}}
        team={team}
      />,
    );
  const team = {
    crumbs: [{ label: "Support", href: "/teams/t1?tab=availability" }],
    deleteBody: "Team event types that use this schedule go back to each host's own hours.",
    listHref: "/teams/t1?tab=availability",
  };

  it("on a team schedule: Teams / the team / the schedule, no default to set, Save in the footer", () => {
    state.pathname = "/teams/t1/schedules/s1";
    const html = editor(team);
    expect(html).toContain('data-icon="teams"');
    expect(html).toMatch(/<h1[^>]*><a [^>]*href="\/teams"[^>]*>Teams<\/a><\/h1>.*href="\/teams\/t1\?tab=availability"[^>]*>Support<\/a><\/span><span data-shell="crumb"[^>]*>.*Support hours<\/span>/);
    expect(html).toMatch(/aria-label="Back to Support"[^>]*href="\/teams\/t1\?tab=availability"|href="\/teams\/t1\?tab=availability"[^>]*aria-label="Back to Support"/);
    expect(html).not.toContain("schedule=new");
    expect(html).not.toContain("/availability");
    expect(html).not.toContain("Make default");
    expect(html).not.toContain("Troubleshooter");
    expect(html).toMatch(/data-shell="save-footer"[^]*form="schedule-form"[^]*Save/);
    // Cancel goes back to the team's schedules, like the back arrow.
    expect(html).toMatch(/data-save-cancel[^>]*href="\/teams\/t1\?tab=availability"|href="\/teams\/t1\?tab=availability"[^>]*data-save-cancel/);
    expect(html).toContain("go back to each host&#x27;s own hours");
    expect(html).toContain("Used by 2 event types");
  });

  it("on a person's own schedule: Availability / <name>, and the ⋮ makes it the default or opens the troubleshooter", () => {
    state.pathname = "/availability/s1";
    const html = editor(undefined, async () => {});
    expect(html).toContain('data-icon="availability"');
    expect(html).toMatch(/<h1[^>]*><a [^>]*href="\/availability"[^>]*>Availability<\/a><\/h1><span data-shell="crumb"[^>]*>.*Support hours<\/span>/);
    expect(html).not.toContain("sheet=new");
    expect(html).toContain("Make default");
    expect(html).toContain('href="/availability/troubleshoot"');
    expect(html).toContain("switch to your default schedule");
  });

  it("shows the time zone as a field, each day as a switch with its hours inline, an unavailable day in words", () => {
    const html = editor(undefined, async () => {});
    expect(html).toContain('id="schedule-time-zone"');
    expect(html).toContain('aria-label="Monday available"');
    expect(html).toContain('aria-label="Monday range 1 start"');
    expect(html).toContain('aria-label="Remove Monday range 1"');
    expect(html).toContain('aria-label="Add a range to Monday"');
    expect(html).toContain('aria-label="Copy Monday’s hours to other days"');
    expect(html).toContain("Unavailable");
    expect(html).toContain("40 hours a week");
    expect(html).not.toContain("Week at a glance");
  });
});

describe("the levels of a page under a team's page", () => {
  const team = { id: "t1", name: "Support" };

  it("names the team, linking back to the item's tab, after Teams", () => {
    expect(teamEditorPlace(team, "event-types")).toEqual({ crumbs: [{ label: "Support", href: "/teams/t1" }], listHref: "/teams/t1" });
    expect(teamEditorPlace(team, "availability")).toEqual({
      crumbs: [{ label: "Support", href: "/teams/t1?tab=availability" }],
      listHref: "/teams/t1?tab=availability",
    });
  });
});
