import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { idle } from "@/lib/actions";
import { MESSAGES } from "@/lib/i18n/messages";
import { DEFAULT_EVENT_TYPE } from "../schemas";
import { AvailabilityFields } from "./fields/setup";
import { type EditorConfig, EditorStateProvider, type ScheduleOption } from "./state";

vi.mock("next/navigation", async (orig) => ({ ...(await orig<typeof import("next/navigation")>()), useRouter: () => ({ replace: () => {}, refresh: () => {}, push: () => {} }) }));

/** A team event type's Availability section (TEAM-016): each host's own hours, or one of the team's schedules. */
const TEAM: EditorConfig = {
  team: true,
  isNew: false,
  profileUrl: "https://meet.example.com/team/support",
  hostName: "Support",
  schedules: [],
  calendars: [],
  connections: [],
  meetingServerName: null,
  paymentsAvailable: false,
  weekStart: 1,
  bookingTarget: null,
  captcha: false,
  teamSchedulesHref: "/teams/t1?tab=availability",
};
const HOURS: ScheduleOption = { id: "s1", name: "Support hours", isDefault: false, timeZone: "Europe/Berlin", rules: [{ weekday: 1, start: "10:00", end: "12:00" }], href: "/teams/t1/schedules/s1" };

const render = (config: Partial<EditorConfig>, scheduleId: string | null = null) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={MESSAGES.en}>
      <EditorStateProvider
        initial={{ ...DEFAULT_EVENT_TYPE, title: "Intro", slug: "intro", scheduleId }}
        calendarSettings={{ conflictCalendarIds: [], destinationCalendarId: null }}
        action={async () => idle}
        config={{ ...TEAM, ...config }}
      >
        <AvailabilityFields base="/teams/t1/event-types/e1" />
      </EditorStateProvider>
    </NextIntlClientProvider>,
  );
const words = (out: string) => out.replace(/<[^>]+>/g, " ").replace(/&#x27;|’/g, "'").replace(/\s+/g, " ").trim();

describe("a team event type's schedule", () => {
  it("offers the team's schedules and says what one replaces", () => {
    const out = render({ schedules: [HOURS] });
    expect(out).toContain('id="scheduleId"');
    expect(words(out)).toContain("A team schedule replaces every host's own hours. Their bookings and calendars still block times.");
    // No week drawn for own hours, and no calendars of the person: those are each host's.
    expect(out).not.toContain('data-testid="schedule-week"');
    expect(words(out)).not.toContain("Check for conflicts");
  });

  it("shows the chosen team schedule's week, edited on the team's page", () => {
    const out = render({ schedules: [HOURS] }, "s1");
    expect(out).toContain('data-testid="schedule-week"');
    expect(words(out)).toContain("10:00 – 12:00");
    expect(out).toMatch(/href="\/teams\/t1\/schedules\/s1"/);
  });

  it("points to the team's Availability when the team has no schedules", () => {
    const out = render({ schedules: [] });
    expect(out).not.toContain('id="scheduleId"');
    expect(out).toMatch(/data-testid="no-team-schedules"[^>]*>.*href="\/teams\/t1\?tab=availability"/);
  });

  it("says why a managed template has none, and offers no schedule", () => {
    const out = render({ managed: true, schedules: [HOURS] });
    expect(out).not.toContain('id="scheduleId"');
    expect(words(out)).toContain("A managed event type can't use a team schedule: each member's copy keeps their own.");
  });
});
