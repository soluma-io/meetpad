import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import deTeams from "@/messages/de/teams.json";
import deUi from "@/messages/de/ui.json";
import enTeams from "@/messages/en/teams.json";
import enUi from "@/messages/en/ui.json";
import { periodLimitsSchema } from "@/features/settings/schemas";
import { useSaveForm } from "@/lib/use-save-form";
import { LIMIT_MAX, limitsToValues, PERIODS, TeamLimitsSection, type TeamLimitsValue, valuesToLimits } from "./team-limits";

/** The section bound to a save form, as the team's Settings tab binds it. */
function TeamLimits({ initial }: { initial: TeamLimitsValue }) {
  const form = useSaveForm(limitsToValues(initial), async () => ({ ok: true as const }));
  return <TeamLimitsSection form={form} />;
}

const none: TeamLimitsValue = { bookingLimits: {}, durationLimits: {} };

describe("team limits as fields", () => {
  it("shows a saved limit as its number and no limit as an empty field", () => {
    const values = limitsToValues({ bookingLimits: { day: 3, year: 400 }, durationLimits: { week: 600 } });
    expect(values["bookingLimits.day"]).toBe("3");
    expect(values["bookingLimits.week"]).toBe("");
    expect(values["bookingLimits.year"]).toBe("400");
    expect(values["durationLimits.week"]).toBe("600");
    expect(values["durationLimits.day"]).toBe("");
  });

  it("reads the fields back to the same limits", () => {
    const limits: TeamLimitsValue = { bookingLimits: { day: 3, month: 40 }, durationLimits: { week: 600 } };
    expect(valuesToLimits(limitsToValues(limits))).toEqual({ ok: true, limits });
    expect(valuesToLimits(limitsToValues(none))).toEqual({ ok: true, limits: none });
  });

  it("names the first field that is not a whole number in range", () => {
    const values = limitsToValues(none);
    for (const bad of ["0", "-1", "1.5", "abc", "1e3", "5-"]) {
      expect(valuesToLimits({ ...values, "durationLimits.month": bad })).toEqual({ ok: false, field: "durationLimits.month", max: LIMIT_MAX.month });
    }
    expect(valuesToLimits({ ...values, "bookingLimits.day": "10001" })).toEqual({ ok: false, field: "bookingLimits.day", max: 10_000 });
    expect(valuesToLimits({ ...values, "bookingLimits.day": " 12 " })).toEqual({ ok: true, limits: { bookingLimits: { day: 12 }, durationLimits: {} } });
  });

  it("takes exactly what the server takes at each period's edge", () => {
    for (const period of PERIODS) {
      const max = LIMIT_MAX[period];
      expect(periodLimitsSchema.safeParse({ [period]: max }).success).toBe(true);
      expect(periodLimitsSchema.safeParse({ [period]: max + 1 }).success).toBe(false);
      const values = limitsToValues(none);
      expect(valuesToLimits({ ...values, [`bookingLimits.${period}`]: String(max) }).ok).toBe(true);
      expect(valuesToLimits({ ...values, [`bookingLimits.${period}`]: String(max + 1) }).ok).toBe(false);
    }
  });
});

describe("TeamLimits", () => {
  const render = (locale: "en" | "de", initial: TeamLimitsValue) =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale={locale} messages={{ teams: locale === "en" ? enTeams : deTeams, ui: locale === "en" ? enUi : deUi }}>
        <TeamLimits initial={initial} />
      </NextIntlClientProvider>,
    );

  it("draws a field per period for bookings and for minutes, with the saved values", () => {
    const html = render("en", { bookingLimits: { week: 5 }, durationLimits: { day: 240 } });
    expect(html).toContain("Limits");
    expect(html).toContain("Bookings per host");
    expect(html).toContain("Booked minutes per host");
    for (const kind of ["bookingLimits", "durationLimits"]) for (const period of PERIODS) expect(html).toContain(`id="${kind}.${period}"`);
    expect(html).toMatch(/id="bookingLimits\.week"[^>]*value="5"|value="5"[^>]*id="bookingLimits\.week"/);
    expect(html).toMatch(/id="durationLimits\.day"[^>]*value="240"|value="240"[^>]*id="durationLimits\.day"/);
  });

  it("takes any text, with a phone's number keys: a number field would hand on nothing for what it cannot read, and save no limit", () => {
    const inputs = [...render("en", none).matchAll(/<input[^>]*>/g)].map(([tag]) => tag);
    expect(inputs).toHaveLength(8);
    for (const input of inputs) {
      expect(input).toContain('type="text"');
      expect(input).toContain('inputMode="numeric"');
    }
  });

  it("speaks German", () => {
    const html = render("de", none);
    expect(html).toContain("Buchungen pro Gastgeber");
    expect(html).toContain("Pro Woche");
  });
});
