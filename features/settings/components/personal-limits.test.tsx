import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { limitsToValues } from "@/features/teams/components/team-limits";
import { MESSAGES } from "@/lib/i18n/messages";
import { limitsSaver, PersonalLimits } from "./personal-limits";

vi.mock("../server/actions", () => ({ saveLimitsAction: async () => ({ status: "success" }) }));

const html = (locale: "en" | "de" = "en", viewOnly?: string) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <PersonalLimits limits={{ bookingLimits: { day: 3 }, durationLimits: { week: 600 } }} viewOnly={viewOnly} />
    </NextIntlClientProvider>,
  );

describe("PersonalLimits", () => {
  it("shows the eight saved limits, empty where there is none", () => {
    const fields = [...html().matchAll(/<input[^>]*>/g)].map(([tag]) => [/ name="([^"]*)"/.exec(tag)![1], / value="([^"]*)"/.exec(tag)![1]]);
    expect(fields).toEqual([
      ["bookingLimits.day", "3"],
      ["bookingLimits.week", ""],
      ["bookingLimits.month", ""],
      ["bookingLimits.year", ""],
      ["durationLimits.day", ""],
      ["durationLimits.week", "600"],
      ["durationLimits.month", ""],
      ["durationLimits.year", ""],
    ]);
  });

  it("says what they cover in the person's own words, not the team's", () => {
    expect(html()).toContain("all your event types together");
    expect(html()).toContain("Limits &amp; buffers");
    expect(html()).not.toContain("per host");
    expect(html()).toContain('id="my-limits-heading"');
    expect(html("de")).toContain("alle Ihre Terminarten zusammen");
    expect(html("de")).not.toContain("pro Gastgeber");
  });

  it("is drawn off for someone who may only look, every field with the one reason", () => {
    const out = html("en", "Mo allowed looking only.");
    expect(out.match(/Mo allowed looking only\./g)).toHaveLength(1);
    const id = /<p id="([^"]*)" data-locked-reason=""/.exec(out)![1];
    const inputs = [...out.matchAll(/<input[^>]*>/g)].map(([tag]) => tag);
    expect(inputs).toHaveLength(8);
    for (const input of inputs) {
      expect(input).toContain('disabled=""');
      expect(input).toContain('data-locked=""');
      expect(input).toContain(`aria-describedby="${id}"`);
    }
    expect(html()).not.toContain("data-locked");
    expect(html()).not.toContain('disabled=""');
  });
});

describe("saving a limit", () => {
  const values = limitsToValues({ bookingLimits: { day: 3 }, durationLimits: { week: 600 } });
  const setup = (answer: () => Promise<{ status: "success" | "error"; message?: string }> = async () => ({ status: "success" })) => {
    const save = vi.fn(answer);
    return { save, run: limitsSaver(save, { wholeNumber: (max) => `1 to ${max}`, offline: "offline", serverText: (text) => `de:${text}` }) };
  };

  it("sends the numbers, and leaves an emptied field out (no limit, not zero)", async () => {
    const { save, run } = setup();
    expect(await run({ ...values, "bookingLimits.month": "40", "bookingLimits.day": "" })).toEqual({ ok: true });
    expect(save).toHaveBeenCalledWith({ bookingLimits: { month: 40 }, durationLimits: { week: 600 } });
  });

  it("refuses zero, words and more than the period's maximum at the field, without asking the server", async () => {
    const { save, run } = setup();
    for (const bad of ["0", "10001", "1.5", "-1", "x"]) {
      expect(await run({ ...values, "bookingLimits.day": bad })).toEqual({ ok: false, fieldErrors: { "bookingLimits.day": "1 to 10000" } });
    }
    expect(save).not.toHaveBeenCalled();
  });

  it("passes on the server's refusal in the page's language, and says when there is no connection", async () => {
    expect(await setup(async () => ({ status: "error", message: "No" })).run(values)).toEqual({ ok: false, message: "de:No" });
    expect(
      await setup(async () => {
        throw new Error("network");
      }).run(values),
    ).toEqual({ ok: false, message: "offline" });
  });
});
