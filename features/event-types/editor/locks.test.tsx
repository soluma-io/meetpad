import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LOCKABLE_FIELDS } from "@/features/teams/schemas";
import { lockedKeys } from "@/features/teams/managed";
import { MESSAGES } from "@/lib/i18n/messages";
import { idle } from "@/lib/actions";
import { DEFAULT_EVENT_TYPE, type EventTypeFormInput } from "../schemas";
import { AppearanceFields, BookingFormFields, ConfirmationFields } from "./fields/booking";
import { LimitsSectionFields, PrivacyFields, RescheduleFields } from "./fields/policies";
import { BasicsFields } from "./fields/setup";
import type { SectionKey } from "./sections";
import { type EditorConfig, EditorStateProvider, Section } from "./state";

const CONFIG: EditorConfig = {
  team: false,
  isNew: false,
  profileUrl: "https://meet.example.com/mona",
  hostName: "Mona",
  schedules: [],
  calendars: [],
  connections: [],
  meetingServerName: null,
  paymentsAvailable: false,
  weekStart: 1,
  bookingTarget: null,
  captcha: false,
};

/** Every setting a template can lock shows its control: the optional ones are on. */
const FORM: EventTypeFormInput = {
  ...DEFAULT_EVENT_TYPE,
  title: "Site visit",
  slug: "site-visit",
  extraDurations: [60],
  locations: [{ kind: "link", value: "https://call.example.com" }],
  questions: [{ key: "topic", type: "short_text", label: "Topic", placeholder: null, required: false, hidden: false, options: [], condition: null }],
  horizonType: "rolling_days",
  requiresConfirmation: true,
  redirectUrl: "https://example.com/thanks",
  emailDomainRule: { mode: "allow", domains: ["example.com"] },
};

const SECTIONS: [SectionKey, ReactNode][] = [
  ["basics", <BasicsFields key="b" />],
  ["booking-form", <BookingFormFields key="f" />],
  ["confirmation", <ConfirmationFields key="c" />],
  ["appearance", <AppearanceFields key="a" />],
  ["limits", <LimitsSectionFields key="l" />],
  ["reschedule", <RescheduleFields key="r" />],
  ["privacy", <PrivacyFields key="p" />],
];

const render = (lockedFields: readonly string[] | null, form: EventTypeFormInput = FORM, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} timeZone="UTC" messages={MESSAGES[locale]}>
      <EditorStateProvider
        initial={form}
        calendarSettings={{ conflictCalendarIds: [], destinationCalendarId: null }}
        action={async () => idle}
        config={{ ...CONFIG, ...(lockedFields ? { locks: { team: "Field Crew", keys: [...lockedKeys(lockedFields)] } } : {}) }}
      >
        {SECTIONS.map(([key, fields]) => (
          <Section key={key} id={key} current={null} title={key}>
            {fields}
          </Section>
        ))}
      </EditorStateProvider>
    </NextIntlClientProvider>,
  );

/** The form's controls: every input, text box and button but Copy URL, by its tag. */
const controls = (html: string) => (html.match(/<(?:input|textarea|button)\b[^>]*>/g) ?? []).filter((tag) => !/type="hidden"|aria-hidden="true"/.test(tag));
const byId = (html: string, id: string) => {
  const tag = controls(html).find((c) => c.includes(` id="${id}"`));
  if (!tag) throw new Error(`no control #${id}`);
  return tag;
};
const isOff = (tag: string) => tag.includes(' disabled=""') && tag.includes(' data-locked=""');
const reasons = (html: string) => [...html.matchAll(/<p id="([^"]+)" data-locked-reason/g)].map((m) => m[1]);

describe("the settings a team's template locks, on a member's copy", () => {
  it("are off, each described by its section's one reason, and the member's own stay on", () => {
    const html = render(["durations"]);
    for (const [id, section] of [["duration-minutes", "basics"], ["multipleDurations", "basics"], ["extra-60", "basics"], ["interval", "limits"]] as const) {
      expect(isOff(byId(html, id)), id).toBe(true);
      expect(byId(html, id), id).toMatch(new RegExp(`aria-describedby="[^"]*\\b${section}-locked"`));
    }
    for (const id of ["title", "description", "newLocation", "bufferBefore", "maxGuests", "requiresConfirmation"]) expect(byId(html, id), id).not.toContain("disabled=");
    expect(reasons(html)).toEqual(["basics-locked", "limits-locked"]);
    expect(html).toContain("Set by the team’s template. Field Crew’s managers can change it.");
  });

  it("says why in German too", () => {
    expect(render(["timing"], FORM, "de")).toContain("Von der Vorlage des Teams festgelegt. Die Manager von Field Crew können das ändern.");
  });

  it("are only the URL when the template locks nothing: every copy keeps the template's address", () => {
    const off = controls(render([])).filter((c) => c.includes("data-locked"));
    expect(off).toHaveLength(1);
    expect(off[0]).toContain('id="slug"');
  });

  it("are every control of a locked group when the template locks everything, and nothing else", () => {
    const own = ["destinationCalendarId", "maxActiveBookingsPerBooker", "linkOnly"];
    const ranges: EventTypeFormInput = { ...FORM, horizonType: "date_range", rangeStart: "2027-01-01", rangeEnd: "2027-02-01" };
    for (const form of [FORM, ranges]) {
      const html = render(Object.keys(LOCKABLE_FIELDS), form);
      const on = controls(html).filter((c) => !isOff(c));
      // Copying the link works on; the member's own settings do too.
      const left = on.filter((c) => !c.includes('aria-label="Copy link"')).map((c) => / id="([^"]+)"/.exec(c)?.[1] ?? c);
      expect(left.toSorted()).toEqual(own.filter((id) => html.includes(` id="${id}"`)).toSorted());
      expect(left).toContain("maxActiveBookingsPerBooker");
      expect(reasons(html)).toEqual(SECTIONS.map(([key]) => `${key}-locked`));
    }
  });

  it("keep the hint they had beside the reason", () => {
    expect(byId(render(["confirmation"]), "requiresConfirmation")).toContain('aria-describedby="requiresConfirmation-hint privacy-locked"');
  });

  it("are none on an event type that is no copy, the team's template included", () => {
    const html = render(null);
    expect(html).not.toContain("data-locked");
    expect(byId(html, "slug")).not.toContain("disabled=");
  });
});
